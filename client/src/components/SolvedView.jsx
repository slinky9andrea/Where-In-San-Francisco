import { useEffect, useState } from 'react';
import { StreetSign } from './Splash.jsx';

const LABELS = { correct: 'Correct', close: 'Close', wrong: 'Wrong' };

// Every case you marked, with the app's hit rate. These are also the places the
// assistant checks first on a new photo (the solved_cases search).
export default function SolvedView() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    fetch('/api/solved').then((r) => r.json()).then(setData).catch((e) => setError(e.message));
  }, []);
  const s = data?.stats;
  const pct = (n) => (s?.total ? Math.round((n / s.total) * 100) : 0);
  return (
    <main className="solved">
      <nav className="case__nav">
        <a href="#/" className="case__home" aria-label="Back to start"><StreetSign small /></a>
        <a href="#/" className="btn-secondary">New case</a>
      </nav>
      <h1>Solved cases</h1>
      <p className="muted">Cases you marked Correct, Close or Wrong. The assistant searches the real answers here first on every new photo.</p>
      {error && <p className="feedback__error">{error}</p>}
      {s && (
        <div className="solved__stats">
          <div><strong>{s.total}</strong><span>marked</span></div>
          <div><strong>{pct(s.correct)}%</strong><span>correct ({s.correct})</span></div>
          <div><strong>{pct(s.close)}%</strong><span>close ({s.close})</span></div>
          <div><strong>{pct(s.wrong)}%</strong><span>wrong ({s.wrong})</span></div>
        </div>
      )}
      {data && !data.cases.length && <p>No cases marked yet. Open a finished case and use “Was this right?” in the answer card.</p>}
      {data?.cases?.length > 0 && (
        <ul className="solved__list">
          {data.cases.map((c) => (
            <li key={c.id}>
              <a href={`#/case/${c.id}`} className="solved__row">
                <img src={`/api/cases/${c.id}/image`} alt="" loading="lazy" />
                <span className="solved__text">
                  <span className="solved__what">{c.what || 'Photo'}</span>
                  <span>
                    <span className="muted">Real answer: </span>
                    {c.answer ? [c.answer.name, c.answer.address].filter(Boolean).join(', ') : <span className="muted">not entered</span>}
                  </span>
                  {c.verdict !== 'correct' && (
                    <span className="muted">App guessed: {[c.guess.name, c.guess.address].filter(Boolean).join(', ') || 'no answer'}</span>
                  )}
                  {c.note && <span className="muted">“{c.note}”</span>}
                </span>
                <span className={`feedback__badge feedback__badge--${c.verdict}`}>{LABELS[c.verdict]}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
