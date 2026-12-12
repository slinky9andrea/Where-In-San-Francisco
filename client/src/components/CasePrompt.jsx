import { useState } from 'react';
import { SEARCHES } from './Splash.jsx';

// What the user asked for when they started this case: the link or photo,
// their instructions and which searches were on. Shown at the bottom of the case.
export function CasePrompt({ input, options, instructions }) {
  const [copied, setCopied] = useState(false);
  const opts = input?.options || options;
  const text = input?.context ?? instructions;
  if (!input && !opts && !text) return null;
  const on = opts ? SEARCHES.filter((s) => opts[s.key]).map((s) => s.label) : [];
  const off = opts ? SEARCHES.filter((s) => !opts[s.key]).map((s) => s.label) : [];
  const plain = [
    input?.redditUrl && `Link: ${input.redditUrl}`,
    input?.fileName && `Photo: ${input.fileName}`,
    `Instructions: ${text || '(none)'}`,
    opts && `Searches: ${on.join(', ') || 'none'}`,
    input && `Reddit comments: ${input.includeComments ? 'included' : 'not included'}`,
  ].filter(Boolean).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plain);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  };
  return (
    <section className="group case-prompt" aria-labelledby="g-case-prompt">
      <div className="group__head">
        <h2 id="g-case-prompt">Prompt used for this case</h2>
        <button type="button" className="btn-secondary btn-small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <dl className="case-prompt__list">
        {input?.redditUrl && (
          <>
            <dt>Link</dt>
            <dd><a href={input.redditUrl} target="_blank" rel="noreferrer">{input.redditUrl}</a></dd>
          </>
        )}
        {input?.fileName && (
          <>
            <dt>Photo</dt>
            <dd>{input.fileName}</dd>
          </>
        )}
        <dt>Instructions</dt>
        <dd className="case-prompt__text">{text || <span className="muted">None</span>}</dd>
        {opts && (
          <>
            <dt>Searches</dt>
            <dd>
              {on.join(', ') || 'None'}
              {off.length > 0 && <span className="muted"> (off: {off.join(', ')})</span>}
            </dd>
          </>
        )}
        {input && (
          <>
            <dt>Reddit comments</dt>
            <dd>{input.includeComments ? 'Included' : 'Not included'}</dd>
          </>
        )}
      </dl>
    </section>
  );
}
