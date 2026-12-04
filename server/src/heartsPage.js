// The /hearts page: every Hearts in SF sculpture on display in San Francisco,
// on a map and as a list with photo, artist, year, venue and street location.
// Data from /api/hearts; photos through /api/heartphoto (the site blocks hotlinking).
export function heartsPageHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hearts in SF map</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>
:root{color-scheme:light dark;--bg:light-dark(#fff8f6,#1b1012);--card:light-dark(#ffffff,#26181b);--ink:light-dark(#2a1215,#f6e9ea);--muted:light-dark(#7a5a5e,#c9a9ad);--red:#d7263d;--line:light-dark(#f0d9dc,#3d2529)}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header{padding:20px max(4vw,16px) 12px;display:flex;flex-wrap:wrap;gap:8px 24px;align-items:baseline;justify-content:space-between}
h1{margin:0;font-size:clamp(24px,3vw,34px);line-height:1.1}
h1 span{color:var(--red)}
.sub{color:var(--muted);font-size:14px}
.sub a{color:inherit}
main{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:16px;padding:0 max(4vw,16px) 32px}
#map{height:calc(100vh - 110px);min-height:420px;border-radius:14px;border:1px solid var(--line);position:sticky;top:12px}
.tools{display:flex;gap:8px;margin-bottom:10px}
.tools input{flex:1;font:inherit;font-size:16px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
.count{align-self:center;color:var(--muted);font-size:14px;white-space:nowrap}
.list{display:grid;gap:10px}
.heart{display:grid;grid-template-columns:120px minmax(0,1fr);gap:12px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px;cursor:pointer}
.heart:hover,.heart.on{border-color:var(--red)}
.heart img{width:120px;height:120px;object-fit:contain;background:light-dark(#fbeff1,#1f1315);border-radius:8px}
.heart h2{margin:0 0 2px;font-size:17px;line-height:1.25}
.meta{color:var(--muted);font-size:14px}
.where{margin-top:6px;font-size:15px}
.links{margin-top:6px;display:flex;flex-wrap:wrap;gap:4px 12px;font-size:14px}
.links a{color:var(--red)}
.popup img{width:72px;height:72px;object-fit:contain;float:left;margin:0 8px 4px 0}
.popup b{display:block}
.popup .row{overflow:hidden;margin-bottom:6px}
.note{color:var(--muted);font-size:13px;margin-top:14px}
@media(max-width:820px){main{grid-template-columns:minmax(0,1fr)}#map{position:relative;height:55vh}}
</style>
</head>
<body>
<header>
  <h1><span>♥</span> Hearts in SF, in San Francisco</h1>
  <div class="sub" id="sub">Loading the heart map from <a href="https://sfghf.org/hearts-in-sf-sculptures/">sfghf.org</a>…</div>
</header>
<main>
  <div id="map"></div>
  <section>
    <div class="tools"><input id="q" type="search" placeholder="Search title, artist, venue, street, year" aria-label="Search hearts"><span class="count" id="count"></span></div>
    <div class="list" id="list"></div>
    <p class="note">From the San Francisco General Hospital Foundation's Hearts in SF map. The foundation's site lists no written descriptions for these sculptures; each card shows everything it does give. Locations are where the foundation says each heart is displayed and can change.</p>
  </section>
</main>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
{
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const photo = (u) => (u ? '/api/heartphoto?u=' + encodeURIComponent(u) : '');
  const sv = (h) => 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + h.lat + ',' + h.lng;
  const gm = (h) => 'https://www.google.com/maps/search/?api=1&query=' + h.lat + '%2C' + h.lng;
  const map = L.map('map', { scrollWheelZoom: true }).setView([37.7749, -122.4394], 12);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  const icon = L.divIcon({ className: '', html: '<div style="color:#d7263d;font-size:26px;line-height:26px;text-shadow:0 1px 2px rgba(0,0,0,.45)">♥</div>', iconSize: [26, 26], iconAnchor: [13, 22], popupAnchor: [0, -18] });
  let hearts = [];
  const spots = new Map(); // one marker per place; several hearts can share a lobby
  const card = (h) => '<article class="heart" data-id="' + esc(h.id) + '">' +
    '<img loading="lazy" src="' + esc(photo(h.small || h.photo)) + '" alt="' + esc(h.title) + '">' +
    '<div><h2>' + esc(h.title) + '</h2>' +
    '<div class="meta">' + esc(h.artist || 'Artist not listed') + (h.year ? ' · ' + esc(h.year) : '') + '</div>' +
    '<div class="where"><b>' + esc(h.venue || '') + '</b>' + (h.venue ? '<br>' : '') + esc(h.address || '') + '</div>' +
    (h.description ? '<div class="meta">' + esc(h.description) + '</div>' : '') +
    '<div class="links"><a href="' + gm(h) + '" target="_blank" rel="noopener">Google Maps</a><a href="' + sv(h) + '" target="_blank" rel="noopener">Street View</a>' +
    (h.photo ? '<a href="' + esc(h.photo) + '" target="_blank" rel="noopener">Full photo</a>' : '') + '</div></div></article>';
  const render = () => {
    const q = document.getElementById('q').value.trim().toLowerCase();
    const shown = hearts.filter((h) => !q || [h.title, h.artist, h.venue, h.address, h.year].join(' ').toLowerCase().includes(q));
    document.getElementById('list').innerHTML = shown.map(card).join('') || '<p class="meta">No hearts match.</p>';
    document.getElementById('count').textContent = shown.length + ' of ' + hearts.length;
    for (const [, s] of spots) s.marker.setOpacity(s.hearts.some((h) => shown.includes(h)) ? 1 : 0.25);
  };
  document.getElementById('q').addEventListener('input', render);
  document.getElementById('list').addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const el = e.target.closest('.heart');
    if (!el) return;
    const h = hearts.find((x) => x.id === el.dataset.id);
    const s = h && spots.get(h.lat.toFixed(5) + ',' + h.lng.toFixed(5));
    if (!s) return;
    document.querySelectorAll('.heart.on').forEach((x) => x.classList.remove('on'));
    el.classList.add('on');
    map.flyTo([h.lat, h.lng], Math.max(map.getZoom(), 16));
    s.marker.openPopup();
  });
  fetch('/api/hearts').then((r) => (r.ok ? r.json() : r.json().then((j) => Promise.reject(new Error(j.error || r.status))))).then((data) => {
    hearts = data.hearts;
    document.getElementById('sub').innerHTML = esc(hearts.length) + ' heart sculptures on display in San Francisco' + (data.outside ? ' (' + esc(data.outside) + ' more outside the city left out)' : '') + ' · from <a href="https://sfghf.org/hearts-in-sf-sculptures/">sfghf.org</a>';
    for (const h of hearts) {
      const k = h.lat.toFixed(5) + ',' + h.lng.toFixed(5);
      if (!spots.has(k)) spots.set(k, { hearts: [], marker: L.marker([h.lat, h.lng], { icon }).addTo(map) });
      spots.get(k).hearts.push(h);
    }
    for (const [, s] of spots) {
      s.marker.bindPopup('<div class="popup">' + (s.hearts[0].venue ? '<div><b>' + esc(s.hearts[0].venue) + '</b>' + esc(s.hearts[0].address) + '</div><hr>' : '') +
        s.hearts.map((h) => '<div class="row"><img src="' + esc(photo(h.small || h.photo)) + '" alt=""><b>' + esc(h.title) + '</b>' + esc(h.artist) + (h.year ? ', ' + esc(h.year) : '') + '</div>').join('') + '</div>', { maxWidth: 280 });
    }
    if (hearts.length) map.fitBounds(L.latLngBounds(hearts.map((h) => [h.lat, h.lng])).pad(0.08));
    render();
  }).catch((err) => {
    document.getElementById('sub').textContent = 'Could not load the heart map: ' + err.message;
  });
}
</script>
</body>
</html>`;
}
