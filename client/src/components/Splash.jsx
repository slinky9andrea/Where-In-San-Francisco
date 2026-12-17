import { useEffect, useRef, useState } from 'react';
import { listCases, startCase } from '../api.js';

const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif';

export function StreetSign({ small = false }) {
  return (
    <h1 className={`sign${small ? ' sign--small' : ''}`} aria-label="Solve San Francisco Mystery Locations">
      <span className="sign__post" aria-hidden="true" />
      <span className="sign__blade sign__blade--upper" aria-hidden="true">
        Solve San Francisco
      </span>
      <span className="sign__blade sign__blade--lower" aria-hidden="true">
        Mystery Locations
      </span>
    </h1>
  );
}

function Capabilities({ health, error }) {
  if (error) {
    return <p className="caps caps--error">The server isn’t running. In Terminal, run <code>npm run dev</code> in the project folder.</p>;
  }
  if (!health) return null;
  const c = health.capabilities;
  const spent = health.spendToday || 0;
  const daily = c.dailyBudgetUsd || 0;
  const items = [
    ['Claude', c.claude, 'ANTHROPIC_API_KEY'],
    ['Google Lens', c.lens, 'SERPAPI_API_KEY'],
    ['Cloud Vision', c.vision, 'GOOGLE_CLOUD_API_KEY'],
    ['Street View', c.streetView, 'GOOGLE_MAPS_API_KEY'],
  ];
  return (
    <ul className="caps" aria-label="Connected services">
      {items.map(([label, on, key]) => (
        <li key={label} className={on ? 'caps__on' : 'caps__off'} title={on ? `${label} is connected` : `Add ${key} to .env to turn on ${label}`}>
          <span className="caps__dot" aria-hidden="true" />
          {label}
          {!on && <span className="sr-only"> (off)</span>}
        </li>
      ))}
      {c.claude && daily > 0 && (
        <li className={`caps__spend${spent >= daily ? ' caps__spend--over' : ''}`} title={`Each case stops at about $${(c.caseBudgetUsd || 0).toFixed(2)}. Limits are set in .env.`}>
          Claude today: ${spent.toFixed(2)} of ${daily.toFixed(2)}
        </li>
      )}
    </ul>
  );
}

export const SEARCHES = [
  { key: 'lens', label: 'Google Lens', help: 'Reverse image search with Lens and Cloud Vision', needs: (c) => c.lens || c.vision, missing: 'Add SERPAPI_API_KEY or GOOGLE_CLOUD_API_KEY to .env' },
  { key: 'sfdata', label: 'SF Data Portal', help: 'City address registry, businesses, landmarks' },
  { key: 'streetview', label: 'Street View', help: 'Compare candidates with Street View', needs: (c) => c.streetView, missing: 'Add GOOGLE_MAPS_API_KEY to .env' },
  { key: 'sweeping', label: 'Street Sweeping', help: 'Match a cleaning sign to city blocks' },
  { key: 'murals', label: 'Murals / Art', help: 'Artist signatures, socials, mural and art archives' },
  { key: 'trees', label: 'Street Trees', help: 'Addresses with a kind of tree in front (city tree list)' },
];

