import { useEffect, useState } from 'react';

const LABELS = { correct: 'Correct', close: 'Close', wrong: 'Wrong' };
const HELP = {
  correct: 'The answer above is right.',
  close: 'Right area, wrong building: enter the real address.',
  wrong: 'Not it: enter the real address if you know it.',
};

// "Was this right?" on a finished case. Saved with the case, and the places
// marked here become the solved-cases list the assistant checks on new photos.
export function Feedback({ id, hasAnswer }) {
  const [saved, setSaved] = useState(undefined); // undefined while loading
  const [editing, setEditing] = useState(false);
  const [verdict, setVerdict] = useState(null);
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch(`/api/cases/${id}/feedback`)
      .then((r) => (r.ok ? r.json() : { feedback: null }))
      .then((b) => setSaved(b.feedback || null))
      .catch(() => setSaved(null));
  }, [id]);

  const send = async (body) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/cases/${id}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error || `Server error ${r.status}`);
      setSaved(b.feedback || null);
      setEditing(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const pick = (v) => {
    setVerdict(v);
    setError(null);
    if (v === 'correct') send({ verdict: v, note });
    else setEditing(true);
  };

  if (saved === undefined) return null;

  if (saved && !editing) {
    return (
      <div className={`feedback feedback--${saved.verdict}`}>
        <p>
          <span className={`feedback__badge feedback__badge--${saved.verdict}`}>{LABELS[saved.verdict]}</span>{' '}
          {saved.verdict === 'correct' ? 'You marked this answer correct.' : saved.address ? <>Real answer: <strong>{saved.address}</strong></> : 'You marked this answer wrong.'}
        </p>
        {saved.note && <p className="muted">“{saved.note}”</p>}
        <p className="feedback__actions">
          <button type="button" className="link-btn" onClick={() => { setVerdict(saved.verdict); setAddress(saved.address || ''); setNote(saved.note || ''); setEditing(true); }}>Change</button>
          {' · '}
          <button type="button" className="link-btn" disabled={busy} onClick={() => send({ clear: true })}>Remove</button>
          {' · '}
          <a href="#/solved">All solved cases</a>
        </p>
      </div>
    );
  }

  return (
    <div className="feedback">
      <p className="feedback__q">{hasAnswer ? 'Was this right?' : 'Know the real answer?'}</p>
      <div className="feedback__buttons" role="group" aria-label="Mark this answer">
        {(hasAnswer ? ['correct', 'close', 'wrong'] : ['wrong']).map((v) => (
          <button
            key={v}
            type="button"
            className={`btn-secondary btn-small${verdict === v ? ' is-on' : ''}`}
            aria-pressed={verdict === v}
            disabled={busy}
            onClick={() => pick(v)}
            title={HELP[v]}
          >
            {hasAnswer ? LABELS[v] : 'Enter the real answer'}
          </button>
        ))}
      </div>
      {editing && verdict && verdict !== 'correct' && (
        <form
          className="feedback__form"
          onSubmit={(e) => {
            e.preventDefault();
            send({ verdict, address, note });
          }}
        >
          <label>
            Real address or place
            <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. 2311 42nd Ave, or Balboa Skatepark" />
          </label>
          <label>
            Note (optional)
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. it's the house next door" />
          </label>
          <div className="feedback__actions">
            <button type="submit" className="btn-primary btn-small" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="link-btn" onClick={() => { setEditing(false); setVerdict(null); }}>Cancel</button>
          </div>
        </form>
      )}
      {error && <p className="feedback__error">{error}</p>}
    </div>
  );
}
