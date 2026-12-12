import { safeFetch } from './net.js';

// Resolves anything a person might paste from Reddit into an image URL plus
// the post's text. Handles:
//   i.redd.it/<file>                        direct image
//   preview.redd.it/<file>?width=..&s=..    preview image (query string kept)
//   preview.redd.it/<slug>-v0-<id>.png      unsigned preview: fetched from i.redd.it/<id>
//   reddit.com/r/<sub>/comments/<id>/...    post (single image, gallery, crosspost)
//   reddit.com/r/<sub>/s/<code>             share link (followed to the post)
//   redd.it/<id>, reddit.com/gallery/<id>   short links
//   any other direct image URL (imgur etc.)

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif)(\?|$)/i;
const unescapeHtml = (s) => (s || '').replace(/&amp;/g, '&');

export function looksLikeDirectImage(u) {
  return /(^|\.)i\.redd\.it$|(^|\.)preview\.redd\.it$|(^|\.)i\.imgur\.com$/.test(u.hostname) || IMAGE_EXT.test(u.pathname);
}

async function fetchPostJson(postUrl) {
  const u = new URL(postUrl);
  const clean = `${u.origin}${u.pathname.replace(/\/$/, '')}`;
  const attempts = [
    `${clean}.json?raw_json=1&limit=25`,
    `${clean.replace('://www.reddit.com', '://old.reddit.com').replace('://reddit.com', '://old.reddit.com')}.json?raw_json=1&limit=25`,
  ];
  let lastErr;
  for (const url of attempts) {
    try {
      const res = await safeFetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Reddit returned HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

function imagesFromPost(post) {
  const p = post.crosspost_parent_list?.[0] || post;
  const out = [];
  if (p.is_gallery && p.media_metadata) {
    const order = p.gallery_data?.items?.map((i) => i.media_id) || Object.keys(p.media_metadata);
    for (const id of order) {
      const m = p.media_metadata[id];
      const src = m?.s?.u || m?.s?.gif;
      if (src) out.push(unescapeHtml(src));
    }
  }
  const direct = p.url_overridden_by_dest || p.url;
  if (!out.length && direct && IMAGE_EXT.test(direct)) out.push(unescapeHtml(direct));
  if (!out.length && p.preview?.images?.[0]?.source?.url) out.push(unescapeHtml(p.preview.images[0].source.url));
  return out;
}

export async function resolveReddit(input, { includeComments = false } = {}) {
  let u;
  try {
    u = new URL(input.trim());
  } catch {
    throw new Error('That doesn\'t look like a URL. Paste a Reddit post link or an i.redd.it image link.');
  }

  // preview.redd.it/<title-slug>-v0-<id>.png without its signed ?s=… query is refused by
  // Reddit; the same picture is at i.redd.it/<id>.<ext>. The slug is the post title.
  if (u.hostname === 'preview.redd.it') {
    const file = u.pathname.slice(1);
    const m = /^(?:(.+)-v0-)?([a-z0-9]+)\.(jpe?g|png|webp|gif)$/i.exec(file);
    const slugTitle = m?.[1] ? m[1].replace(/-/g, ' ') : null;
    const tries = [];
    if (u.searchParams.get('s')) tries.push(u.toString());
    if (m) {
      const exts = [...new Set([m[3].toLowerCase(), 'jpeg', 'png', 'jpg', 'webp', 'gif'])];
      for (const ext of exts) tries.push(`https://i.redd.it/${m[2]}.${ext}`);
    }
    if (!tries.includes(u.toString())) tries.push(u.toString());
    for (const t of tries) {
      const res = await safeFetch(t, { headers: { Accept: 'image/*' } }).catch(() => null);
      const ok = res?.ok && /^image\//i.test(res.headers.get('content-type') || '');
      res?.body?.cancel?.().catch(() => {});
      if (ok) return { imageUrl: t, images: [t], postUrl: null, slugTitle };
    }
    throw new Error('Reddit wouldn\'t share that preview image. Paste the post link instead, or open the image, save it and upload it.');
  }

  if (looksLikeDirectImage(u)) {
    return { imageUrl: u.toString(), images: [u.toString()], postUrl: null };
  }

  // Follow share links (/s/<code>), redd.it and gallery short links to the canonical post.
  let postUrl = u.toString();
  if (/\/s\/\w+/.test(u.pathname) || u.hostname === 'redd.it' || u.pathname.startsWith('/gallery/')) {
    const res = await safeFetch(postUrl, { method: 'GET' });
    postUrl = res.finalUrl || postUrl;
    if (u.pathname.startsWith('/gallery/') && !/\/comments\//.test(postUrl)) {
      postUrl = `https://www.reddit.com/comments/${u.pathname.split('/')[2]}`;
    }
    if (u.hostname === 'redd.it' && !/\/comments\//.test(postUrl)) {
      postUrl = `https://www.reddit.com/comments/${u.pathname.slice(1)}`;
    }
  }
  if (!/\/comments\//.test(new URL(postUrl).pathname)) {
    throw new Error('Paste a link to a Reddit post (…/comments/…) or a direct image link.');
  }

  const data = await fetchPostJson(postUrl);
  const post = data?.[0]?.data?.children?.[0]?.data;
  if (!post) throw new Error('Reddit didn\'t return the post. It may be deleted or private.');
  const images = imagesFromPost(post);
  if (!images.length) throw new Error('That post has no image Reddit will share. Save the photo and upload it instead.');

  const comments = includeComments
    ? (data?.[1]?.data?.children || [])
        .filter((c) => c.kind === 't1' && c.data?.body)
        .slice(0, 20)
        .map((c) => ({ author: c.data.author, score: c.data.score, body: c.data.body.slice(0, 600) }))
    : [];

  return {
    imageUrl: images[0],
    images,
    postUrl: `https://www.reddit.com${post.permalink}`,
    title: post.title,
    selftext: (post.selftext || '').slice(0, 2000),
    author: post.author,
    flair: post.link_flair_text || null,
    subreddit: post.subreddit,
    created: new Date(post.created_utc * 1000).toISOString(),
    comments,
  };
}
