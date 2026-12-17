import Anthropic from '@anthropic-ai/sdk';
import { config, costUsd } from './config.js';
import { systemPrompt } from './prompt.js';
import { ignoreList, ignoredIn, leaningOn, streetsIn, mentionsStreet, aboutAPerson, searchKey, homesOnly, nhoodsIn } from './instructions.js';
import { toolDefsFor, makeHandlers, metresBetween } from './tools.js';
import { emit, requestStop } from './jobs.js';

// Runs Claude as an agent over the case: it can search the web (Anthropic's
// server-side web search), look at Street View, read pages, view images, zoom
// into the photo and query DataSF, then calls submit_findings.

const SF_LOCATION = {
  type: 'approximate',
  city: 'San Francisco',
  region: 'California',
  country: 'US',
  timezone: 'America/Los_Angeles',
};

const FETCH_ERRORS = {
  url_not_allowed: 'Skipped {host}: web fetch only opens links from search results or the inputs, or the site opts out',
  url_not_accessible: "Couldn't open a page on {host}",
  unsupported_content_type: "Couldn't open a file on {host} (unsupported type)",
  too_many_requests: '{host} is rate-limiting reads',
  max_uses_exceeded: 'Page-read limit reached for this case',
};

// Tools that pick or check a location; skipped when the lead comes from ignored things.
const LEAD_TOOLS = new Set(['street_view', 'street_view_walk', 'find_addresses', 'find_businesses']);

const addrKey = (a = '') => String(a).replace(/\s*\(.*?\)\s*/g, ' ').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(street|st|avenue|ave|boulevard|blvd|terrace|ter|way|place|pl|court|ct|drive|dr|lane|ln)$/, '');

function registryLookup(registry, address) {
  const k = addrKey(address);
  for (const a of registry.values()) if (addrKey(a.address) === k) return a;
  return null;
}

// The final write-up's candidates, then any from earlier passes it left out
// (keeping their order), so a ranked list isn't lost on the last pass.
function mergeCandidates(f = {}, earlier = []) {
  const now = Array.isArray(f.candidates) ? f.candidates : [];
  const have = new Set(now.map((c) => addrKey(c?.address)));
  const rest = earlier.filter((c) => c && !have.has(addrKey(c.address)));
  return { ...f, candidates: [...now, ...rest] };
}

// Street View points (the buildings, not the cameras) that have been looked at.
function noteLooked(ui, looked) {
  if (!ui) return;
  const views = ui.kind === 'street_view_walk' ? ui.frames || [] : ui.kind === 'street_view' ? [ui] : [];
  for (const v of views) {
    const p = v.target || v;
    if (Number.isFinite(p.lat) && Number.isFinite(p.lng)) looked.push({ lat: p.lat, lng: p.lng });
  }
}

// Up to 8 open candidates that haven't been seen in Street View, in the
// assistant's own order.
// A request may carry only so many pictures. Keep the user's photo (first
// message) and the most recent Street View frames; older frames become a short
// note. Works on copies, so the saved conversation keeps everything.
const KEEP_IMAGES = 48;
function pruneImages(messages, keep = KEEP_IMAGES) {
  let seen = 0;
  const out = messages.slice();
  const note = { type: 'text', text: '[Street View picture from an earlier step, removed to stay under the picture limit; your notes about it still stand]' };
  for (let i = out.length - 1; i >= 1; i--) {
    const m = out[i];
    if (!Array.isArray(m.content)) continue;
    let changed = false;
    const content = m.content.map((b) => {
      if (b.type === 'image') {
        seen += 1;
        if (seen > keep) {
          changed = true;
          return note;
        }
        return b;
      }
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        let inner = false;
        const c = b.content.map((x) => {
          if (x.type !== 'image') return x;
          seen += 1;
          if (seen > keep) {
            inner = true;
            return note;
          }
          return x;
        });
        if (inner) {
          changed = true;
          return { ...b, content: c };
        }
      }
      return b;
    });
    if (changed) out[i] = { ...m, content };
  }
  return out;
}

// Short lists from the city's data (buildings of a type, trees, one address per
// block) are walked in full before the write-up, while Street View checks last.
const LIST_WALK_MAX = 64;

