// Google Maps photos (from the Places API) that the assistant marked as a
// likely or possible match for the user's photo. Only marked photos are shown.
export function PlaceMatches({ matches = [], compact = false }) {
  if (!matches.length) return null;
  const order = { likely: 0, possible: 1 };
  const list = [...matches].sort((a, b) => (order[a.verdict] ?? 2) - (order[b.verdict] ?? 2));
  if (compact) {
    // Inside the best-answer card: photos side by side, the reason and links underneath.
    return (
      <div className="place-matches place-matches--compact">
        <h3 className="place-matches__h">Matching photo{list.length === 1 ? '' : 's'}: {[...new Set(list.map((m) => (m.source === 'page' ? m.sourceLabel : `Google Maps, ${m.place}`)))].join('; ')}</h3>
        <ul className="place-matches__grid">
          {list.map((m) => (
            <li key={m.id} className="place-match place-match--compact">
              {m.src ? (
                <a href={m.src} target="_blank" rel="noreferrer" className="place-match__img" title="Open full size">
                  <img src={m.src} alt={`${m.source === 'page' ? `Photo ${m.id} from ${m.sourceLabel}` : `Google Maps photo ${m.id} of ${m.place}`}`} loading="lazy" referrerPolicy="no-referrer" />
                </a>
              ) : (
                <p className="muted">The photo couldn't be loaded; use the link below.</p>
              )}
              <p>
                <span className={`badge badge--${m.verdict}`}>{m.verdict === 'likely' ? 'Likely match' : 'Possible match'}</span>{' '}
                <span className="muted">{m.source === 'page' ? `${m.id} from ${m.sourceLabel}${m.credit ? `: ${m.credit}` : ''}` : `${m.id} by ${m.credit || 'a Google Maps user'}`}</span>
              </p>
              {m.why && <p className="place-match__why">{m.why}</p>}
              <p className="place-match__links">
                {m.link && <a href={m.link} target="_blank" rel="noreferrer">{m.source === 'page' ? 'Open the page' : 'Open on Google Maps'}</a>}
              </p>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <section className="group place-matches" aria-labelledby="g-place-matches">
      <div className="group__head">
        <h2 id="g-place-matches">Matching photo{list.length === 1 ? '' : 's'}</h2>
        <p className="muted">Photos from Google Maps or the web that the assistant thinks show the same thing as your photo.</p>
      </div>
      <ul className="place-matches__list">
        {list.map((m) => (
          <li key={m.id} className="place-match">
            {m.src ? (
              <a href={m.src} target="_blank" rel="noreferrer" className="place-match__img">
                <img src={m.src} alt={`${m.source === 'page' ? `Photo ${m.id} from ${m.sourceLabel}` : `Google Maps photo ${m.id} of ${m.place}`}`} loading="lazy" referrerPolicy="no-referrer" />
              </a>
            ) : (
              <p className="muted">The photo couldn't be loaded; use the link below.</p>
            )}
            <div className="place-match__body">
              <p>
                <span className={`badge badge--${m.verdict}`}>{m.verdict === 'likely' ? 'Likely match' : 'Possible match'}</span>{' '}
                <strong>{m.place}</strong>
                {m.address ? <span className="muted"> · {m.address}</span> : null}
              </p>
              {m.why && <p>{m.why}</p>}
              <p className="muted">
                {m.source === 'page' ? <>Photo {m.id}{m.credit ? ` (“${m.credit}”)` : ''}, from {m.sourceLabel}</> : <>Photo {m.id} by {m.credit || 'a Google Maps user'}, via Google Maps</>}
              </p>
              <p className="place-match__links">
                {m.link && (
                  <a href={m.link} target="_blank" rel="noreferrer">{m.source === 'page' ? 'Open the page it came from' : 'Open this photo on Google Maps'}</a>
                )}
                {m.mapsUri && (
                  <>
                    {m.link ? ' · ' : ''}
                    <a href={m.mapsUri} target="_blank" rel="noreferrer">Open the place</a>
                  </>
                )}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
