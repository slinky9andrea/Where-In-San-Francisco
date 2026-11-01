// Reddit copies of the photo being solved are self-referential: they point back
// at the question, not the answer. Exact matches drop them, but their URLs are
// kept aside because Reddit's file names carry the post title.
const REDDIT_HOST = /(^|\.)(reddit\.com|redd\.it|redditmedia\.com|redditstatic\.com)$/i;

export function isReddit(url) {
  try {
    return REDDIT_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

// Returns [kept, removedUrls]
export function withoutReddit(items, urlOf = (x) => x) {
  const kept = [];
  const removed = [];
  for (const it of items) (isReddit(urlOf(it)) ? removed : kept).push(it);
  return [kept, removed.map(urlOf)];
}
