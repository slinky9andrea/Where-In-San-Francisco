import { useState } from 'react';

const STATUS = {
  confirmed: { label: 'Confirmed', tone: 'match' },
  likely: { label: 'Likely', tone: 'partial' },
  possible: { label: 'Possible', tone: 'neutral' },
  unchecked: { label: 'Not checked yet', tone: 'neutral' },
  listed: { label: 'Not ranked', tone: 'neutral' },
  viewed: { label: 'Viewed, no match reported', tone: 'neutral' },
  ruled_out: { label: 'Ruled out', tone: 'mismatch' },
};

function thumb(c) {
  const h = Number.isFinite(c.heading) ? `&heading=${Math.round(c.heading)}` : '';
  const p = c.pano?.id ? `&pano=${encodeURIComponent(c.pano.id)}` : '';
  return `/api/streetview?lat=${c.lat}&lng=${c.lng}${h}${p}&fov=80`;
}

function Candidate({ c, streetViewOn }) {
  const s = STATUS[c.status] || STATUS.possible;
  const hasPoint = Number.isFinite(c.lat) && Number.isFinite(c.lng);
  return (
    <li className={`cand cand--${c.status}`}>
      {hasPoint && streetViewOn ? (
        <a className="cand__thumb" href={c.links?.streetView} target="_blank" rel="noreferrer" aria-label={`Street View at ${c.address}`}>
          <img src={thumb(c)} alt="" loading="lazy" />
        </a>
      ) : (
        <span className="cand__thumb cand__thumb--empty" aria-hidden="true" />
      )}
      <div className="cand__body">
        <div className="cand__head">
          <h3>{c.address}</h3>
          <span className={`check-chip check-chip--${s.tone === 'match' ? 'match' : s.tone === 'partial' ? 'partial' : s.tone === 'mismatch' ? 'mismatch' : 'none'}`}>{s.label}</span>
        </div>
        {c.neighborhood && <p className="cand__nhood">{c.neighborhood}</p>}
        <p className="cand__fits">{c.fits}</p>
        {c.street_view_note && <p className="cand__note">{c.street_view_note}</p>}
        {c.sv_far && <p className="cand__note">Closest Street View is {c.sv_far} m away; Google has no photo right in front of this address. The view is turned toward it.</p>}
        <p className="cand__links">
          {c.links?.streetView ? (
            <a href={c.links.streetView} target="_blank" rel="noreferrer" title={`Opens facing ${c.address}. Google's label shows the address nearest the camera, which can be across the street.`}>Open Street View</a>
          ) : (
            <span className="muted">No coordinates for Street View</span>
          )}
          <a href={c.links?.maps} target="_blank" rel="noreferrer">Google Maps</a>
          {c.geocoded && <span className="muted">Position from geocoding</span>}
        </p>
      </div>
    </li>
  );
}

const norm = (a = '') => a.toLowerCase().replace(/[^a-z0-9]/g, '');

// Is this candidate the same place as the best answer shown above?
function isBest(c, best) {
  if (!best) return false;
  const addr = norm(best.address || best.name);
  if (addr && norm(c.address) && (norm(c.address) === addr || addr.startsWith(norm(c.address)) || norm(c.address).startsWith(addr))) return true;
  if ([c.lat, c.lng, best.lat, best.lng].every(Number.isFinite)) {
    const dLat = (c.lat - best.lat) * 111000;
    const dLng = (c.lng - best.lng) * 111000 * Math.cos((best.lat * Math.PI) / 180);
    return Math.hypot(dLat, dLng) < 20;
  }
  return false;
}

