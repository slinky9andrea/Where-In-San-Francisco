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

export function ignoreList(context = '') {
  const phrases = [];
  for (const m of String(context).matchAll(IGNORE_RE)) {
    const p = m[1].trim().replace(/\s+/g, ' ');
    if (p) phrases.push(p);
  }
  const terms = [...new Set(phrases.flatMap((p) => p.split(/[^A-Za-z0-9'-]+/)).filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase())).map(stem))].filter((t) => t.length >= 3);
  return { phrases, terms };
}

// Which ignored terms a piece of text uses.
export function ignoredIn(text = '', terms = []) {
  if (!terms.length || !text) return [];
  // Returns the words as written in the text, e.g. "Halloween" rather than the stem.
  const found = new Map();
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
