import { useState } from 'react';
import { STATUS_COPY, VERIFY_COPY } from '../kinds.js';
import { PlaceMatches } from './PlaceMatches.jsx';
import { Feedback } from './Feedback.jsx';

function CopyBox({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copybox">
      <div className="copybox__head">
        <h3>Reply for the thread</h3>
        <button
          type="button"
          className="btn-secondary btn-small"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
        >
          {copied ? 'Copied' : 'Copy reply'}
        </button>
      </div>
      <p>{text}</p>
    </div>
  );
}

const BEST_COPY = {
  solved: 'Best answer: confirmed',
  likely: 'Best answer: likely',
  unsolved: 'No confident answer yet',
};

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};

// Shown in the main panel while the investigation is still running, as soon as
// Google Lens returns an exact match or a direct answer.
function EarlyLead({ lens, publicImage }) {
  const sfm = lens?.sfMatches || [];
  const exact = [...sfm, ...(lens?.exactMatches || []).filter((m) => !sfm.some((x) => x.link === m.link))];
  const kg = lens?.knowledgeGraph?.[0];
  const ai = lens?.aiOverview;
  if (!exact.length && !kg && !ai) return null;
  const lensLink = lens.lensUrl || (publicImage ? `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(publicImage)}` : null);
  return (
    <div className="early">
      <p className="early__label">Early lead from Google Lens</p>
      <h2 className="early__title">
        {kg?.title || (sfm.length ? `Match on ${hostOf(sfm[0].link)}` : exact.length ? `Exact match on ${exact.length} page${exact.length === 1 ? '' : 's'}` : 'Lens has a suggestion')}
      </h2>
      {kg?.subtitle && <p className="muted early__sub">{kg.subtitle}</p>}
      {ai && <p className="early__ai">{ai.length > 420 ? `${ai.slice(0, 420)}…` : ai}</p>}
      {exact.length > 0 && (
        <ul className="early__list">
          {exact.slice(0, 4).map((m) => (
            <li key={m.link}>
              {m.thumbnail && <img src={m.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" />}
              <span>
                <a href={m.link} target="_blank" rel="noreferrer">{m.title || hostOf(m.link)}</a>
                <span className="muted"> {m.source || hostOf(m.link)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="early__note">
        Not verified yet. The assistant is checking it against Street View and the other sources now.
        {lensLink && (
          <>
            {' '}
            <a href={lensLink} target="_blank" rel="noreferrer">Open in Lens</a>
          </>
        )}
      </p>
    </div>
  );
}

export function Verdict({ caseId, result, running, error, stoppedError, status, steps, streetViewOn, lens, publicImage, placeMatches = [] }) {
  if (error) {
    return (
      <section className="verdict verdict--error" aria-live="polite">
        <h2>{stoppedError ? 'Investigation stopped' : 'The investigation stopped with an error'}</h2>
        <p>{error}</p>
        <a className="btn-secondary" href="#/">Start a new case</a>
      </section>
    );
  }

  if (!result) {
    const agentSkipped = steps.agent?.state === 'skipped';
    return (
      <section className="verdict verdict--pending" aria-live="polite">
        {running && EarlyLead({ lens, publicImage }) ? (
          <EarlyLead lens={lens} publicImage={publicImage} />
        ) : running ? (
          <>
            <h2>Investigating…</h2>
            <p className="muted">Lens and Vision results appear below as soon as they land. Claude then checks the leads against Street View and the San Francisco sources. The best answer will appear here.</p>
          </>
        ) : agentSkipped ? (
          <>
            <h2>Lens and Vision results only</h2>
            <p className="muted">{steps.agent.detail}</p>
          </>
        ) : (
          <h2>No verdict for this case</h2>
        )}
      </section>
    );
  }

  const id = result.identification || {};
  const loc = result.location || {};
  const v = result.verification || {};
  const place = [loc.address, loc.cross_streets && `near ${loc.cross_streets}`].filter(Boolean).join(', ');

  return (
    <section className={`verdict verdict--${result.status}`} aria-live="polite">
      {result.stopped && (
        <p className="partial-note">
          {result.stopped === 'timeout' ? 'Hit the time limit' : result.stopped === 'budget' ? 'Hit the cost limit for this case' : 'Stopped early'}, so these results are partial. Candidates marked “Not checked yet” are worth a look.
        </p>
      )}
      <p className={`stamp stamp--${result.status}`}>{BEST_COPY[result.status] || STATUS_COPY[result.status] || result.status}</p>
      <h2 className="verdict__what">{id.what}</h2>
      {(loc.name || place) && (
        <p className="verdict__where">
          {loc.name && <strong>{loc.name}</strong>}
          {loc.name && place && <br />}
          {place}
          {loc.neighborhood && <span className="muted"> in {loc.neighborhood}</span>}
        </p>
      )}
      {loc.links && (
        <div className="verdict__actions">
          {loc.links.streetView && (
            <a className="btn-primary" href={loc.links.streetView} target="_blank" rel="noreferrer">Open in Street View</a>
          )}
          <a className="btn-secondary" href={loc.links.maps} target="_blank" rel="noreferrer">Open in Google Maps</a>
        </div>
      )}
      {streetViewOn && Number.isFinite(loc.lat) && Number.isFinite(loc.lng) && (
        <a className="verdict__sv" href={loc.links?.streetView || loc.links?.maps} target="_blank" rel="noreferrer">
          <img
            src={`/api/streetview?lat=${loc.lat}&lng=${loc.lng}${Number.isFinite(loc.heading) ? `&heading=${Math.round(loc.heading)}` : ''}${loc.pano?.id ? `&pano=${encodeURIComponent(loc.pano.id)}` : ''}&fov=80`}
            alt={`Street View at ${loc.name || loc.address || 'the best answer'}`}
            loading="lazy"
          />
        </a>
      )}
      <PlaceMatches matches={placeMatches} compact />
      {loc.notes && <p className="verdict__notes">{loc.notes}</p>}

      <p className="verdict__desc">{id.description}</p>

      <dl className="facts">
        {id.artist && (<><dt>Artist</dt><dd>{id.artist}</dd></>)}
        {id.year && (<><dt>Year</dt><dd>{id.year}</dd></>)}
        {result.signature?.found && (<><dt>Signature</dt><dd>“{result.signature.text}”{result.signature.position && <span className="muted"> ({result.signature.position})</span>}</dd></>)}
        <dt>Confidence</dt>
        <dd className={`conf conf--${id.confidence}`}>{id.confidence}</dd>
      </dl>

      {(VERIFY_COPY.lens[v.lens] || VERIFY_COPY.street_view[v.street_view]) && (
        <div className="checks">
          {VERIFY_COPY.lens[v.lens] && <span className={`check-chip check-chip--${v.lens}`}>{VERIFY_COPY.lens[v.lens]}</span>}
          {VERIFY_COPY.street_view[v.street_view] && (
            <span className={`check-chip check-chip--${v.street_view}`}>{VERIFY_COPY.street_view[v.street_view]}</span>
          )}
        </div>
      )}
      {v.summary && <p className="verdict__summary">{v.summary}</p>}

      {result.reddit_comment && <CopyBox text={result.reddit_comment} />}

      {caseId && !running && <Feedback id={caseId} hasAnswer={Boolean(loc.address || loc.name || Number.isFinite(loc.lat))} />}
    </section>
  );
}
