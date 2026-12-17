import { useEffect, useReducer, useState } from 'react';
import { streamCase, stopCase } from '../api.js';
import { StreetSign } from './Splash.jsx';
import { Verdict } from './Verdict.jsx';
import { Progress } from './Progress.jsx';
import { Candidates, AllLocations } from './Candidates.jsx';
import { Gallery } from './Gallery.jsx';
import { PlaceMatches } from './PlaceMatches.jsx';
import { CasePrompt } from './CasePrompt.jsx';
import { RunningBanner } from './StopControl.jsx';
import { LensWidget, VisionWidget, StreetViewWidget, EvidenceGroups, SourcesChecked, NextSteps } from './Widgets.jsx';

const initial = {
  status: 'running',
  steps: {},
  stepOrder: [],
  image: null,
  reddit: null,
  lens: null,
  vision: null,
  activity: [],
  streetViews: [],
  crops: [],
  gallery: [],
  placeMatches: [],
  crossChecked: false,
  result: null,
  usage: null,
  error: null,
  startedAt: null,
  timeoutMinutes: null,
  stopping: null,
};

function reducer(state, evt) {
  switch (evt.type) {
    case 'reset':
      return initial;
    case 'step': {
      const stepOrder = state.stepOrder.includes(evt.id) ? state.stepOrder : [...state.stepOrder, evt.id];
      return { ...state, stepOrder, steps: { ...state.steps, [evt.id]: evt } };
    }
    case 'case':
      return { ...state, startedAt: evt.startedAt, timeoutMinutes: evt.timeoutMinutes, options: evt.options || null, instructions: evt.instructions || null, input: evt.input || null };
    case 'stopping':
      return { ...state, stopping: evt.reason };
    case 'cost':
      return { ...state, cost: evt.usd, costBudget: evt.budget };
    case 'image':
      return { ...state, image: evt };
    case 'reddit':
      return { ...state, reddit: evt.reddit };
    case 'lens':
      return { ...state, lens: evt.lens };
    case 'vision':
      return { ...state, vision: evt.vision };
    case 'note':
    case 'search_results':
      return { ...state, activity: [...state.activity, evt] };
    case 'tool': {
      const next = { ...state, activity: [...state.activity, evt] };
      if (evt.ui?.kind === 'street_view') next.streetViews = [...state.streetViews, evt.ui];
      if (evt.ui?.kind === 'street_view_walk') next.streetViews = [...state.streetViews, ...(evt.ui.frames || [])];
      if (evt.ui?.kind === 'crop') next.crops = [...state.crops, evt.ui];
      // The street-tree × building cross-reference ran (ui.both is its overlap count, 0 included).
      if (evt.ui?.kind === 'addresses' && evt.ui.both != null) next.crossChecked = true;
      if (evt.ui?.kind === 'place_match' && evt.ui.match) next.placeMatches = [...state.placeMatches.filter((m) => m.id !== evt.ui.match.id), evt.ui.match];
      // Matching Google Maps photos sit in the best-answer card, not the gallery further down.
      const pics = evt.ui?.kind === 'gallery' ? evt.ui : evt.ui?.kind === 'place_match' ? null : evt.ui?.gallery;
      if (pics?.items?.length) next.gallery = [...state.gallery, ...pics.items.map((it) => ({ ...it, group: pics.group }))];
      return next;
    }
    case 'result':
      return { ...state, result: evt.result, usage: evt.usage };
    case 'error':
      return { ...state, error: evt.message, stoppedError: Boolean(evt.stopped) };
    case 'done':
      return { ...state, status: evt.status };
    default:
      return state;
  }
}

