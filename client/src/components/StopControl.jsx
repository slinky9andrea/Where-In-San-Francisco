import { useEffect, useState } from 'react';

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Sticky banner shown while a case is running: animated bar, what the
// assistant is doing right now, elapsed time against the limit, and Stop.
export function RunningBanner({ startedAt, timeoutMinutes, stopping, onStop, activity, cost, costBudget }) {
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const elapsed = startedAt ? Math.max(0, (now - new Date(startedAt).getTime()) / 1000) : 0;
  const limit = (timeoutMinutes || 0) * 60;
  const pct = limit ? Math.min(100, (elapsed / limit) * 100) : 0;

  const headline = stopping
    ? stopping === 'timeout'
      ? 'Time limit reached. Writing up what it found so far…'
      : stopping === 'budget'
        ? 'Cost limit for this case reached. Writing up what it found so far…'
        : 'Stopping. Writing up what it found so far…'
    : 'Investigating…';

  return (
    <div className={`running${stopping ? ' running--stopping' : ''}`} role="status" aria-live="polite">
      <div className="running__stripe" aria-hidden="true" />
      <div className="running__inner">
        <span className="running__beacon" aria-hidden="true" />
        <div className="running__text">
          <strong>{headline}</strong>
          {activity && <span className="running__now">{activity}</span>}
        </div>
        <div className="running__clock" aria-label={`${fmt(elapsed)} elapsed${limit ? ` of a ${timeoutMinutes} minute limit` : ''}`}>
          <span>
            {fmt(elapsed)}
            {limit > 0 && <span className="running__limit"> / {timeoutMinutes}:00</span>}
          </span>
          {limit > 0 && (
            <span className="running__meter" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </span>
          )}
        </div>
        {cost != null && (
          <div className="running__clock running__cost" aria-label={`About ${cost.toFixed(2)} dollars spent of a ${(costBudget || 0).toFixed(2)} dollar limit`}>
            <span>
              ${cost.toFixed(2)}
              {costBudget > 0 && <span className="running__limit"> / ${costBudget.toFixed(2)}</span>}
            </span>
            {costBudget > 0 && (
              <span className="running__meter" aria-hidden="true">
                <span style={{ width: `${Math.min(100, (cost / costBudget) * 100)}%` }} />
              </span>
            )}
          </div>
        )}
        {!stopping && (
          <button
            type="button"
            className="btn-stop"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onStop();
              } catch (e) {
                setError(e.message);
                setBusy(false);
              }
            }}
          >
            {busy ? 'Stopping…' : 'Stop and show results so far'}
          </button>
        )}
      </div>
      {error && <p className="form-error running__error">{error}</p>}
    </div>
  );
}