function shortList(f = {}, looked = []) {
  const cands = Array.isArray(f.candidates) ? f.candidates : [];
  // Only real places: coordinates, or an address that starts with a house
  // number. "Glen Park garage (exact address not found)" isn't walkable.
  const walkable = (c) => (Number.isFinite(c.lat) && Number.isFinite(c.lng)) || /^\s*\d+[A-Za-z]?(\s*-\s*\d+)?\s+[A-Za-z0-9]/.test(c.address);
  const open = cands.filter((c) => c && ['unchecked', 'possible', 'likely'].includes(c.status) && c.address && walkable(c));
  const unseen = open.filter((c) => {
    if (!Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return true;
    return !looked.some((p) => metresBetween(p, c) < 12);
  });
  return unseen.slice(0, 8).map((c) => ({
    label: c.address,
    location: Number.isFinite(c.lat) && Number.isFinite(c.lng) ? `${c.lat},${c.lng}` : c.address,
  }));
}

// Parts of the findings (other than the description) that lean on things the
// user said to ignore.
function ignoreLeaks(f = {}, terms = []) {
  if (!terms.length || !f || typeof f !== 'object') return [];
  const out = [];
  const check = (label, text) => {
    const hit = ignoredIn(typeof text === 'string' ? text : '', terms);
    if (hit.length) out.push(`${label} (${hit.join(', ')})`);
  };
  check('identification.what', f.identification?.what);
  const summary = leaningOn(f.verification?.summary || '', terms);
  if (summary.length) out.push(`verification.summary ("${summary[0].slice(0, 120)}")`);
  check('location', [f.location?.name, f.location?.address, f.location?.notes].filter(Boolean).join(' '));
  (Array.isArray(f.candidates) ? f.candidates : []).forEach((c) => check(`candidate ${c?.address || '?'}`, [c?.fits, c?.street_view_note].filter(Boolean).join(' ')));
  (Array.isArray(f.next_steps) ? f.next_steps : []).forEach((t, i) => check(`next_steps[${i + 1}]`, t));
  return out;
}

export async function runAgent(job, { firstMessage, image, seen, options = {}, context = '', leads = [] }) {
  const client = new Anthropic({ apiKey: config.anthropicKey });
  const handlers = makeHandlers({ image, jobId: job.id, homesOnly: homesOnly(context) });
  const messages = [{ role: 'user', content: firstMessage }];
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0, fetches: 0, turns: 0, usd: 0 };
  const fetchHosts = new Map(); // web_fetch tool_use id → host, for readable errors
  job.usage = usage; // live, so stopped or failed cases still count toward the daily total
  let forceSubmit = false;
  let wrapNoted = false;
  let nudges = 0;
  let noWebFetch = false;
  let flattenAll = false; // set if the API rejects how server-tool results are paired
  const ignored = ignoreList(context);
  const streets = streetsIn(context);
  // Neighbourhoods the user named that share a name with a street ("the Castro" vs Castro St).
  const nhoods = nhoodsIn(context);
  const warnedStreets = new Set();
  const STREET_TOOLS = new Set(['find_buildings', 'find_addresses', 'street_scan', 'street_trees', 'find_businesses']);
  const nhoodAsStreet = (input = {}) => {
    const st = String(input.street || '').toLowerCase().replace(/\b(st|street|ave|avenue|blvd|boulevard)\.?$/, '').trim();
    if (!st) return null;
    if (streets.some((x) => x.name.toLowerCase() === st)) return null; // the user named that street too
    return nhoods.find((n) => n.toLowerCase() === st || n.toLowerCase().split(/[\s-]+/)[0] === st) || null;
  };
  let offStreetSearches = 0;
  let ignoreReminders = []; // added to the next user message
  let revisedForIgnore = false;
  let walkedShortList = false;
  let askedToRank = false;
  let askedForEffort = false;
  let earlierCandidates = []; // from write-ups sent back for another pass
  let lastSubmit = null; // the latest write-up, kept in case the step limit runs out
  const registry = new Map(); // address → point, from every find_addresses call
  const looked = []; // building points already seen in Street View
  let narrowList = null; // the latest short list from find_buildings / street_trees / a whole-street sample, on the user's own clue
  const fetchedUrls = new Set();
  const searchQueries = [];
  const searchKeys = new Set(); // to spot repeats
  let repeatSearches = 0; // repeats don't count against the case's search allowance
  let askedForLeads = false;
  const listTried = new Set();
  let listRounds = 0;

  for (let turn = 0; turn < config.maxTurns + 4; turn++) {
    if (job.hardStop.signal.aborted) throw stopError(job);
    usage.turns = turn + 1;
    const lastTurn = turn >= config.maxTurns - 1;
    if (lastTurn && !forceSubmit) {
      forceSubmit = true;
      appendNote(messages, 'You have reached the step limit for this case. Call submit_findings now with everything you have. Do not call other tools.');
    }

    // Stop button or timeout: tell the agent to report what it has, now.
    if (job.wrapReason && !wrapNoted) {
      wrapNoted = true;
      forceSubmit = true;
      const why = job.wrapReason === 'timeout'
        ? `The ${config.caseTimeoutMinutes}-minute time limit for this case is up.`
        : job.wrapReason === 'budget'
          ? 'The cost budget for this case is used up.'
          : 'The user stopped the investigation.';
      const note = `${why} Call submit_findings now with everything you have so far: every candidate (mark unverified ones "unchecked"), the evidence found, and next steps for the user. Do not call other tools.`;
      appendNote(messages, note);
    }
    const remaining = Math.max(0, config.maxWebSearches - (usage.searches - repeatSearches));
    const tools = [
      ...toolDefsFor(options),
      { type: 'web_search_20250305', name: 'web_search', max_uses: Math.max(1, Math.min(8, remaining)), user_location: SF_LOCATION },
      // Anthropic-side page reader: reads sites that block this app's own
      // reader (e.g. opensfhistory.org). Only fetches links already in the case.
      ...(noWebFetch ? [] : [{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: Math.max(1, config.maxWebFetches - usage.fetches), max_content_tokens: 6000 }]),
    ];
    // Cache the stable prefix (system + tools) and the conversation so far.
    tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: { type: 'ephemeral' } };

    // Each call can be cancelled: by the Stop button / timeout (then we retry as
    // a wrap-up call) or by the hard stop (then the case ends without results).
    const call = new AbortController();
    job.currentCall = call;
    const onHard = () => call.abort();
    job.hardStop.signal.addEventListener('abort', onHard, { once: true });
    let resp;
    try {
      resp = await client.messages.create(
        {
          model: config.model,
          max_tokens: 8000,
          system: [{ type: 'text', text: systemPrompt(options, context), cache_control: { type: 'ephemeral' } }],
          tools,
          // Some models don't accept a forced tool_choice, so submitting is
          // requested by instruction instead (see forceSubmit below).
          tool_choice: { type: 'auto' },
          messages: withRollingCache(repairServerToolPairs(pruneImages(messages), { flattenAll })),
        },
        { signal: call.signal },
      );
    } catch (err) {
      if (job.hardStop.signal.aborted) throw stopError(job);
      if (call.signal.aborted && job.wrapReason) continue; // interrupted to wrap up
      // If this model or account doesn't accept the web fetch tool, carry on without it.
      // A history the API won't accept because of how web search / web fetch
      // calls and results are paired: rewrite them all as plain text and retry.
      if (!flattenAll && err?.status === 400 && /tool[_ ]use|tool_result/i.test(err?.message || '')) {
        console.error(`[${job.id}] API rejected the history (${err.message}). Shape: ${shapeOf(messages)}`);
        flattenAll = true;
        turn--;
        continue;
      }
      if (!noWebFetch && err?.status === 400 && /web_fetch/i.test(err?.message || '')) {
        noWebFetch = true;
        emit(job, 'note', { text: 'Web fetch isn’t available for this model, so pages are read with the app’s own reader.' });
        turn--;
        continue;
      }
      throw err;
    } finally {
      job.hardStop.signal.removeEventListener('abort', onHard);
      job.currentCall = null;
    }

    usage.input += resp.usage?.input_tokens || 0;
    usage.output += resp.usage?.output_tokens || 0;
    usage.cacheRead += resp.usage?.cache_read_input_tokens || 0;
    usage.cacheWrite += resp.usage?.cache_creation_input_tokens || 0;

    for (const block of resp.content) {
      if (block.type === 'text' && block.text.trim()) {
        emit(job, 'note', { text: block.text.trim() });
      } else if (block.type === 'server_tool_use' && block.name === 'web_search') {
        usage.searches++;
        const skey = searchKey(block.input?.query);
        const repeat = skey && searchKeys.has(skey);
        if (skey) searchKeys.add(skey);
        if (block.input?.query) searchQueries.push(String(block.input.query).toLowerCase());
        if (repeat) {
          repeatSearches++;
          ignoreReminders.push(`You already ran the search "${block.input?.query}" earlier; its results are above. A repeat brings nothing new and isn't counted against your search allowance, but don't repeat searches. Searches so far: ${[...new Set(searchQueries)].map((x) => `"${x}"`).join(', ')}.`);
        }
        emit(job, 'tool', { tool: 'web_search', summary: `${repeat ? 'Repeated a search' : 'Searched the web'}: “${block.input?.query}”` });
        const hit = ignoredIn(block.input?.query, ignored.terms);
        if (hit.length) {
          ignoreReminders.push(`Your search "${block.input?.query}" used ${hit.map((t) => `"${t}"`).join(', ')}, which the user told you to ignore (${ignored.phrases.map((p) => `"${p}"`).join(', ')}). Don't search for those again and don't use those results; search for the permanent features instead.`);
        }
        // The user named a street: searches should stay on it.
        if (streets.length && !repeat && !mentionsStreet(block.input?.query, streets) && !aboutAPerson(block.input?.query, streets) && ++offStreetSearches <= 3) {
          ignoreReminders.push(`Your search "${block.input?.query}" left out ${streets.map((x) => x.full).join(' / ')}, where the user said this is. Put the street name in your searches (e.g. "${streets[0].full} San Francisco ..."), and treat results about other streets as noise unless they give an address on ${streets[0].full}.`);
        }
      } else if (block.type === 'server_tool_use' && block.name === 'web_fetch') {
        if (block.input?.url) fetchedUrls.add(block.input.url);
        usage.fetches++;
        let host = block.input?.url || '';
        try {
          host = new URL(host).hostname.replace(/^www\./, '');
        } catch {
          /* keep raw */
        }
        fetchHosts.set(block.id, host);
        emit(job, 'tool', { tool: 'web_fetch', summary: `Read ${host}` });
      } else if (block.type === 'web_fetch_tool_result') {
        const c = block.content || {};
        if (c.type === 'web_fetch_tool_result_error') {
          // A page web fetch won't open is a skipped lead, not a failed case.
          const host = fetchHosts.get(block.tool_use_id) || 'that site';
          emit(job, 'tool', { tool: 'web_fetch', summary: `${FETCH_ERRORS[c.error_code] || `Couldn't open a page on ${host}`}`.replace('{host}', host) + ', carrying on', soft: true });
        } else if (c.url) {
          seen.add(c.url);
        }
      } else if (block.type === 'web_search_tool_result') {
        const results = Array.isArray(block.content) ? block.content : [];
        for (const r of results) if (r.url) seen.add(r.url);
        emit(job, 'search_results', {
          results: results.slice(0, 6).map((r) => ({ title: r.title, url: r.url })),
          error: Array.isArray(block.content) ? null : block.content?.error_code,
        });
      }
    }

    messages.push({ role: 'assistant', content: resp.content });

    // Stop when the next turn would likely cross the case budget (the write-up
    // turn after that is the only overshoot).
    const before = usage.usd;
    usage.usd = costUsd(usage);
    const lastTurn$ = usage.usd - before;
    emit(job, 'cost', { usd: usage.usd, budget: config.caseBudgetUsd });
    if (usage.usd + lastTurn$ >= config.caseBudgetUsd && !job.wrapReason) requestStop(job, 'budget');

    if (resp.stop_reason === 'pause_turn') continue;
    if (job.hardStop.signal.aborted) throw stopError(job);

    const toolUses = resp.content.filter((b) => b.type === 'tool_use');
    // A lead that comes from the things the user said to ignore (e.g. "a famous
    // Halloween house") isn't followed: its location lookups are skipped.
    const leaning = leaningOn(resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), ignored.terms);
    const submit = toolUses.find((b) => b.name === 'submit_findings');
    if (submit) {
      // Fill in coordinates the assistant left out, from find_addresses.
      for (const c of Array.isArray(submit.input?.candidates) ? submit.input.candidates : []) {
        // The city's registry point for that exact address wins over a guess.
        const hit = c && registryLookup(registry, c.address);
        if (hit && Number.isFinite(hit.lat)) Object.assign(c, { lat: hit.lat, lng: hit.lng });
      }
      // Hold the write-up to the user's "ignore …" instruction, once.
      const final = () => ({ findings: mergeCandidates(submit.input, earlierCandidates), usage });
      lastSubmit = submit.input;
      // Near the step limit, take the write-up as it is: the checks below each cost a step.
      const gatesOpen = !job.wrapReason && turn < config.maxTurns - 2;
      const remember = () => {
        earlierCandidates = mergeCandidates(submit.input, earlierCandidates).candidates || [];
      };
      const leaks = !revisedForIgnore && !job.wrapReason ? ignoreLeaks(submit.input, ignored.terms) : [];
      if (!leaks.length) {
        // Gave up early with the user's instructions unused: one more go.
        if (!askedForEffort && gatesOpen && (submit.input || {}).status === 'unsolved' && context && turn < 5 && usage.usd < config.caseBudgetUsd / 2) {
          askedForEffort = true;
          remember();
          emit(job, 'note', { text: 'Following up on your instructions before writing up.' });
          messages.push({
            role: 'user',
            content: toolUses.map((tu) => ({
              type: 'tool_result',
              tool_use_id: tu.id,
              is_error: true,
              content: tu.id === submit.id
                ? `Not accepted yet: you stopped after ${turn + 1} steps, and the user's instructions give you clues to search on even if the photo doesn't show them clearly:\n<user_instructions>\n${context}\n</user_instructions>\nTurn each clue into a search with the tools that are on (a parking or "zone" letter → parking_area; a unit letter → find_addresses with unit near the area's points; a number → find_addresses), rank what comes back by the visual clues, ${options.streetview ? 'walk the best ones with street_view_walk, ' : ''}then call submit_findings with the ranked candidates.`
                : 'Not run.',
            })),
          });
          continue;
        }
        // Lens titles that name a San Francisco place are leads to follow before giving up.
        const followed = (l) => fetchedUrls.has(l.link) || searchQueries.some((q) => q.includes(l.place.toLowerCase()));
        const missed = leads.filter((l) => !followed(l));
        if (!askedForLeads && gatesOpen && missed.length && missed.length === leads.length && !['confirmed', 'likely'].includes((submit.input || {}).status)) {
          askedForLeads = true;
          remember();
          emit(job, 'note', { text: `Following the Lens matches that name a San Francisco place (${[...new Set(missed.map((l) => l.place))].join(', ')}) before writing up.` });
          messages.push({
            role: 'user',
            content: toolUses.map((tu) => ({
              type: 'tool_result',
              tool_use_id: tu.id,
              is_error: true,
              content: tu.id === submit.id
                ? `Not accepted yet: Google Lens returned matches whose titles name San Francisco places, and you haven't followed any of them:\n${missed.map((l) => `- "${l.place}": ${l.title} — ${l.link}`).join('\n')}\nThese beat guesses from general features (trolley wires, building style). Read the pages with web_fetch (blogs and articles often give the street or address; for stock photos, the title's place is the lead), or search that place plus what you see (e.g. "${missed[0].place} San Francisco <feature>"). Then check what they point to${options.sfdata ? ' with find_addresses or find_buildings' : ''}${options.streetview ? ' and Street View' : ''}, and submit again.`
                : 'Not run.',
            })),
          });
          continue;
        }
        // A long address list and no short list: have the assistant rank it first.
        const f = submit.input || {};
        const openCount = (Array.isArray(f.candidates) ? f.candidates : []).filter((c) => c && ['unchecked', 'possible', 'likely', 'confirmed'].includes(c.status)).length;
        if (!askedToRank && gatesOpen && f.status !== 'solved' && registry.size > 8 && openCount < 8) {
          askedToRank = true;
          remember();
          emit(job, 'note', { text: `Ranking the ${registry.size} matching addresses before writing up.` });
          messages.push({
            role: 'user',
            content: toolUses.map((tu) => ({
              type: 'tool_result',
              tool_use_id: tu.id,
              is_error: true,
              content: tu.id === submit.id
                ? `Not accepted yet. The city lists (find_addresses / find_businesses) gave you ${registry.size} places and you listed only ${openCount} open candidate${openCount === 1 ? '' : 's'}. Don't leave the user without a list: rank those places by how well each street and neighborhood fits what the photo shows (housing type and era, siding, stairs, hills, street width, residential vs commercial) and call submit_findings again with them as candidates, most likely first: at least the top 20 with status "unchecked" and a one-line reason each, and any that clearly can't fit as "ruled_out" with why. Use the coordinates from those lists, and keep a store's name in its address, e.g. "1800 19th Ave (Nineteenth Avenue Liquors)".${options.streetview ? ' The app will then walk the top ones in Street View for you.' : ''} Don't call other tools.`
                : 'Not run.',
            })),
          });
          forceSubmit = true;
          continue;
        }
        // Before accepting, walk the rest of a short list from the city's data.
        const listLeft = narrowList && options.streetview && gatesOpen
          ? narrowList.items.filter((a) => !listTried.has(a.address) && !looked.some((p) => metresBetween(p, a) < 12))
          : [];
        if (listLeft.length && handlers.streetViewsLeft() >= 2 && listRounds < 10) {
          listRounds += 1;
          const total = narrowList.items.length;
          const batch = listLeft.slice(0, 8);
          batch.forEach((a) => listTried.add(a.address));
          const after = listLeft.length - batch.length;
          remember();
          emit(job, 'note', { text: `Walking the rest of the list of ${total} before writing up: ${batch.length} more now, ${after} after that.` });
          let out;
          try {
            out = await handlers.street_view_walk({ stops: batch.map((a) => ({ label: a.address, location: `${a.lat},${a.lng}` })) });
            emit(job, 'tool', { tool: 'street_view_walk', summary: out.summary, ui: out.ui });
            noteLooked(out.ui, looked);
          } catch (err) {
            out = null;
          }
          if (out) {
            const more = after && handlers.streetViewsLeft() >= 2;
            messages.push({
              role: 'user',
              content: toolUses.map((tu) => ({
                type: 'tool_result',
                tool_use_id: tu.id,
                content: tu.id === submit.id
                  ? [
                      { type: 'text', text: `Not accepted yet. ${narrowList.tool} gave you a short list of ${total} places and ${listLeft.length} had not been looked at, so the app walked the next ${batch.length}${after ? ` (${after} still to go)` : ' (the last of them)'}. Compare each frame with the photo. If one clearly matches, confirm it with street_view on its lat,lng and address, then call submit_findings with it as the location. Otherwise call submit_findings again with your findings (add any close ones as "possible")${more ? `, and the app walks the next ${Math.min(8, after)}` : ''}.` },
                      ...out.content.map((b) => (b.type === 'text' ? { ...b, text: b.text.replace(/\nCompare each frame with the photo\. To confirm the best one in detail, call street_view with its lat,lng\./, '') } : b)),
                    ]
                  : 'Not run.',
              })),
            });
            continue;
          }
        }
        // Before accepting, walk the short list of candidates nobody has looked at yet.
        const walk = !walkedShortList && gatesOpen && options.streetview ? shortList(submit.input, looked) : [];
        if (walk.length && handlers.streetViewsLeft() >= 2) {
          walkedShortList = true;
          remember();
          emit(job, 'note', { text: `Checking the ${walk.length} unchecked candidate${walk.length === 1 ? '' : 's'} in Street View before writing up.` });
          let out;
          try {
            out = await handlers.street_view_walk({ stops: walk });
            emit(job, 'tool', { tool: 'street_view_walk', summary: out.summary, ui: out.ui });
            noteLooked(out.ui, looked);
          } catch (err) {
            out = null;
          }
          if (out) {
            messages.push({
              role: 'user',
              content: toolUses.map((tu) => ({
                type: 'tool_result',
                tool_use_id: tu.id,
                // Not marked as an error: error results may only hold text, and this one carries the walk's pictures.
                content: tu.id === submit.id
                  ? [
                      { type: 'text', text: 'Not accepted yet. Before the write-up, the app walked your candidates that nobody had looked at in Street View. Compare each frame with the photo (door, transom and house number, siding, colours, windows, steps, railings, neighbours). Then call submit_findings again: mark the one that matches as "likely" or "confirmed" and make it the location, mark clear mismatches "ruled_out" with what differs, and keep the rest as they are. Don\'t call other tools.' },
                      ...out.content.map((b) => (b.type === 'text' ? { ...b, text: b.text.replace(/\nCompare each frame with the photo\. To confirm the best one in detail, call street_view with its lat,lng\./, '') } : b)),
                    ]
                  : 'Not run.',
              })),
            });
            forceSubmit = true;
            continue;
          }
        }
        return final();
      }
      revisedForIgnore = true; // candidates dropped here stay dropped, so not remembered
      emit(job, 'note', { text: 'Rewriting the findings without the things you asked it to ignore.' });
      messages.push({
        role: 'user',
        content: [
          ...toolUses.map((tu) => ({
            type: 'tool_result',
            tool_use_id: tu.id,
            is_error: true,
            content: tu.id === submit.id
              ? `Not accepted yet. The user told you to ignore ${ignored.phrases.map((p) => `"${p}"`).join(', ')}, but these parts of your findings rely on them: ${leaks.join('; ')}. Call submit_findings again with those parts rewritten from the permanent features only. Drop or downgrade only the candidates that were chosen because of the ignored things, and keep every other candidate (with its reason rewritten if needed). You may still say once, in identification.description, that they were ignored.`
              : 'Not run.',
          })),
        ],
      });
      continue;
    }

    if (!toolUses.length) {
      if (++nudges > 3) throw new Error('The assistant finished without writing up its findings.');
      messages.push({ role: 'user', content: 'Please call submit_findings now with everything you have, including what is still uncertain.' });
      forceSubmit = true;
      continue;
    }

    // Wrapping up: don't run more tools, just ask again for submit_findings.
    if (forceSubmit) {
      if (++nudges > 3) throw new Error('The assistant kept working instead of writing up its findings.');
      messages.push({
        role: 'user',
        content: [
          ...toolUses.map((tu) => ({ type: 'tool_result', tool_use_id: tu.id, content: 'Not run: no more tools for this case.', is_error: true })),
          { type: 'text', text: 'No more tools. Call submit_findings now with everything you have.' },
        ],
      });
      continue;
    }

    const results = await Promise.all(
      toolUses.map(async (tu) => {
        const handler = handlers[tu.name];
        if (leaning.length && LEAD_TOOLS.has(tu.name)) {
          const words = ignoredIn(leaning.join(' '), ignored.terms);
          emit(job, 'tool', { tool: tu.name, summary: `Skipped a lead based on ${words.map((w) => `“${w}”`).join(', ')}, which you said to ignore`, soft: true });
          return {
            type: 'tool_result',
            tool_use_id: tu.id,
            is_error: true,
            content: `Not run. Your reasoning for this step leans on ${words.map((w) => `"${w}"`).join(', ')}: "${leaning[0].slice(0, 200)}". The user told you to ignore ${ignored.phrases.map((p) => `"${p}"`).join(', ')}, so a place known for those things is not a lead. Choose places only from the permanent features (building, door, number, siding, colours, steps, street furniture) and don't list this place as a candidate unless those features alone point to it.`,
          };
        }
        // "In the Castro neighborhood" is the whole area, not Castro St. Stopped once per street;
        // a second try goes through (the evidence may really point to that street).
        const nh = STREET_TOOLS.has(tu.name) ? nhoodAsStreet(tu.input) : null;
        if (nh && !warnedStreets.has(nh)) {
          warnedStreets.add(nh);
          emit(job, 'note', { text: `You named the ${nh} neighborhood, not ${nh} Street, so I'll search the whole neighborhood rather than just the street.` });
          return {
            type: 'tool_result',
            tool_use_id: tu.id,
            is_error: true,
            content: `Not run. The user named the ${nh} NEIGHBORHOOD, not ${tu.input.street} street. Search the whole neighborhood: ${tu.name === 'street_scan' ? `list the neighborhood's buildings with find_buildings (nhood "${nh}", plus kinds, stories or built years) and walk or scan the streets they are on` : `call ${tu.name} again with nhood "${nh}" and no street (add other filters such as kinds, stories or built years)`}. Only search ${tu.input.street} street itself if other evidence (a sign, a Lens match, a caption) points to that street.`,
          };
        }
        try {
          if (!handler) throw new Error(`Unknown tool ${tu.name}`);
          const out = await handler(tu.input || {});
          emit(job, 'tool', { tool: tu.name, summary: out.summary, ui: out.ui, input: JSON.stringify(tu.input || {}).slice(0, 600) });
          noteLooked(out.ui, looked);
          if (out.ui?.kind === 'addresses') for (const a of out.ui.addresses || []) if (!registry.has(a.address) || (a.source === 'both' && registry.get(a.address).source !== 'both')) registry.set(a.address, a);
          if (out.ui?.kind === 'addresses' && ['buildings', 'trees', 'scan'].includes(out.ui.source)) {
            const pts = (out.ui.addresses || []).filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lng));
            // Only lists that follow the user's own clue (a street or area they named) are walked in
            // full; a street the assistant guessed gets the assistant's own walks and no more.
            const ctx = context.toLowerCase();
            const own = (tu.input?.street && mentionsStreet(tu.input.street, streets)) || (tu.input?.nhood && ctx.includes(String(tu.input.nhood).toLowerCase().trim()));
            if (own && pts.length && pts.length <= LIST_WALK_MAX) narrowList = { tool: tu.name, items: pts };
          }
          for (const block of out.content) if (block.type === 'text') harvestUrls(block.text, seen);
          return { type: 'tool_result', tool_use_id: tu.id, content: out.content };
        } catch (err) {
          emit(job, 'tool', { tool: tu.name, summary: `${tu.name} failed: ${err.message}`, failed: true, input: JSON.stringify(tu.input || {}).slice(0, 600) });
          return { type: 'tool_result', tool_use_id: tu.id, content: `Error: ${err.message}`, is_error: true };
        }
      }),
    );
    if (usage.searches - repeatSearches >= config.maxWebSearches) {
      results.push({ type: 'text', text: 'Note: the web search budget for this case is used up. Work with what you have and submit soon.' });
    }
    if (ignoreReminders.length) {
      results.push({ type: 'text', text: ignoreReminders.join('\n') });
      ignoreReminders = [];
    }
    messages.push({ role: 'user', content: results });
  }

  // Out of steps: report the last write-up rather than lose the whole run.
  if (lastSubmit) {
    emit(job, 'note', { text: 'Reached the step limit; reporting the last write-up as it stood.' });
    return { findings: mergeCandidates(lastSubmit, earlierCandidates), usage };
  }
  throw new Error('The agent hit its turn limit without submitting findings.');
}

