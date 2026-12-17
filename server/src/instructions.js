// Picks out what the user asked the assistant to ignore ("Ignore the ghosts and
// pumpkin halloween decorations"), so the app can hold it to that: keep those
// words out of searches and out of the reasons it gives for a location.

const IGNORE_RE = /\b(?:ignore|disregard|skip|exclude|leave out|don'?t (?:use|consider|search(?: for)?|look at|count|focus on)|do not (?:use|consider|search(?: for)?|look at|count|focus on)|not relevant:?)\s+([^.;!?\n]+)/gi;

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'any', 'all', 'these', 'those', 'this', 'that', 'them', 'it', 'its', 'in', 'on', 'at',
  'photo', 'picture', 'image', 'stuff', 'things', 'thing', 'part', 'parts', 'please', 'also', 'for', 'to', 'with', 'from', 'as',
  'they', 'are', 'is', 'be', 'just', 'only', 'which', 'what', 'because', 'since', 'seasonal', 'temporary',
  'foreground', 'background', 'results', 'result', 'lens', 'vision', 'search', 'searches', 'left', 'right', 'side', 'top', 'bottom', 'there', 'here', 'one', 'two',
]);

// Very light stemming so "ghosts" matches "ghost" and "pumpkins" matches "pumpkin".
const stem = (w) => w.toLowerCase().replace(/(ations?|ings?|ies|es|s|ed)$/i, '').slice(0, 8);

