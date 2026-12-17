import { useEffect, useState } from 'react';
import Splash from './components/Splash.jsx';
import CaseView from './components/CaseView.jsx';
import SolvedView from './components/SolvedView.jsx';
import { getHealth } from './api.js';

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const m = hash.match(/^#\/case\/([\w-]+)/);
  if (/^#\/solved\b/.test(hash)) return { solved: true };
  return m ? { caseId: m[1] } : {};
}

export default function App() {
  const { caseId, solved } = useHashRoute();
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState(null);

  useEffect(() => {
    getHealth().then(setHealth).catch((e) => setHealthError(e.message));
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [caseId, solved]);

  return (
    <div className="app">
      {caseId ? (
        <CaseView key={caseId} id={caseId} capabilities={health?.capabilities} />
      ) : solved ? (
        <SolvedView />
      ) : (
        <Splash health={health} healthError={healthError} />
      )}
      <footer className="footer">
        Runs on this Mac only. Treat results as leads to check, not proof.
      </footer>
    </div>
  );
}