// Add an instruction to the latest user turn (or a new one if the last turn is the assistant's).
function appendNote(messages, note) {
  const last = messages[messages.length - 1];
  if (last.role === 'user' && Array.isArray(last.content)) last.content = [...last.content, { type: 'text', text: note }];
  else if (last.role === 'user') last.content = `${last.content}\n\n${note}`;
  else messages.push({ role: 'user', content: note });
}

function stopError(job) {
  const e = new Error(
    job.wrapReason === 'timeout'
      ? `Stopped after ${config.caseTimeoutMinutes} minutes, and the assistant couldn't write up its findings in time.`
      : 'Stopped. The assistant couldn’t write up its findings in time.',
  );
  e.stopped = true;
  return e;
}

// Server tools (web search, web fetch) must have their result in the same
// assistant message as the call. Sometimes, when the model also calls one of
// our tools in that turn, the result arrives at the start of the next
// response instead, and the API then rejects the history. Such split pairs are
// rewritten as plain text (what was searched, and the results' titles and
// links), which keeps the information without the pairing rules. The latest
// assistant message is left alone, since the API may still deliver its result.
const isServerResult = (b) => b && typeof b.type === 'string' && b.type.endsWith('_tool_result') && b.type !== 'tool_result' && b.tool_use_id;

function serverUseAsText(use) {
  if (use.name === 'web_fetch') return `[Read with web_fetch: ${use.input?.url || '?'}]`;
  return `[Searched the web: "${use.input?.query || '?'}"]`;
}