export function Candidates({ candidates: all, best, streetViewOn }) {
  const [showRuledOut, setShowRuledOut] = useState(false);
  const hasBest = Boolean(best && (best.address || best.name || Number.isFinite(best.lat)));
  const candidates = hasBest ? (all || []).filter((c) => !isBest(c, best)) : all;
  if (!candidates?.length) return null;
  const hidden = candidates.filter((c) => c.status === 'ruled_out' || c.status === 'viewed' || c.status === 'listed');
  const ruledOut = hidden.filter((c) => c.status === 'ruled_out');
  const viewed = hidden.filter((c) => c.status === 'viewed');
  const listed = hidden.filter((c) => c.status === 'listed');
  const allOpen = candidates.filter((c) => !hidden.includes(c));
  const TOP = 8;
  const open = allOpen.slice(0, TOP);
  const more = allOpen.length - open.length;
  const visible = showRuledOut ? [...open, ...ruledOut, ...viewed] : open;
  const hiddenLabel = [
    ruledOut.length && `${ruledOut.length} ruled out`,
    viewed.length && `${viewed.length} other spot${viewed.length === 1 ? '' : 's'} viewed in Street View`,
  ].filter(Boolean).join(' and ');
  const toBottom = () => document.getElementById('g-all-locs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <section className="group" aria-labelledby="g-candidates">
      <div className="group__head">
        <h2 id="g-candidates">{hasBest ? 'Other candidates' : 'Candidate locations'}</h2>
        <p className="muted">
          {allOpen.length} to check{hiddenLabel && `, plus ${hiddenLabel}`}. Each one opens in Street View, turned toward the address. Google's address label in the corner names the house nearest the camera, which is often the one across the street.
          {(more > 0 || listed.length > 0) && (
            <>
              {' '}
              <button type="button" className="link-btn" onClick={toBottom}>
                {more > 0 ? `Showing the top ${TOP}; see all ${allOpen.length + listed.length} at the bottom` : `See all ${allOpen.length + listed.length} at the bottom`}
              </button>
            </>
          )}
        </p>
      </div>
      {visible.length > 0 ? (
        <ol className="cands">
          {visible.map((c, i) => (
            <Candidate key={`${c.address}-${i}`} c={c} streetViewOn={streetViewOn} />
          ))}
        </ol>
      ) : (
        <p className="muted">No open candidates. Use the link below to see every spot that was checked.</p>
      )}
      {ruledOut.length + viewed.length > 0 && (
        <button type="button" className="link-btn cands__toggle" onClick={() => setShowRuledOut((v) => !v)} aria-expanded={showRuledOut}>
          {showRuledOut ? 'Hide the spots that were ruled out or viewed' : `Show ${hiddenLabel}`}
        </button>
      )}
    </section>
  );
}

function Row({ c, best, rank }) {
  const s = STATUS[c.status] || STATUS.possible;
  const chip = s.tone === 'match' ? 'match' : s.tone === 'partial' ? 'partial' : s.tone === 'mismatch' ? 'mismatch' : 'none';
  return (
    <li className="loc-row">
      <div className="loc-row__main">
        {rank != null && <span className="loc-row__rank">{rank}.</span>}
        <strong>{c.address}</strong>
        {best && <span className="loc-row__best">Best answer</span>}
        <span className={`check-chip check-chip--${chip}`}>{s.label}</span>
        {c.neighborhood && <span className="muted">{c.neighborhood}</span>}
      </div>
      {c.sv_far && (
        <p className="loc-row__why muted">Closest Street View is {c.sv_far} m away; Google has no photo right in front of this address. The view is turned toward it.</p>
      )}
      {(c.fits || c.street_view_note) && <p className="loc-row__why">{[c.fits, c.street_view_note].filter(Boolean).map((t) => t.trim().replace(/([^.!?])$/, '$1.')).join(' ')}</p>}
      <p className="loc-row__links">
        {c.links?.streetView ? <a href={c.links.streetView} target="_blank" rel="noreferrer" title={`Opens facing ${c.address}. Google's label shows the address nearest the camera, which can be across the street.`}>Street View</a> : <span className="muted">No Street View point</span>}
        {c.links?.maps && <a href={c.links.maps} target="_blank" rel="noreferrer">Google Maps</a>}
      </p>
    </li>
  );
}