function Photo({ image, crops, reddit }) {
  const [showCrops, setShowCrops] = useState(true);
  if (!image) return <div className="photo photo--loading" aria-label="Loading photo" />;
  return (
    <figure className="photo">
      <div className="photo__frame">
        <img src={image.url} alt="The photo being located" />
        {showCrops &&
          crops.map((c, i) => (
            <span
              key={i}
              className="photo__crop"
              style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%` }}
              title={c.why || 'Zoomed in here'}
            />
          ))}
      </div>
      <figcaption>
        {reddit?.title ? (
          <>
            <a href={reddit.postUrl || reddit.imageUrl} target="_blank" rel="noreferrer">{reddit.title}</a>
            {reddit.author && <span className="muted"> by u/{reddit.author}</span>}
          </>
        ) : (
          <span className="muted">
            {image.width}×{image.height}
            {image.gps && `, GPS in photo: ${image.gps.lat.toFixed(5)}, ${image.gps.lng.toFixed(5)}`}
          </span>
        )}
        {crops.length > 0 && (
          <button type="button" className="link-btn" onClick={() => setShowCrops((v) => !v)}>
            {showCrops ? 'Hide' : 'Show'} zoomed areas ({crops.length})
          </button>
        )}
      </figcaption>
    </figure>
  );
}

export default function CaseView({ id, capabilities }) {
  const [state, dispatch] = useReducer(reducer, initial);

  useEffect(() => streamCase(id, dispatch, () => dispatch({ type: 'reset' })), [id]);

  const running = state.status === 'running';
  const r = state.result;
  // Older cases have no options recorded: treat everything as on.
  const streetViewOn = Boolean(capabilities?.streetView) && state.options?.streetview !== false;
  const publicImage = state.reddit?.imageUrl;

  // Show progress in the browser tab too, so it's visible from other tabs.
  useEffect(() => {
    const base = 'Where in San Francisco Assistant';
    document.title = running ? `Investigating… | ${base}` : r?.location?.name || r?.location?.address ? `${r.location.name || r.location.address} | ${base}` : base;
    return () => {
      document.title = base;
    };
  }, [running, r]);

  // The latest thing the assistant did, for the running banner.
  const latest = [...state.activity].reverse().find((a) => a.type === 'tool' || a.type === 'note');
  const runningStep = state.stepOrder.map((k) => state.steps[k]).filter((x) => x.state === 'running').pop();
  const activity = latest
    ? latest.type === 'tool'
      ? latest.summary
      : latest.text.length > 140
        ? `${latest.text.slice(0, 140)}…`
        : latest.text
    : runningStep?.label;

  return (
    <main className="case">
      {running && (
        <RunningBanner
          startedAt={state.startedAt}
          timeoutMinutes={state.timeoutMinutes}
          stopping={state.stopping}
          onStop={() => stopCase(id)}
          activity={activity}
          cost={state.cost}
          costBudget={state.costBudget ?? capabilities?.caseBudgetUsd}
        />
      )}
      <nav className="case__nav">
        <a href="#/" className="case__home" aria-label="Back to start">
          <StreetSign small />
        </a>
        <a href="#/" className="btn-secondary">New case</a>
      </nav>

      <section className="case__top">
        <Photo image={state.image} crops={state.crops} reddit={state.reddit} />
        <Verdict
          caseId={id}
          result={r}
          running={running}
          error={state.error}
          stoppedError={state.stoppedError}
          status={state.status}
          steps={state.steps}
          streetViewOn={streetViewOn}
          lens={state.lens}
          publicImage={publicImage}
          placeMatches={state.placeMatches}
        />
      </section>

      {!r && <PlaceMatches matches={state.placeMatches} />}

      {r && <Candidates candidates={r.candidates} best={r.location} streetViewOn={streetViewOn} />}

      <Progress state={state} running={running} />

      {(state.lens || state.vision || state.streetViews.length > 0 || r?.location) && (
        <section className="group" aria-labelledby="g-visual">
          <h2 id="g-visual">Lens, Vision and Street View</h2>
          <div className="widgets">
            <LensWidget lens={state.lens} evidence={r?.evidence} publicImage={publicImage} verdict={r?.verification?.lens} />
            <StreetViewWidget
              views={state.streetViews}
              location={r?.location}
              evidence={r?.evidence}
              verdict={r?.verification?.street_view}
              streetViewOn={streetViewOn}
            />
            <VisionWidget vision={state.vision} evidence={r?.evidence} />
          </div>
        </section>
      )}

      <Gallery items={state.gallery} />

      {r && <EvidenceGroups evidence={r.evidence} />}
      {r && <SourcesChecked items={r.sources_checked} />}
      {r && <NextSteps result={r} />}
      {r && <AllLocations candidates={r.candidates} best={r.location} crossChecked={state.crossChecked} />}

      {state.usage && (
        <p className="usage">
          {state.usage.usd != null && <strong>About ${state.usage.usd.toFixed(2)} of Claude usage. </strong>}
          {state.usage.turns} agent turns, {state.usage.searches} web searches,{' '}
          {Math.round(((state.usage.input || 0) + (state.usage.cacheWrite || 0) + (state.usage.cacheRead || 0)) / 1000)}k tokens read (
          {Math.round((state.usage.cacheRead || 0) / 1000)}k from cache), {Math.round(state.usage.output / 1000)}k written.
        </p>
      )}
      <CasePrompt input={state.input} options={state.options} instructions={state.instructions} />
    </main>
  );
}
