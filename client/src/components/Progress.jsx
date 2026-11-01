import { useEffect, useState } from 'react';
import { hostOf } from '../kinds.js';
import { SEARCHES } from './Splash.jsx';

const STEP_LABELS = {
  reddit: 'Reddit post',
  image: 'Photo',
  lens: 'Google Lens',
  vision: 'Cloud Vision',
  agent: 'Claude investigation',
};

const STATE_COPY = { running: 'Working', done: 'Done', skipped: 'Skipped', failed: 'Failed' };

function Activity({ items }) {
  return (
    <ol className="activity">
      {items.map((a, i) => {
        if (a.type === 'note') return <li key={i} className="activity__note">{a.text}</li>;
        if (a.type === 'search_results') {
          if (a.error) return <li key={i} className="activity__muted">Search error: {a.error}</li>;
          if (!a.results.length) return null;
          return (
            <li key={i} className="activity__results">
              {a.results.map((r) => (
                <a key={r.url} href={r.url} target="_blank" rel="noreferrer" title={r.title}>{hostOf(r.url)}</a>
              ))}
            </li>
          );
        }
        return (
          <li key={i} className={`activity__tool${a.failed ? ' activity__tool--failed' : ''}`} data-tool={a.tool}>
            {a.summary}
          </li>
        );
      })}
    </ol>
  );
}

export function Progress({ state, running }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!running && state.result) setOpen(false);
  }, [running, state.result]);

  const steps = state.stepOrder.map((id) => state.steps[id]);
  const toolCount = state.activity.filter((a) => a.type === 'tool').length;

  return (
    <section className={`progress${running ? ' progress--running' : ''}`} aria-labelledby="progress-h">
      <div className="progress__head">
        <h2 id="progress-h">Investigation Details</h2>
        <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide steps' : `Show all steps (${toolCount} checks)`}
        </button>
      </div>
      {state.options && (
        <p className="progress__searches">
          <span className="muted">Searches: </span>
          {SEARCHES.map((s) => (
            <span key={s.key} className={`chip${state.options[s.key] ? ' chip--strong' : ' chip--off'}`}>
              {s.label}
              <span className="sr-only">{state.options[s.key] ? ' (on)' : ' (off)'}</span>
            </span>
          ))}
        </p>
      )}
      {state.instructions && (
        <blockquote className="progress__instructions">
          <span className="muted">Your instructions</span>
          <p>{state.instructions}</p>
        </blockquote>
      )}
      <ol className="steps">
        {steps.map((s) => (
          <li key={s.id} className={`steps__item steps__item--${s.state}`}>
            <span className="steps__label">{STEP_LABELS[s.id] || s.label}</span>
            <span className="steps__state">{STATE_COPY[s.state]}</span>
            {s.detail && <span className="steps__detail">{s.detail}</span>}
          </li>
        ))}
      </ol>
      {open && state.activity.length > 0 && <Activity items={state.activity} />}
    </section>
  );
}