// Long unranked lists show the first 60, with a button for the rest.
function LongList({ rows, prefix }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 60);
  return (
    <>
      <ol className="loc-rows loc-rows--less">
        {shown.map((c, i) => <Row key={`${prefix}-${c.address}-${i}`} c={c} />)}
      </ol>
      {rows.length > shown.length && (
        <button type="button" className="link-btn cands__toggle" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
    </>
  );
}

// The complete list, at the bottom of the case: every place the assistant
// considered, the candidates first and the less likely ones below.
export function AllLocations({ candidates: all, best, crossChecked = false }) {
  const list = all || [];
  if (!list.length) return null;
  const unranked = list.filter((c) => c.status === 'listed');
  const stores = unranked.filter((c) => c.source === 'business');
  const treeHits = unranked.filter((c) => c.source === 'trees');
  const perBlock = unranked.filter((c) => c.source === 'street');
  const typed = unranked.filter((c) => c.source === 'buildings');
  const scanned = unranked.filter((c) => c.source === 'scan');
  const both = unranked.filter((c) => c.source === 'both');
  const nearby = unranked.filter((c) => c.source === 'nearby');
  const solvedBefore = unranked.filter((c) => c.source === 'solved');
  const archived = unranked.filter((c) => c.source === 'murals');
  const numbered = unranked.filter((c) => !['business', 'trees', 'street', 'buildings', 'scan', 'both', 'nearby', 'solved', 'murals'].includes(c.source));
  const less = list.filter((c) => c.status === 'ruled_out' || c.status === 'viewed');
  const open = list.filter((c) => !less.includes(c) && !unranked.includes(c));
  return (
    <section className="group all-locs" aria-labelledby="g-all-locs">
      <div className="group__head">
        <h2 id="g-all-locs">All locations considered</h2>
        <p className="muted">{list.length} in total. Each one opens in Street View or Google Maps. Street View opens turned toward the address; Google's label in the corner names the house nearest the camera, which is often across the street.</p>
      </div>
      {open.length > 0 && (
        <>
          <h3 className="all-locs__h">Candidate locations ({open.length}), most likely first</h3>
          <ol className="loc-rows">
            {open.map((c, i) => <Row key={`o-${c.address}-${i}`} c={c} best={isBest(c, best)} rank={i + 1} />)}
          </ol>
        </>
      )}
      {both.length > 0 && (
        <>
          <h3 className="all-locs__h">Homes that match both the street trees and the building description ({both.length})</h3>
          <p className="muted all-locs__note">On the city's street tree list with the right kind of tree in front, and in the Assessor's records with the right building type and era. Not checked in Street View unless listed as a candidate above.</p>
          <LongList rows={both} prefix="x" />
        </>
      )}
      {numbered.length > 0 && (
        <>
          <h3 className="all-locs__h">Other addresses with this number ({numbered.length})</h3>
          <p className="muted all-locs__note">From the city's address registry. Not ranked or checked, so less likely than the candidates above.</p>
          <LongList rows={numbered} prefix="u" />
        </>
      )}
      {scanned.length > 0 && (
        <>
          <h3 className="all-locs__h">Places the street scan flagged ({scanned.length})</h3>
          <p className="muted all-locs__note">Picked out from Street View pictures taken every ~30 m along the street. The contact sheets are in the pictures section above.</p>
          <LongList rows={scanned} prefix="sc" />
        </>
      )}
      {typed.length > 0 && (
        <>
          <h3 className="all-locs__h">Buildings that fit the description ({typed.length})</h3>
          {crossChecked && (
            <p className="all-locs__xref">
              {both.length > 0
                ? `Cross-referenced with the street tree list: ${both.length} ${both.length === 1 ? 'home is' : 'homes are'} on both lists (shown above under "Homes that match both"). The ${typed.length} below are on the building list only.`
                : `Cross-referenced with the street tree list: no overlap (${treeHits.length} tree address${treeHits.length === 1 ? '' : 'es'}, ${typed.length} building${typed.length === 1 ? '' : 's'}). These match the building type and era only.`}
            </p>
          )}
          <p className="muted all-locs__note">From the Assessor's property records: building type, stories, units and year built. Not ranked or checked by the assistant. The records have no paint colour.</p>
          <LongList rows={typed} prefix="g" />
        </>
      )}
      {perBlock.length > 0 && (
        <>
          <h3 className="all-locs__h">One address per block along the street ({perBlock.length})</h3>
          <p className="muted all-locs__note">From the city's address registry: a mid-block address on every block, so each Street View link shows most of that block. Not ranked or checked by the assistant.</p>
          <LongList rows={perBlock} prefix="s" />
        </>
      )}
      {archived.length > 0 && (
        <>
          <h3 className="all-locs__h">Murals in the archives ({archived.length})</h3>
          <p className="muted all-locs__note">From FindMASA and Street Art Cities: murals the assistant compared with your photo, with their addresses. Not checked in Street View unless listed as a candidate above.</p>
          <LongList rows={archived} prefix="ma" />
        </>
      )}
      {solvedBefore.length > 0 && (
        <>
          <h3 className="all-locs__h">Places you solved before ({solvedBefore.length})</h3>
          <p className="muted all-locs__note">Answers you confirmed or entered on earlier cases, which the assistant compared with this photo.</p>
          <LongList rows={solvedBefore} prefix="sv" />
        </>
      )}
      {nearby.length > 0 && (
        <>
          <h3 className="all-locs__h">Neighbors of a lead ({nearby.length})</h3>
          <p className="muted all-locs__note">The block or nearby addresses the assistant pulled while checking one lead. Not matched on your clues (trees, era, color), just next door to that lead.</p>
          <LongList rows={nearby} prefix="n" />
        </>
      )}
      {treeHits.length > 0 && (
        <>
          <h3 className="all-locs__h">Addresses with matching street trees ({treeHits.length})</h3>
          <p className="muted all-locs__note">From the city's street tree list, with the trees in front of each address. Not ranked or checked by the assistant. Front-yard trees are usually not in the list.</p>
          <LongList rows={treeHits} prefix="t" />
        </>
      )}
      {stores.length > 0 && (
        <>
          <h3 className="all-locs__h">Other businesses found ({stores.length})</h3>
          <p className="muted all-locs__note">Every match from the city's registered business locations, grouped by neighborhood. Not ranked or checked by the assistant. Some may have closed or changed names since they registered.</p>
          <LongList rows={stores} prefix="b" />
        </>
      )}
      {less.length > 0 && (
        <>
          <h3 className="all-locs__h">Less likely locations ({less.length})</h3>
          <p className="muted all-locs__note">Ruled out, or looked at in Street View without a match.</p>
          <ol className="loc-rows loc-rows--less">
            {less.map((c, i) => <Row key={`l-${c.address}-${i}`} c={c} />)}
          </ol>
        </>
      )}
    </section>
  );
}