function serverResultAsText(res) {
  const c = res.content;
  if (res.type === 'web_search_tool_result') {
    if (!Array.isArray(c)) return `[Web search failed: ${c?.error_code || 'error'}]`;
    return `[Web search results]\n${c.map((r) => `- ${r.title || '(untitled)'}: ${r.url}${r.page_age ? ` (${r.page_age})` : ''}`).join('\n') || '(none)'}`;
  }
  if (res.type === 'web_fetch_tool_result') {
    if (c?.type === 'web_fetch_tool_result_error') return `[web_fetch failed: ${c.error_code}]`;
    const data = c?.content?.source?.data;
    const text = typeof data === 'string' && c?.content?.source?.type === 'text' ? data.slice(0, 4000) : '(not text)';
    return `[Page read with web_fetch: ${c?.url || '?'}]\n${text}`;
  }
  return `[${res.type}]`;
}

export function repairServerToolPairs(messages, { flattenAll = false } = {}) {
  const asst = messages.map((m, i) => (m.role === 'assistant' && Array.isArray(m.content) ? i : -1)).filter((i) => i >= 0);
  // Every server-tool call and result, and where it sits.
  const uses = new Map();
  const results = new Map();
  for (const i of asst) {
    messages[i].content.forEach((b) => {
      if (b?.type === 'server_tool_use') uses.set(b.id, i);
      if (isServerResult(b)) results.set(b.tool_use_id, i);
    });
  }
  const broken = new Set();
  for (const [id, i] of uses) if (flattenAll || results.get(id) !== i) broken.add(id);
  for (const [id] of results) if (flattenAll || !uses.has(id)) broken.add(id);
  if (!broken.size) return messages;
  for (const i of asst) {
    const before = messages[i].content;
    if (!before.some((b) => (b?.type === 'server_tool_use' && broken.has(b.id)) || (isServerResult(b) && broken.has(b.tool_use_id)))) continue;
    const converted = before.map((b) => {
      if (b?.type === 'server_tool_use' && broken.has(b.id)) return { type: 'text', text: serverUseAsText(b) };
      if (isServerResult(b) && broken.has(b.tool_use_id)) return { type: 'text', text: serverResultAsText(b) };
      return b;
    });
    // Keep our own tool calls last in the message, so nothing sits between a
    // tool call and its result in the next message.
    const content = [...converted.filter((b) => b?.type !== 'tool_use'), ...converted.filter((b) => b?.type === 'tool_use')];
    messages[i] = { ...messages[i], content };
  }
  return messages;
}

// Block types per message, for the server log when the API rejects a history.
function shapeOf(messages) {
  return messages
    .map((m, i) => `${i}:${m.role}[${(Array.isArray(m.content) ? m.content : [{ type: 'text' }]).map((b) => b.type + (b.id ? `:${String(b.id).slice(-6)}` : '') + (b.tool_use_id ? `>${String(b.tool_use_id).slice(-6)}` : '')).join(',')}]`)
    .join(' ');
}

// Put one cache breakpoint on the most recent user message so each turn reuses
// the previous turn's prefix (photo, Lens/Vision results, earlier tool output).
function withRollingCache(messages) {
  const out = messages.map((m) => ({ ...m }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role !== 'user') continue;
    const content = typeof out[i].content === 'string' ? [{ type: 'text', text: out[i].content }] : [...out[i].content];
    const last = content.length - 1;
    content[last] = { ...content[last], cache_control: { type: 'ephemeral' } };
    out[i].content = content;
    break;
  }
  return out;
}

export function harvestUrls(text, seen) {
  for (const m of String(text).matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) seen.add(m[0].replace(/[.,;]+$/, ''));
}