// "Ignore 471 29th Street, that is not a match" → "471 29th Street": an aside after a comma
// ("that is…", "it's…", "which…") or a "because…" explains the instruction; it isn't part of it.
const trimAside = (p) => p.replace(/,?\s*\b(only|but|instead|include|keep|just)\b.*$/i, '').replace(/,\s*(that|it|it's|which|this|they|as|because|since|he|she|we|i)\b.*$/i, '').replace(/\s+(because|since)\b.*$/i, '').trim();

// "471 29th Street", "1615 Clement St.", "3032-3034 Mission" → an address to drop as a whole.
const ADDRESS_RE = /^(\d+[A-Za-z]?)(?:\s*-\s*\d+[A-Za-z]?)?\s+(?:([A-Za-z]|1\/2)\s+)?((?:\d+(?:st|nd|rd|th)|[A-Za-z][\w'.-]*)(?:\s+[A-Za-z][\w'.-]*)?)/i;
const ADDRESS_TERM = '@';
export const addressTerm = (num, street) => `${ADDRESS_TERM}${num.toLowerCase()} ${String(street).toLowerCase().split(/\s+/)[0]}`;

// Where the user's ignore instructions sit in their note, so other parsing can skip them.
export function ignoreSpans(context = '') {
  return [...String(context).matchAll(IGNORE_RE)].map((m) => [m.index, m.index + m[0].length]);
}

// "Exclude any businesses, only include residences": a filter on the building lists, not words to ignore.
const HOMES_ONLY_RE = /\b(?:exclude|excluding|no|not|skip|ignore|without|leave out|don'?t (?:include|want))\s+(?:any\s+|all\s+|the\s+)?(?:businesses|business|stores|shops|storefronts|commercial(?: buildings)?)\b|\bonly\s+(?:include\s+|look at\s+|search\s+)?(?:residences|residential|homes|houses|dwellings)\b|\b(?:residences|residential|homes|houses)\s+only\b/i;
// Neighbourhoods the user names ("in the Castro neighborhood", "Mission District", "in Noe Valley").
// Several share a name with a street (Castro, Mission, Haight, Fillmore, Divisadero, Clement…),
// so a neighbourhood the user named must not be searched as a street.
const SF_NHOODS = ['Castro', 'Mission', 'Haight', 'Haight-Ashbury', 'Noe Valley', 'Bernal Heights', 'Potrero Hill', 'Dogpatch', 'Bayview', 'Hunters Point', 'Excelsior', 'Outer Mission', 'Ingleside', 'Oceanview', 'Visitacion Valley', 'Portola', 'Glen Park', 'Diamond Heights', 'Twin Peaks', 'Cole Valley', 'Inner Sunset', 'Outer Sunset', 'Sunset', 'Parkside', 'Richmond', 'Inner Richmond', 'Outer Richmond', 'Sea Cliff', 'Presidio Heights', 'Pacific Heights', 'Marina', 'Cow Hollow', 'Russian Hill', 'Nob Hill', 'North Beach', 'Telegraph Hill', 'Chinatown', 'Financial District', 'Tenderloin', 'SoMa', 'South of Market', 'Mission Bay', 'Hayes Valley', 'Western Addition', 'Fillmore', 'Japantown', 'Lower Haight', 'Duboce Triangle', 'Lone Mountain', 'Laurel Heights', 'Anza Vista', 'NoPa', 'Alamo Square', 'Lakeshore', 'Lake Merced', 'West Portal', 'Forest Hill', "St. Francis Wood", 'Miraloma Park', 'Sunnyside', 'Crocker-Amazon', 'Silver Terrace', 'Upper Market', 'Eureka Valley', 'Corona Heights', 'Buena Vista', 'Clarendon Heights', 'Mission Terrace', 'Balboa Terrace', 'Westwood Park', 'Merced Heights', 'Lakeside', 'Stonestown', 'Golden Gate Heights', 'Inner Parkside', 'Outer Parkside', 'Embarcadero', 'Rincon Hill', 'Civic Center', 'Polk Gulch', 'Lower Pacific Heights', 'Jordan Park', 'Laurel Village'];
export function nhoodsIn(context = '') {
  const c = String(context);
  const out = [];
  for (const n of SF_NHOODS) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\?\s+/g, '\\s+');
    // Named as a place, not as a street: not followed by St/Street/Ave/Blvd…
    const re = new RegExp(`\\b(?:the\\s+)?${esc}\\b(?!\\s*(?:st|street|ave|avenue|blvd|boulevard|dr|drive|way|ter|terrace|pl|place|ct|court|rd|road)\\b)`, 'i');
    if (re.test(c) && !out.includes(n)) out.push(n);
  }
  return out;
}

// "house number ends with the number 1" → "1".
export function numberEndsIn(context = '') {
  const m = /\bnumbers?\s+(?:that\s+|which\s+)?(?:ends?|ending)\s+(?:with|in)\s+(?:a\s+|the\s+)?(?:number\s+|digits?\s+)?(\d{1,3})\b/i.exec(String(context));
  return m ? m[1] : null;
}
export function homesOnly(context = '') {
  return HOMES_ONLY_RE.test(String(context));
}
const BUSINESS_WORDS = new Set(['business', 'businesse', 'businesses', 'store', 'stores', 'shop', 'shops', 'storefront', 'storefronts', 'commercial', 'residence', 'residences', 'residential', 'home', 'homes', 'house', 'houses']);

export function ignoreList(context = '') {
  const phrases = [];
  for (const m of String(context).matchAll(IGNORE_RE)) {
    const p = trimAside(m[1].trim().replace(/\s+/g, ' '));
    if (p) phrases.push(p);
  }
  const terms = new Set();
  for (const p of phrases) {
    // Each part of a list ("471 29th St and 80 Noe St", "the ghosts, pumpkins and skeletons").
    for (const part of p.split(/\s*(?:,|\band\b|\bor\b|&)\s*/i).filter(Boolean)) {
      const a = part.match(ADDRESS_RE);
      if (a) {
        terms.add(addressTerm(a[1], a[3])); // the address as a whole, not "29th" or "street" on their own
        continue;
      }
      // An address inside the phrase ("the Lens match of 471 29th St"): the address is what to ignore,
      // not words like "match" or "Lens" around it.
      const inner = part.match(/\b(\d+[A-Za-z]?)(?:\s*-\s*\d+[A-Za-z]?)?\s+((?:\d+(?:st|nd|rd|th)|[A-Za-z][\w'.-]*)(?:\s+[A-Za-z][\w'.-]*)?)\s+(?:street|st|avenue|ave|av|boulevard|blvd|way|drive|dr|terrace|ter|place|pl|court|ct|lane|ln|alley|road|rd)\b/i);
      if (inner) {
        terms.add(addressTerm(inner[1], inner[2]));
        continue;
      }
      for (const w of part.split(/[^A-Za-z0-9'-]+/)) if (w.length >= 3 && !STOP.has(w.toLowerCase())) terms.add(stem(w));
    }
  }
  // Handled as a homes-only filter (homesOnly) rather than as words the agent may not use.
  const filtered = homesOnly(context) ? [...terms].filter((t) => !BUSINESS_WORDS.has(t.toLowerCase())) : [...terms];
  return { phrases, terms: filtered.filter((t) => t.length >= 3) };
}

// Which ignored terms a piece of text uses.
export function ignoredIn(text = '', terms = []) {
  if (!terms.length || !text) return [];
  // Returns the words as written in the text, e.g. "Halloween" rather than the stem.
  const found = new Map();
  // Addresses match as a whole: "471 29th" (any street type after it), not "29th" alone.
  for (const t of terms.filter((x) => x.startsWith(ADDRESS_TERM))) {
    const [num, street] = t.slice(1).split(' ');
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = String(text).match(new RegExp(`\\b${esc(num)}(?:\\s*-\\s*\\d+[a-z]?)?\\s+${esc(street)}\\b[^.,;\\n]{0,12}`, 'i'));
    if (m && !found.has(t)) found.set(t, m[0].trim());
  }
  for (const w of String(text).split(/[^A-Za-z0-9'-]+/).filter(Boolean)) {
    const st = stem(w);
    if (terms.includes(st) && !found.has(st)) found.set(st, w);
  }
  return [...found.values()];
}

// Sentences in the assistant's own notes that lean on ignored things, e.g.
// "a news piece names 284 Divisadero as a famous Halloween house, so I'll
// check it". Sentences that say it is setting them aside don't count.
const SETTING_ASIDE = new RegExp(
  [
    "ignor", 'disregard', 'set(ting)? aside', 'leav(e|ing) (it |them )?out', 'skip', 'without', 'exclud', 'regardless', 'instead',
    "(won'?t|will not|wouldn'?t|don'?t|do not|didn'?t|did not|not|never|no longer|stop(ped)?) (be )?(us|rel|count|search|mention|consider|includ|repeat|bas|follow|pursu|chas|look)",
    'avoid', 'drop(ped|ping)?', 'set (it|them) aside', 'rather than', 'not (a|the) lead', 'is noise', 'are noise', 'not relevant', 'irrelevant',
    // talk about the guard itself, e.g. "the lookups were blocked because my reasoning mentioned the ghosts"
    'block(ed)?', 'mentioned',
  ].map((p) => `\\b${p}`).join('|'),
  'i',
);
// The ignored word only inside quotes ("my search used 'ghosts'") is talk
// about the word, not a lead built on it.
const unquoted = (sentence) => sentence.replace(/[“"'‘][^“”"'‘’]{0,40}[”"'’]/g, ' ');
export function leaningOn(text = '', terms = []) {
  if (!terms.length || !text) return [];
  return String(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => ignoredIn(unquoted(sentence), terms).length && !SETTING_ASIDE.test(sentence));
}

// Streets the user names in their note ("find this on Clement Street",
// "somewhere on 24th Ave"), so searches stay on them.
const STREET_TYPES = {
  street: 'St', st: 'St', avenue: 'Ave', ave: 'Ave', av: 'Ave', boulevard: 'Blvd', blvd: 'Blvd', way: 'Way', drive: 'Dr', dr: 'Dr',
  terrace: 'Ter', ter: 'Ter', place: 'Pl', pl: 'Pl', court: 'Ct', ct: 'Ct', lane: 'Ln', ln: 'Ln', alley: 'Alley', road: 'Rd', rd: 'Rd',
};
const LEAD_WORDS = new Set(['on', 'along', 'at', 'near', 'off', 'the', 'this', 'find', 'it', 'in', 'of', 'by', 'around', 'up', 'down', 'is', 'its', "it's", 'somewhere', 'from', 'to', 'and', 'or', 'a', 'same', 'that', 'not']);

// Words that make the street word generic when they come right before it.
const GENERIC_BEFORE = new Set(['the', 'this', 'that', 'a', 'an', 'each', 'every', 'any', 'same', 'whole', 'entire', 'my', 'your', 'our', 'their', 'which', 'what', 'other', 'another', 'next', 'one', 'side', 'main', 'busy', 'quiet', 'residential', 'city', 'his', 'her', 'its']);
// Instructions, not street names ("Check street trees", "Search street signs").
const VERB_WORDS = new Set(['check', 'search', 'look', 'find', 'verify', 'use', 'try', 'compare', 'scan', 'walk', 'see', 'query', 'pull', 'get', 'show', 'list', 'confirm', 'also', 'then', 'please', 'only', 'just']);

export function streetsIn(context = '') {
  const out = [];
  const skip = ignoreSpans(context);
  const re = /([A-Za-z0-9][\w'.-]*(?:\s+[A-Za-z][\w'.-]*)?)\s+(street|st|avenue|ave|av|boulevard|blvd|way|drive|dr|terrace|ter|place|pl|court|ct|lane|ln|alley|road|rd)\b\.?/gi;
  for (const m of String(context).matchAll(re)) {
    if (skip.some(([a, b]) => m.index >= a && m.index < b)) continue; // inside "ignore …": not where it is
    if (/^\s*view\b/i.test(String(context).slice(m.index + m[0].length - (m[0].endsWith('.') ? 1 : 0)))) continue; // "Street View"
    // "Check the street tree database", "look along this street": a street, not a street's name.
    const rawWords = m[1].split(/\s+/);
    if (GENERIC_BEFORE.has(rawWords[rawWords.length - 1].toLowerCase())) continue;
    let words = rawWords.filter((w) => !LEAD_WORDS.has(w.toLowerCase()));
    if (words.every((w) => VERB_WORDS.has(w.toLowerCase()))) continue; // "Check street trees", "search street"
    while (words.length > 1 && VERB_WORDS.has(words[0].toLowerCase())) words = words.slice(1); // "Check Clement St" → Clement St
    if (words.length > 1 && /^\d+[a-z]?$/i.test(words[0])) words = words.slice(1); // "471 29th Street" → 29th St
    if (!words.length) continue;
    // "not on Market St" is not where it is.
    const before = String(context).slice(Math.max(0, m.index - 12), m.index + m[1].length).toLowerCase();
    if (/\bnot\b|\bisn'?t\b/.test(before)) continue;
    const name = words.map((w) => (/^\d/.test(w) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');
    const full = `${name} ${STREET_TYPES[m[2].toLowerCase()]}`;
    if (!out.some((s) => s.full === full)) out.push({ name, full });
  }
  return out;
}

// Does a search query mention one of these streets?
export function mentionsStreet(query = '', streets = []) {
  const q = String(query).toLowerCase();
  return streets.some((s) => q.includes(s.name.toLowerCase()));
}

// A search aimed at a person (an artist found earlier: "Meagan Spendlove mural
// San Francisco", "@real_neil_deal") doesn't need the user's street in it.
const NOT_NAMES = new Set(['San', 'Francisco', 'Bay', 'Area', 'Street', 'Avenue', 'Ave', 'St', 'Blvd', 'Boulevard', 'Park', 'Mural', 'Murals', 'Art', 'Public', 'Paint', 'The', 'City', 'Golden', 'Gate', 'Instagram', 'Facebook', 'Reddit', 'North', 'South', 'East', 'West', 'Inner', 'Outer', 'Upper', 'Lower',
  'District', 'Heights', 'Valley', 'Hill', 'Hills', 'Beach', 'Square', 'Village', 'Richmond', 'Sunset', 'Mission', 'Marina', 'Castro', 'Haight', 'Ashbury',
  'Noe', 'Bernal', 'Potrero', 'Dogpatch', 'Bayview', 'Excelsior', 'Ingleside', 'Glen', 'Twin', 'Peaks', 'Presidio', 'Chinatown', 'Japantown', 'Tenderloin',
  'Nob', 'Russian', 'Telegraph', 'Pacific', 'Hayes', 'Western', 'Addition', 'Cole', 'Duboce', 'Lake', 'Merced', 'Stern', 'Grove', 'Ocean', 'Market',
  'Geary', 'Clement', 'Valencia', 'Fillmore', 'Divisadero', 'Alamo', 'Dolores', 'Embarcadero', 'Fishermans', 'Wharf', 'Union', 'Lands', 'End']);
export function aboutAPerson(query = '', streets = []) {
  let q = String(query);
  if (/@\w|instagram|\bartist\b|\bpainter\b|\bmuralist\b/i.test(q)) return true;
  for (const s of streets) q = q.replace(new RegExp(s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  const words = q.replace(/["“”(),]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i + 1 < words.length; i++) {
    const [a, b] = [words[i], words[i + 1]];
    if (/^[A-Z][a-z'’-]+$/.test(a) && /^[A-Z][a-z'’-]+$/.test(b) && !NOT_NAMES.has(a) && !NOT_NAMES.has(b)) return true;
  }
  return false;
}

// "Ocean Ave San Francisco whale mural" and "whale mural Ocean Ave San Francisco" are the same search.
export const searchKey = (q = '') => [...new Set(String(q).toLowerCase().replace(/[^a-z0-9@ ]+/g, ' ').split(/\s+/).filter(Boolean))].sort().join(' ');