const STORE_KEY = 'wisf.searches';
function loadSearches() {
  const all = Object.fromEntries(SEARCHES.map((s) => [s.key, true]));
  try {
    return { ...all, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch {
    return all;
  }
}

function SearchOptions({ value, onChange, caps }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  const available = (s) => !caps || !s.needs || s.needs(caps);
  const allOn = SEARCHES.filter(available).every((s) => value[s.key]);
  return (
    <fieldset className="searches">
      <legend>
        Search with
        <button
          type="button"
          className="link-btn searches__all"
          onClick={() => onChange(Object.fromEntries(SEARCHES.map((s) => [s.key, !allOn])))}
        >
          {allOn ? 'Clear all' : 'Select all'}
        </button>
      </legend>
      <div className="searches__grid">
        {SEARCHES.map((s) => {
          const ok = available(s);
          return (
            <label key={s.key} className={`search${!ok ? ' search--off' : ''}`} title={ok ? '' : s.missing}>
              <input type="checkbox" checked={ok && Boolean(value[s.key])} disabled={!ok} onChange={(e) => set(s.key, e.target.checked)} />
              <span className="search__text">
                <span className="search__label">{s.label}</span>
                <span className="search__help">{ok ? s.help : s.missing}</span>
              </span>
            </label>
          );
        })}
      </div>
      <p className="searches__note">Web search and reading web pages are always on.</p>
    </fieldset>
  );
}

function RecentCases() {
  const [cases, setCases] = useState([]);
  useEffect(() => {
    listCases().then(setCases).catch(() => {});
  }, []);
  if (!cases.length) return null;
  return (
    <section className="recent" aria-labelledby="recent-h">
      <h2 id="recent-h">Recent cases <a className="recent__solved" href="#/solved">Solved cases</a></h2>
      <ul>
        {cases.map((c) => (
          <li key={c.id}>
            <a href={`#/case/${c.id}`}>
              <img src={`/api/cases/${c.id}/image`} alt="" loading="lazy" />
              <span className="recent__text">
                <span className="recent__title">{c.title}</span>
                <span className="recent__place">{c.place || (c.status === 'failed' ? 'Stopped with an error' : 'No location yet')}</span>
              </span>
              {c.usd != null && <span className="recent__cost">${c.usd.toFixed(2)}</span>}
              {c.confidence && <span className={`pill pill--${c.confidence}`}>{c.confidence}</span>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Splash({ health, healthError }) {
  const [redditUrl, setRedditUrl] = useState('');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [context, setContext] = useState('');
  const [searches, setSearches] = useState(loadSearches);
  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(searches));
    } catch {
      /* private window: selection just isn't remembered */
    }
  }, [searches]);
  const [includeComments, setIncludeComments] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  const takeFile = (f) => {
    if (!f) return;
    if (!/^image\//.test(f.type) && !/\.(heic|heif)$/i.test(f.name)) {
      setError('That file isn’t an image. Use a JPEG, PNG, WebP or GIF.');
      return;
    }
    setError(null);
    setFile(f);
  };

  useEffect(() => {
    if (!file) {
      setPreview(null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Paste an image (e.g. "Copy Image" on Reddit) anywhere on the page.
  useEffect(() => {
    const onPaste = (e) => {
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
      if (item) {
        e.preventDefault();
        const blob = item.getAsFile();
        takeFile(new File([blob], `pasted.${blob.type.split('/')[1] || 'png'}`, { type: blob.type }));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const hasInput = Boolean(redditUrl.trim() || file || context.trim() || includeComments || error);
  const clearAll = () => {
    setRedditUrl('');
    setFile(null);
    setContext('');
    setIncludeComments(false);
    setError(null);
    if (inputRef.current) inputRef.current.value = '';
    document.getElementById('reddit')?.focus();
  };

  const looksReddit = /reddit\.com|redd\.it/i.test(redditUrl);
  const canSubmit = (redditUrl.trim() || file) && !busy && !healthError;

  const submit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const id = await startCase({ redditUrl: redditUrl.trim(), file, context: context.trim(), includeComments, options: searches });
      window.location.hash = `#/case/${id}`;
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <main className="splash">
      <header className="splash__head">
        <StreetSign />
        <p className="splash__lede">
          Drop in a photo from r/WhereInSanFrancisco. The assistant asks Google Lens, checks the answer against Street View,
          then works through murals archives, utility-box registries, stairway maps and artists’ socials until something lines up.
        </p>
        <Capabilities health={health} error={healthError} />
      </header>

      <form className="intake" onSubmit={submit}>
        <div className="field">
          <label htmlFor="reddit">Reddit post or image link</label>
          <input
            id="reddit"
            type="url"
            inputMode="url"
            placeholder="https://www.reddit.com/r/WhereInSanFrancisco/comments/…"
            value={redditUrl}
            onChange={(e) => setRedditUrl(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <div className="or" aria-hidden="true">or</div>

        <div
          className={`drop${dragging ? ' drop--over' : ''}${preview ? ' drop--filled' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            takeFile(e.dataTransfer.files?.[0]);
          }}
        >
          <input
            ref={inputRef}
            id="photo"
            type="file"
            accept={ACCEPT}
            className="sr-only"
            onChange={(e) => takeFile(e.target.files?.[0])}
          />
          {preview ? (
            <div className="drop__preview">
              <img src={preview} alt="The photo you added" />
              <div className="drop__meta">
                <span className="drop__name">{file.name}</span>
                <span>{(file.size / 1024 / 1024).toFixed(1)} MB</span>
                <button type="button" className="link-btn" onClick={() => inputRef.current?.click()}>Replace photo</button>
                <button type="button" className="link-btn" onClick={() => setFile(null)}>Remove</button>
              </div>
            </div>
          ) : (
            <label htmlFor="photo" className="drop__empty">
              <strong>Drop a photo here</strong>
              <span>or click to choose one. You can also paste an image with ⌘V.</span>
            </label>
          )}
        </div>

        <div className="field">
          <label htmlFor="context">
            Instructions and context <span className="optional">optional</span>
          </label>
          <p id="context-help" className="field__help">The assistant follows what you write here, so you can steer the search as well as add clues.</p>
          <textarea
            id="context"
            rows={5}
            aria-describedby="context-help"
            placeholder={'e.g. Poster says it’s on 12th Ave in the Inner Richmond. Only check the 500 to 800 blocks. Ignore Lens, it keeps suggesting Puerto Rico. The fleur-de-lis medallion is the key detail.'}
            value={context}
            onChange={(e) => setContext(e.target.value)}
          />
        </div>

        <SearchOptions value={searches} onChange={setSearches} caps={health?.capabilities} />

        {looksReddit && (
          <label className="check">
            <input type="checkbox" checked={includeComments} onChange={(e) => setIncludeComments(e.target.checked)} />
            Read the post’s comments as clues (spoilers if someone already solved it)
          </label>
        )}

        {error && <p className="form-error" role="alert">{error}</p>}

        <div className="actions">
          <button className="go" type="submit" disabled={!canSubmit}>
            {busy ? 'Starting…' : 'Find this place'}
          </button>
          {hasInput && !busy && (
            <button type="button" className="btn-secondary" onClick={clearAll}>
              Clear and start over
            </button>
          )}
        </div>
      </form>

      <RecentCases />
    </main>
  );
}
