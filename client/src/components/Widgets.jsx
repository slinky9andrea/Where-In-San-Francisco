import { useState } from 'react';
import { KINDS, GROUPS, SUPPORTS_COPY, VERIFY_COPY, hostOf } from '../kinds.js';

const VISUAL_KINDS = new Set(['lens', 'vision', 'street_view', 'maps']);

function Widget({ kind, title, actions, children, verdict }) {
  return (
    <article className={`widget widget--${kind}`}>
      <header className="widget__head">
        <h3>{title}</h3>
        {verdict && <span className={`check-chip check-chip--${verdict.state}`}>{verdict.label}</span>}
      </header>
      {children}
      {actions && <div className="widget__actions">{actions}</div>}
    </article>
  );
}

export function EvidenceItem({ e }) {
  return (
    <li className={`evidence evidence--${e.supports}`}>
      {e.image && <img className="evidence__thumb" src={e.image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
      <div className="evidence__body">
        <a href={e.url} target="_blank" rel="noreferrer" className="evidence__title">{e.title}</a>
        <span className="evidence__host">{hostOf(e.url)}</span>
        <p>{e.detail}</p>
        <p className="evidence__tags">
          <span className={`tag tag--${e.supports}`}>{SUPPORTS_COPY[e.supports] || e.supports}</span>
          <span className={`tag tag--strength-${e.strength}`}>{e.strength} evidence</span>
          {e.linkSeen === false && (
            <span className="tag tag--warn" title="This exact link didn’t appear in any search result or page the assistant read. Open it before relying on it.">
              Unconfirmed link
            </span>
          )}
        </p>
      </div>
    </li>
  );
}

function EvidenceList({ items }) {
  if (!items?.length) return null;
  return <ul className="evidence-list">{items.map((e, i) => <EvidenceItem key={`${e.url}-${i}`} e={e} />)}</ul>;
}

const ofKind = (evidence, ...kinds) => (evidence || []).filter((e) => kinds.includes(e.kind));

function Skipped({ data }) {
  if (data?.skipped) return <p className="muted">{data.skipped}</p>;
  if (data?.error) return <p className="widget__error">{data.error}</p>;
  return null;
}

export function LensWidget({ lens, evidence, publicImage, verdict }) {
  if (!lens) return <Widget kind="lens" title="Google Lens"><p className="muted">Waiting for Lens…</p></Widget>;
  const lensLink = lens.lensUrl || (publicImage ? `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(publicImage)}` : 'https://lens.google.com/');
  const v = verdict && { state: verdict, label: VERIFY_COPY.lens[verdict] };
  return (
    <Widget
      kind="lens"
      title="Google Lens"
      verdict={v}
      actions={
        <a className="btn-secondary btn-small" href={lensLink} target="_blank" rel="noreferrer">
          {lens.lensUrl || publicImage ? 'Open this search in Lens' : 'Open Lens to upload the photo'}
        </a>
      }
    >
      <Skipped data={lens} />
      {lens.aiOverview && (
        <blockquote className="lens__ai">
          <span className="muted">{lens.question ? `Lens, asked “${lens.question}”` : 'Lens AI overview'}</span>
          <p>{lens.aiOverview}</p>
        </blockquote>
      )}
      {lens.knowledgeGraph?.length > 0 && (
        <p className="chips">
          {lens.knowledgeGraph.map((k) =>
            k.link ? <a key={k.title} className="chip" href={k.link} target="_blank" rel="noreferrer">{k.title}</a> : <span key={k.title} className="chip">{k.title}</span>,
          )}
        </p>
      )}
      <EvidenceList items={ofKind(evidence, 'lens')} />
      {lens.exactMatches?.length > 0 && (
        <>
          <h4>Pages with this exact photo</h4>
          <ul className="linklist">
            {lens.exactMatches.map((m) => (
              <li key={m.link}>
                <a href={m.link} target="_blank" rel="noreferrer">{m.title || hostOf(m.link)}</a>
                <span className="muted"> {m.source || hostOf(m.link)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {lens.visualMatches?.length > 0 && (
        <>
          <h4>Visual matches</h4>
          <ul className="thumbs">
            {lens.visualMatches.slice(0, 12).map((m) => (
              <li key={m.link}>
                <a href={m.link} target="_blank" rel="noreferrer" title={`${m.title} — ${m.source || hostOf(m.link)}`}>
                  {m.thumbnail ? <img src={m.thumbnail} alt={m.title} loading="lazy" referrerPolicy="no-referrer" /> : <span>{m.title}</span>}
                  <span className="thumbs__src">{m.source || hostOf(m.link)}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {!lens.skipped && !lens.error && !lens.visualMatches?.length && !lens.exactMatches?.length && <p className="muted">Lens found no matches.</p>}
    </Widget>
  );
}

function VisionPages({ pages, fullMatches, entities }) {
  const [showLoose, setShowLoose] = useState(false);
  const full = pages.filter((p) => p.full);
  const loose = pages.filter((p) => !p.full);
  return (
    <>
      {(full.length > 0 || fullMatches.length > 0) && (
        <>
          <h4>Exact matches of this photo</h4>
          <ul className="linklist">
            {full.map((p) => (
              <li key={p.url}>
                <a href={p.url} target="_blank" rel="noreferrer">{p.title || hostOf(p.url)}</a>
                <span className="muted"> {hostOf(p.url)}</span>
              </li>
            ))}
            {fullMatches.slice(0, 4).map((u) => (
              <li key={u}>
                <a href={u} target="_blank" rel="noreferrer">Copy of the image</a>
                <span className="muted"> {hostOf(u)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {(loose.length > 0 || entities.length > 0) && (
        <>
          <button type="button" className="link-btn vision__toggle" onClick={() => setShowLoose((v) => !v)} aria-expanded={showLoose}>
            {showLoose ? 'Hide loose matches' : `Show ${loose.length} loosely related page${loose.length === 1 ? '' : 's'} (often noise)`}
          </button>
          {showLoose && (
            <>
              {entities.length > 0 && (
                <p className="chips">
                  {entities.slice(0, 8).map((e) => <span key={e.description} className="chip">{e.description}</span>)}
                </p>
              )}
              <ul className="linklist">
                {loose.map((p) => (
                  <li key={p.url}>
                    <a href={p.url} target="_blank" rel="noreferrer">{p.title || hostOf(p.url)}</a>
                    <span className="muted"> {hostOf(p.url)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}

export function VisionWidget({ vision, evidence }) {
  if (!vision) return <Widget kind="vision" title="Google Cloud Vision"><p className="muted">Waiting for Vision…</p></Widget>;
  return (
    <Widget kind="vision" title="Google Cloud Vision">
      <Skipped data={vision} />
      {vision.note && <p className="muted">{vision.note}</p>}
      {vision.landmarks?.length > 0 && (
        <>
          <h4>Landmarks</h4>
          <ul className="linklist">
            {vision.landmarks.map((l) => (
              <li key={l.name}>
                {l.lat ? (
                  <a href={`https://www.google.com/maps/search/?api=1&query=${l.lat},${l.lng}`} target="_blank" rel="noreferrer">{l.name}</a>
                ) : l.name}
                <span className="muted"> score {l.score}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {vision.bestGuess?.length > 0 && (
        <p className="vision__label">
          <span className="muted">Vision's one-word label for the photo: </span>
          <strong>{vision.bestGuess.join(', ')}</strong>
          <span className="muted"> (a description of the image, not a place)</span>
        </p>
      )}
      <EvidenceList items={ofKind(evidence, 'vision')} />
      <VisionPages pages={vision.pages || []} fullMatches={vision.fullMatches || []} entities={vision.entities || []} />
      {vision.text && (
        <>
          <h4>Text read from the photo</h4>
          <pre className="ocr">{vision.text}</pre>
        </>
      )}
    </Widget>
  );
}

function svThumb({ lat, lng, heading = 0, fov = 90, pitch = 5, pano }) {
  return `/api/streetview?lat=${lat}&lng=${lng}&heading=${heading}&fov=${fov}&pitch=${pitch}${pano ? `&pano=${encodeURIComponent(pano)}` : ''}`;
}

export function StreetViewWidget({ views, location, evidence, verdict, streetViewOn }) {
  const v = verdict && { state: verdict, label: VERIFY_COPY.street_view[verdict] };
  const hasPoint = typeof location?.lat === 'number' && typeof location?.lng === 'number';
  return (
    <Widget kind="street_view" title="Google Maps & Street View" verdict={v}>
      {hasPoint && streetViewOn && (
        <a className="sv-hero" href={location.links?.streetView || location.links?.maps} target="_blank" rel="noreferrer">
          <img src={svThumb({ lat: location.lat, lng: location.lng, heading: location.heading ?? 0, pano: location.pano?.id })} alt={`Street View at ${location.name || 'the answer'}`} loading="lazy" />
          <span>Street View at the answer{location.heading != null ? `, facing ${Math.round(location.heading)}°` : ''}</span>
        </a>
      )}
      {location?.links && (
        <p className="row-links">
          {location.links.streetView && <a href={location.links.streetView} target="_blank" rel="noreferrer">Street View</a>}
          <a href={location.links.maps} target="_blank" rel="noreferrer">Google Maps</a>
        </p>
      )}
      <EvidenceList items={ofKind(evidence, 'street_view', 'maps')} />
      {views.length > 0 && (
        <>
          <h4>Places the assistant checked</h4>
          <ul className="sv-checks">
            {views.map((sv, i) => (
              <li key={i}>
                <a href={sv.links.streetView} target="_blank" rel="noreferrer">
                  {streetViewOn && <img src={svThumb({ lat: sv.lat, lng: sv.lng, heading: sv.shots?.[0]?.heading, fov: sv.shots?.[0]?.fov, pitch: sv.shots?.[0]?.pitch, pano: sv.pano })} alt="" loading="lazy" />}
                  <span>{sv.title}</span>
                </a>
                <span className="muted">{sv.date ? `Imagery from ${sv.date}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {!streetViewOn && <p className="muted">Street View checks are off. Add GOOGLE_MAPS_API_KEY to .env so the assistant can compare the photo with Street View itself.</p>}
      {!hasPoint && !views.length && streetViewOn && <p className="muted">No location checked yet.</p>}
    </Widget>
  );
}

export function EvidenceGroups({ evidence }) {
  const rest = (evidence || []).filter((e) => !VISUAL_KINDS.has(e.kind));
  if (!rest.length) return null;
  return GROUPS.map((g) => {
    const kinds = Object.keys(KINDS).filter((k) => KINDS[k].group === g.id && rest.some((e) => (KINDS[e.kind] ? e.kind : 'other') === k));
    if (!kinds.length) return null;
    return (
      <section className="group" key={g.id} aria-labelledby={`g-${g.id}`}>
        <h2 id={`g-${g.id}`}>{g.title}</h2>
        <div className="widgets">
          {kinds.map((k) => (
            <Widget key={k} kind={k} title={KINDS[k].label}>
              <EvidenceList items={rest.filter((e) => (KINDS[e.kind] ? e.kind : 'other') === k)} />
            </Widget>
          ))}
        </div>
      </section>
    );
  });
}

export function SourcesChecked({ items }) {
  if (!items?.length) return null;
  return (
    <section className="group" aria-labelledby="g-checked">
      <h2 id="g-checked">Sources checked</h2>
      <table className="checked">
        <thead>
          <tr><th scope="col">Source</th><th scope="col">Result</th><th scope="col">Notes</th></tr>
        </thead>
        <tbody>
          {items.map((s, i) => (
            <tr key={i} className={`checked--${s.result}`}>
              <td>{s.source}</td>
              <td>{s.result === 'found' ? 'Found a lead' : s.result === 'nothing' ? 'Nothing' : 'Skipped'}</td>
              <td>{s.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function NextSteps({ result }) {
  const alts = result.alternatives || [];
  const steps = result.next_steps || [];
  if (!alts.length && !steps.length) return null;
  return (
    <section className="group group--split" aria-label="What to try next">
      {alts.length > 0 && (
        <div>
          <h2>Other candidates</h2>
          <ul className="plain">
            {alts.map((a, i) => (
              <li key={i}>
                <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${a.place}, San Francisco, CA`)}`} target="_blank" rel="noreferrer">{a.place}</a>
                <span> {a.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {steps.length > 0 && (
        <div>
          <h2>Check it yourself</h2>
          <ul className="plain">{steps.map((s, i) => <li key={i}>{s}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
