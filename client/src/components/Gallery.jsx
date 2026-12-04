import { useState } from 'react';

// The pictures the assistant compared with the photo during the case: the
// Paint the City map's box photos and pages or contact sheets from the city's
// utility-box design decks. Grouped by where they came from.
export function Gallery({ items = [] }) {
  const [open, setOpen] = useState(null);
  if (!items.length) return null;
  // Same picture shown twice (e.g. a sheet looked at again) appears once.
  const seen = new Set();
  // Older cases point at Google's photo host, which browsers can't load directly.
  const viaServer = (src) => (/^https:\/\/mymaps\.usercontent\.google\.com\//.test(src) ? `/api/boxphoto?u=${encodeURIComponent(src)}` : src);
  const unique = items.map((it) => ({ ...it, src: viaServer(it.src) })).filter((it) => (seen.has(it.src) ? false : seen.add(it.src)));
  const groups = [...new Set(unique.map((it) => it.group || 'Other pictures'))];
  return (
    <section className="group gallery" aria-labelledby="g-gallery">
      <div className="group__head">
        <h2 id="g-gallery">Pictures the assistant compared</h2>
        <p className="muted">{unique.length} picture{unique.length === 1 ? '' : 's'}. Click one to see it larger.</p>
      </div>
      {groups.map((g) => {
        const mine = unique.filter((it) => (it.group || 'Other pictures') === g);
        return (
          <div key={g} className="gallery__group">
            <h3 className="gallery__h">{g} ({mine.length})</h3>
            <ul className="gallery__grid">
              {mine.map((it) => (
                <li key={it.src}>
                  <button type="button" className="gallery__thumb" onClick={() => setOpen(it)} aria-label={`Show ${it.caption} larger`}>
                    <img src={it.src} alt={it.caption} loading="lazy" referrerPolicy="no-referrer" />
                  </button>
                  <p className="gallery__cap">
                    {it.caption}
                    {it.link && (
                      <>
                        {' '}
                        <a href={it.link} target="_blank" rel="noreferrer">Source</a>
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {open && (
        <div className="gallery__overlay" role="dialog" aria-modal="true" aria-label={open.caption} onClick={() => setOpen(null)}>
          <figure onClick={(e) => e.stopPropagation()}>
            <img src={open.src} alt={open.caption} referrerPolicy="no-referrer" />
            <figcaption>
              {open.caption}
              {open.link && (
                <>
                  {' '}
                  <a href={open.link} target="_blank" rel="noreferrer">Open source</a>
                </>
              )}
              <button type="button" className="btn-secondary btn-small" onClick={() => setOpen(null)}>Close</button>
            </figcaption>
          </figure>
        </div>
      )}
    </section>
  );
}
