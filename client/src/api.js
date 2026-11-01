export async function getHealth() {
  const r = await fetch('/api/health');
  if (!r.ok) throw new Error('Server not reachable');
  return r.json();
}

export async function listCases() {
  const r = await fetch('/api/cases');
  return r.ok ? (await r.json()).cases : [];
}

export async function startCase({ redditUrl, file, context, includeComments, options }) {
  const fd = new FormData();
  if (redditUrl) fd.append('redditUrl', redditUrl);
  if (file) fd.append('photo', file);
  if (context) fd.append('context', context);
  fd.append('includeComments', includeComments ? 'true' : 'false');
  if (options) fd.append('options', JSON.stringify(options));
  const r = await fetch('/api/cases', { method: 'POST', body: fd });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Server error ${r.status}`);
  return body.id;
}

// The server replays every event so far, then streams new ones until the case
// finishes. If the connection drops mid-case, reconnect and replay from scratch.
export function streamCase(id, onEvent, onReset) {
  let es;
  let finished = false;
  let stopped = false;
  let timer;
  const open = () => {
    es = new EventSource(`/api/cases/${id}/events`);
    es.onmessage = (m) => {
      const evt = JSON.parse(m.data);
      onEvent(evt);
      if (evt.type === 'done') {
        finished = true;
        es.close();
      }
    };
    es.onerror = () => {
      es.close();
      if (!finished && !stopped) {
        timer = setTimeout(() => {
          onReset();
          open();
        }, 2000);
      }
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    es?.close();
  };
}

export async function stopCase(id) {
  const r = await fetch(`/api/cases/${id}/stop`, { method: 'POST' });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Server error ${r.status}`);
}
