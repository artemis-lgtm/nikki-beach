// Nikki Beach Leads: single-page app, no build step.
// Served two ways: from the Mini itself (same origin), or as a static page on GitHub Pages that talks to the
// Mini's API cross-origin (Austin 10/5). window.NB_API is set only in the Pages copy; then auth rides a bearer
// token in localStorage instead of the cookie, and /api + /media links get the API host and ?t= token.
const NB_API = window.NB_API || '';
const nbToken = () => { try { return localStorage.getItem('nb_token') || ''; } catch { return ''; } };
const apiUrl = (p) => {
  if (!NB_API || typeof p !== 'string' || !/^\/(api|media)\//.test(p)) return p;
  return `${NB_API}${p}${p.includes('?') ? '&' : '?'}t=${encodeURIComponent(nbToken())}`;
};
if (NB_API) {
  const rawFetch = window.fetch.bind(window);
  window.fetch = (path, opts = {}) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return rawFetch(path, opts);
    return rawFetch(NB_API + path, { ...opts, headers: { ...(opts.headers || {}), authorization: `Bearer ${nbToken()}` } });
  };
}
const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : (k === 'href' || k === 'src') ? apiUrl(v) : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};

const state = { user: null, config: null, leads: [], orgs: [], contacts: [], footprint: [], route: '/', filters: { temps: new Set(), grades: new Set(), q: '', stage: '', region: '', format: '', status: 'active', tier: '' }, sort: { key: 'priority', dir: -1 } };

// ---------- API
async function api(path, opts = {}) {
  const isObj = opts.body && typeof opts.body === 'object' && !(opts.body instanceof Blob);
  const res = await fetch(path, { ...opts, headers: isObj ? { 'content-type': 'application/json' } : {}, body: isObj ? JSON.stringify(opts.body) : opts.body });
  if (res.status === 401) { state.user = null; renderLogin(); throw new Error('Not signed in'); }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) { const e = new Error(data?.error || `HTTP ${res.status}`); e.status = res.status; e.data = data; throw e; }
  return data;
}
const toast = (msg, err = false) => { const t = h('div', { class: `toast${err ? ' err' : ''}` }, msg); document.body.append(t); setTimeout(() => t.remove(), err ? 5000 : 2600); };

// ---------- Helpers
const fmt = {
  money: (n) => n == null || n === '' ? '' : (Math.abs(n) >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}k`),
  date: (s) => s ? new Date(s.length === 10 ? s + 'T12:00:00' : s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '',
  dt: (s) => s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '',
  ago: (s) => { if (!s) return ''; const d = Math.floor((Date.now() - Date.parse(s)) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d}d ago`; },
  label: (s) => String(s || '').replace(/_/g, ' '),
  title: (s) => fmt.label(s).replace(/\b\w/g, c => c.toUpperCase()),
};
const stageObj = (k) => state.config?.stages.find(s => s.key === k);
const stageLabel = (k) => stageObj(k)?.label || fmt.title(k);
const formatLabel = (k) => state.config?.formats.find(f => f.key === k)?.label || fmt.title(k);
const regionLabel = (k) => state.config?.markets[k]?.label || (k ? fmt.title(k) : 'Unassigned');
const tempColor = { hot: 'var(--hot)', warm: 'var(--warm)', cold: 'var(--cold)', dead: 'var(--dead)' };
const gradeColor = { A: 'var(--ok)', B: 'var(--warm)', C: 'var(--dead)' };
const ring = (lead, lg = false) => h('div', { class: `ring${lg ? ' lg' : ''}`, style: { '--p': lead.composite, '--c': gradeColor[lead.grade?.[0]] || 'var(--cold)' }, title: `Composite ${lead.composite}/100 · fit letter ${lead.grade?.[0]} · ${lead.temperature}` }, h('span', {}, Math.round(lead.composite ?? 0)));
const temp = (t) => h('span', { class: `temp ${t}` }, t);
const gradeChip = (l) => h('span', { class: 'grade', style: { '--g': gradeColor[l.grade?.[0]] || 'var(--dead)', '--t': tempColor[l.temperature] }, title: `Fit letter ${l.grade?.[0]} (${l.fit_score}%) · heat digit ${l.grade?.[1]} (${l.heat_score}) · ${l.temperature}${l.temperature_reason ? `: ${l.temperature_reason}` : ''}` }, h('b', {}, l.grade?.[0]), h('i', {}, l.grade?.[1]));
const heatBar = (l) => h('div', { class: 'heat', title: `Heat ${l.heat_score}/100: ${l.temperature}` }, h('i', { style: { width: `${Math.min(100, l.heat_score)}%`, background: tempColor[l.temperature] } }));
// Peter 10/14: hot/warm/cold is editable. Picking one sets temperature_override; "Auto" clears it and the score decides again.
const tempPicker = (l, after) => h('select', { class: `temp temp-pick ${l.temperature}`, 'data-keep': '1', title: l.temperature_override ? 'Set by hand. Pick Auto to let the score decide.' : `Scored: ${l.temperature_reason || l.temperature}. Pick one to set it by hand.`,
  onclick: (ev) => ev.stopPropagation(),
  onchange: async (ev) => { try { await api(`/api/leads/${l.id}`, { method: 'PATCH', body: { temperature_override: ev.target.value, touch: false } }); await refreshLeads(); toast('Saved'); after ? after() : render(); } catch (err) { toast(err.message, true); } } },
  h('option', { value: '', selected: !l.temperature_override }, l.temperature_override ? 'Auto' : `${l.temperature} (auto)`),
  ['hot', 'warm', 'cold', 'dead'].map(t => h('option', { value: t, selected: l.temperature_override === t }, t)));
const navigate = (path) => { location.hash = path; };
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Eastern calendar date, not UTC: after ~8pm ET the UTC date is already tomorrow.
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

// ---------- Boot
async function boot() {
  try {
    const me = await fetch('/api/me').then(r => r.ok ? r.json() : null);
    if (!me) return renderLogin();
    state.user = me.user;
    await loadAll();
    start();
  } catch (e) { console.error(e); renderLogin(); }
}
function start() { window.addEventListener('hashchange', render); document.addEventListener('keydown', onKey); render(); }
async function loadAll() {
  [state.config, state.leads, state.orgs, state.contacts, state.footprint] = await Promise.all([api('/api/config'), api('/api/leads'), api('/api/orgs'), api('/api/contacts'), api('/api/footprint')]);
  state.destinations = await api('/api/destinations').catch(() => []);   // 10/27 Peter: market profile per pin
  state.views = await api('/api/views').catch(() => []);
  state.areas = await api('/api/areas').catch(() => []);
  state.viewOrder = await api('/api/view-order').catch(() => []);   // 11/1 Peter: Discovery Areas list on the Overview                  // 10/28 Peter: saved views down the left of the Overview
}
async function refreshLeads() { state.leads = await api('/api/leads'); }

function renderLogin() {
  const app = $('#app');
  app.className = 'login';
  app.replaceChildren(h('form', { class: 'login-card', onsubmit: async (e) => {
    e.preventDefault();
    const name = $('#ln').value.trim(), password = $('#lp').value;
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, password }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      if (d.token) try { localStorage.setItem('nb_token', d.token); } catch {}
      state.user = d.user; await loadAll(); start();
    } catch (err) { $('#lerr').textContent = err.message; }
  } },
    h('div', { class: 'eyebrow' }, 'Higney International'),
    h('img', { src: 'logo.png', alt: 'Nikki Beach', style: { height: '120px', display: 'block', margin: '0 0 16px' } }),
    h('p', {}, 'The Nikki Beach deal-sourcing pipeline. Sign in with the team password.'),
    h('div', { class: 'field' }, h('label', { for: 'ln' }, 'Your name'), h('input', { id: 'ln', required: true, autocomplete: 'name', placeholder: 'Peter' })),
    h('div', { class: 'field' }, h('label', { for: 'lp' }, 'Team password'), h('input', { id: 'lp', type: 'password', required: true })),
    h('div', { id: 'lerr', class: 'error' }),
    h('button', { class: 'btn primary', type: 'submit', style: { width: '100%', justifyContent: 'center', marginTop: '8px' } }, 'Enter'),
  ));
}

// ---------- Read-only by default (Austin 9/30: Nikki Beach gets access). Everything on the property pages and in
// the detail pop-ups is locked; "+ New lead" still works, and "Edit lead" in the rail unlocks everything until Done.
const KEEP = '.tabs button, [data-keep], .leaflet-container *';
function fitText(el) {
  if (!el._fit) { el._fit = true; el.style.overflow = 'hidden'; el.style.resize = 'none'; el.addEventListener('input', () => fitText(el)); }
  requestAnimationFrame(() => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; });
}
function applyLock() {
  const roots = [$('.main'), ...document.querySelectorAll('.overlay:not([data-unlocked])')].filter(Boolean);
  for (const root of roots) {
    root.classList.toggle('locked', !state.editing);
    for (const el of root.querySelectorAll('input, select, textarea, button')) {
      if (el.tagName === 'TEXTAREA') fitText(el);   // 9/30 Austin: descriptions show in full, no inner scrollbar
      if (el.matches(KEEP)) continue;
      if (!state.editing) { if (!el.disabled) { el.disabled = true; el.dataset.lockDisabled = '1'; } }
      else if (el.dataset.lockDisabled) { el.disabled = false; delete el.dataset.lockDisabled; }
    }
  }
}
new MutationObserver(() => applyLock()).observe(document.body, { childList: true, subtree: true });

// ---------- Shell + router
const NAV = [
  ['/', 'Overview'], ['/map', 'Map'], ['/tasks', 'Tasks - To Do'],
  ['sep'], ['/people', 'People'], ['/brand', 'Brand library'], ['/review', 'Weekly review'], ['/playbook', 'Playbook'], ['/markets', 'Markets'], ['/report', 'Monthly report'],
];
function render() {
  dropMaps();
  state.route = location.hash.replace(/^#/, '') || '/';
  const app = $('#app');
  app.className = 'app';
  const active = state.leads.filter(l => l.status === 'active');
  const counts = { '/': active.length, '/tasks': state.leads.reduce((n, l) => n + ((l.checklist || {}).tasks || []).filter(t => !t.done).length, 0) };
  const rail = h('aside', { class: 'rail' },
    // 9/30 Austin: the logo alone, no "Nikki Beach Leads" text (logo from Peter, cleaned by scripts/install-logo.py)
    h('div', { class: 'brand' }, h('img', { class: 'brand-logo', src: 'logo.png', alt: 'Nikki Beach' })),
    h('nav', { class: 'nav' }, NAV.map(([p, label]) => p === 'sep' ? h('div', { class: 'sep' }) : h('a', { href: `#${p}`, class: (p === '/' ? state.route === '/' : state.route.startsWith(p)) ? 'active' : '' }, label, counts[p] ? h('span', { class: 'n' }, counts[p]) : null))),
    h('div', { class: 'rail-foot' },
      h('div', { style: { display: 'flex', gap: '8px' } },
        h('button', { class: 'btn primary', style: { justifyContent: 'center', flex: 1 }, onclick: () => newLeadModal() }, '+ New lead'),
        h('button', { class: `btn${state.editing ? ' hot' : ''}`, style: { justifyContent: 'center', flex: 1 }, title: 'Unlock every field on the property pages', onclick: () => { state.editing = !state.editing; render(); toast(state.editing ? 'Editing on. Click Done when finished.' : 'Locked'); } }, state.editing ? 'Done' : 'Edit lead')),
      h('button', { class: 'btn ghost sm', onclick: () => openCmdk() }, 'Search  ⌘K'),
      h('div', {}, `Signed in as ${state.user}`, ' · ', h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await fetch('/api/logout'); try { localStorage.removeItem('nb_token'); } catch {} location.reload(); } }, 'sign out')),
    ),
  );
  const main = h('main', { class: 'main' });
  app.replaceChildren(h('div', { class: 'shell' }, rail, main));
  const r = state.route;
  let m;
  // 9/30 Austin: old Overview, Triage and Board pages removed; the ranked Pipeline list is now Overview
  if (r === '/' || /^\/(pipeline|triage|board)/.test(r)) viewPipeline(main);
  else if (r.startsWith('/map')) viewMap(main);
  else if (r.startsWith('/markets')) viewMarkets(main);
  else if (r.startsWith('/tasks')) viewTasks(main);
  else if (r.startsWith('/people')) viewPeople(main);
  else if (r.startsWith('/brand')) viewBrand(main);
  else if (r.startsWith('/footprint')) navigate('/map');   // 9/30: Footprint now lives under the map
  else if (r.startsWith('/review')) viewReview(main);
  else if (r.startsWith('/playbook')) viewPlaybook(main);
  else if (r.startsWith('/report')) viewReport(main);
  else if ((m = /^\/lead\/(\d+)(?:\/(\w+))?/.exec(r))) viewLead(main, Number(m[1]), m[2] || 'overview');
  else main.append(h('div', { class: 'empty' }, 'Nothing here.'));
}
function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdk(); return; }
  if (e.key === 'Escape') { $('.cmdk')?.remove(); $('.overlay')?.remove(); return; }
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (typing || $('.overlay') || $('.cmdk')) return;
  if (e.key === 'n' && !e.metaKey) { e.preventDefault(); newLeadModal(); }
  if (e.key === '/') { e.preventDefault(); openCmdk(); }
  if (e.key === 'g') { state._g = Date.now(); return; }
  if (state._g && Date.now() - state._g < 800) { const map = { o: '/', m: '/map', r: '/review' }; if (map[e.key]) navigate(map[e.key]); state._g = 0; }
}
function topbar(title, sub, ...actions) {
  return h('div', { class: 'topbar' }, h('div', {}, h('h1', {}, title), sub ? h('div', { class: 'sub' }, sub) : null), h('div', { class: 'btn-row' }, ...actions));
}
const leadRow = (l, extra) => h('tr', { onclick: () => navigate(`/lead/${l.id}`) },
  h('td', { style: { width: '56px' } }, ring(l)),
  h('td', {}, h('div', { class: 'lead-name' }, l.name), h('div', { class: 'lead-loc' }, [l.country, formatLabel(l.format), stageLabel(l.stage)].filter(Boolean).join(' · '))),
  h('td', {}, gradeChip(l)),
  h('td', { class: 'small', style: { textAlign: 'right' } }, extra ?? ''));

// ---------- Overview: Peter's Monday Properties board, same groups and columns left to right, plus hot/cold (Austin 9/30)
const MONDAY_COLS = ['Address', 'Listing status', 'Property Type', 'Type', 'SQFT', 'Price per sqft', 'Price', 'Images', 'Rent $/SF/yr', 'Building SF (RBA)', 'Interior SF', 'Exterior SF', 'Notes', 'Zoning', 'Broker', 'Listing'];   // Rating dropped 9/30 (Austin)
function mondayCell(l, title) {
  const c = (l.monday?.columns || []).find(x => x.title === title);
  const t = (c?.text || '').trim();
  if (!t) return h('td', { class: 'muted' }, '');
  const num = (v) => Number(String(v).replace(/[^0-9.]/g, ''));
  if (title === 'Price' || title === 'Price per sqft' || title === 'Rent $/SF/yr') return h('td', { class: 'mono', style: { textAlign: 'right' } }, '$' + num(t).toLocaleString('en-US', { maximumFractionDigits: 2 }));
  if (c.type === 'numbers') return h('td', { class: 'mono', style: { textAlign: 'right' } }, num(t).toLocaleString('en-US'));
  if (title === 'Rating') return h('td', { style: { color: 'var(--warm)', whiteSpace: 'nowrap' } }, '★'.repeat(num(t)) + '☆'.repeat(Math.max(0, 5 - num(t))));
  if (title === 'Images') { const n = t.split(', ').length; return h('td', {}, h('span', { class: 'pill' }, `${n} photo${n > 1 ? 's' : ''}`)); }   // 11/1 Peter: no links out to Monday
  if (title === 'Listing') { const url = (t.match(/https?:\/\/\S+/) || [])[0]; const label = t.includes(' - ') ? t.split(' - ')[0] : (url ? url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '') : t); return h('td', {}, url ? h('a', { href: url, target: '_blank', onclick: (e) => e.stopPropagation() }, label) : label); }
  if (title === 'Listing status' || title === 'Property Type' || title === 'Type') return h('td', {}, h('span', { class: 'pill', style: { whiteSpace: 'nowrap' } }, t));
  if (title === 'Notes') return h('td', { class: 'small', title: t, style: { minWidth: '260px', maxWidth: '360px' } }, t.length > 140 ? t.slice(0, 140) + '…' : t);
  return h('td', { class: 'small', style: { whiteSpace: title === 'Address' ? 'normal' : 'nowrap', minWidth: title === 'Address' ? '200px' : '' } }, t);
}
// 9/30 Austin: a small square map above each Overview group showing that area; click it to open the Map page zoomed there.
// 10/14 Austin (lag): every Leaflet map the app makes is torn down on the next redraw, or they pile up in memory
const liveMaps = new Set(), liveObservers = new Set();
function dropMaps() { for (const io of liveObservers) io.disconnect(); liveObservers.clear(); for (const m of liveMaps) try { m.remove(); } catch {} liveMaps.clear(); }
// 11/16 Peter: compact grid keeps a small map button instead of the big map tile between groups
function groupMapButton(leads) {
  const pts = leads.filter(l => l.lat && l.lng).map(l => [l.lat, l.lng]);
  if (!pts.length) return null;
  return h('button', { class: 'btn sm ghost', 'data-keep': '1', title: 'Open these properties on the map', onclick: () => { state.mapFocus = pts; navigate('/map'); } }, 'Show on map');
}
function groupMap(leads, color) {
  const pts = leads.filter(l => l.lat && l.lng).map(l => [l.lat, l.lng]);
  if (!pts.length || typeof L === 'undefined') return null;
  const el = h('div', { class: 'group-map', title: 'Open on the map', 'data-keep': '1', onclick: () => { state.mapFocus = pts; navigate('/map'); } });
  const wrap = h('div', { class: 'group-map-wrap', onclick: () => { state.mapFocus = pts; navigate('/map'); } }, el,
    h('span', { class: 'show-on-map' }, h('span', { style: { display: 'inline-flex' }, html: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" fill="currentColor"/></svg>' }), 'Show on map'));
  const init = () => {
    const m = L.map(el, { trackResize: false, fadeAnimation: false, zoomAnimation: false, zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18 }).addTo(m);
    for (const l of leads) if (l.lat && l.lng) L.circleMarker([l.lat, l.lng], { radius: 5, color: '#fff', weight: 2, fillColor: color.startsWith('#') ? color : '#2f8596', fillOpacity: 1, interactive: false }).addTo(m);
    pts.length > 1 ? m.fitBounds(pts, { padding: [18, 18], maxZoom: 14 }) : m.setView(pts[0], 13);
    liveMaps.add(m);
  };
  // 10/14 Austin (lag): a group's little map is only built when it scrolls into view
  const io = new IntersectionObserver((es) => { if (es.some(e => e.isIntersecting)) { io.disconnect(); liveObservers.delete(io); init(); } }, { rootMargin: '300px' });
  setTimeout(() => io.observe(el), 0); liveObservers.add(io);
  return wrap;
}
// Date a property went on the board (Monday's own timestamp), and the 10-day "New listing" badge (Austin 9/30)
// 12/28 Peter: archived deals show the last real interaction, not the day they were loaded.
const dateAdded = (l) => (isArchivedLead(l) && l.last_interaction_at) || l.monday?.created_at || l.airtable?.created_at || l.created_at;
const isNewListing = (l) => !l.handed_off_at && !l.declined_at && !NB_RED.has(l.airtable?.status) && (Date.now() - Date.parse(dateAdded(l))) < 10 * 86400000;
// 10/14 Austin: Nikki Beach's Airtable BD CRM, mirrored by scripts/airtable-sync.py. Their status decides the group.
const NB_STATUS_ORDER = ['IN INITIAL REVIEW', 'ONGOING', 'IN PROGRESS', 'PENDING', 'WAITING MORE INFO', 'WAITING INTERNAL FEEDBACK', 'ON HOLD', 'ON HOLD (BY OWNER)', 'SIGNED', 'NO STATUS', 'LOST', 'DECLINED', 'DO NOT ENGAGE - FRAUD'];
const NB_RED = new Set(['DECLINED', 'LOST', 'DO NOT ENGAGE - FRAUD']);
const NB_COLLAPSED = new Set(['Declined by Nikki Beach', 'Lost (Nikki Beach)', 'Nikki Beach: Do Not Engage (Fraud)']);
const nbTitle = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
function nbGroup(status) {
  const i = NB_STATUS_ORDER.indexOf(status); const order = (NB_RED.has(status) ? 1500 : 500) + (i < 0 ? 50 : i);   // 10/14 Austin: Lost / Declined / Do Not Engage sit below Handed Off (1000)
  if (status === 'DECLINED') return ['Declined by Nikki Beach', '#e5532e', order];
  if (status === 'LOST') return ['Lost (Nikki Beach)', '#b4503a', order];
  if (status === 'DO NOT ENGAGE - FRAUD') return ['Nikki Beach: Do Not Engage (Fraud)', '#7a1f12', order];
  if (status === 'SIGNED') return ['Nikki Beach: Signed', '#2e9e5b', order];
  return [`Nikki Beach: ${nbTitle(status)}`, status.startsWith('ON HOLD') ? '#7d7a8c' : '#2f8596', order];
}
const nbPill = (s) => h('span', { class: 'pill', style: { whiteSpace: 'nowrap', ...(NB_RED.has(s) ? { background: '#fde9e2', color: '#9a2f14', borderColor: '#e5532e' } : {}) } }, s === 'DECLINED' ? 'Declined by Nikki Beach' : nbTitle(s));
const AIRTABLE_COLS = ['Status', 'Type', 'Country', 'City', 'Initial contact made', 'Source', 'Introducer', 'Short Intro', 'Remarks', 'Next Steps', 'Deadline', 'Company', 'Contacts', 'Assigned To'];
function airtableCell(l, title) {
  const t = ((l.airtable?.columns || []).find(x => x.title === title)?.text || '').trim();
  if (!t) return h('td', { class: 'muted' }, '');
  if (title === 'Status') return h('td', {}, nbPill(t));
  if (title === 'Type') return h('td', {}, h('span', { class: 'pill', style: { whiteSpace: 'nowrap' } }, t));
  if (title === 'Initial contact made' || title === 'Deadline') return h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, fmt.date(t));
  if (['Short Intro', 'Remarks', 'Next Steps'].includes(title)) return h('td', { class: 'small', title: t, style: { minWidth: '240px', maxWidth: '340px' } }, t.length > 140 ? t.slice(0, 140) + '…' : t);
  return h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, t);
}
// 10/14 Austin: everything Nikki Beach's Airtable says about this project, read-only (synced every 15 min)
function airtableCard(lead) {
  const a = lead.airtable; if (!a) return null;
  const rows = a.columns.filter(c => c.text && c.title !== 'Internal notes');
  const notes = a.columns.find(c => c.title === 'Internal notes')?.text;
  return h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'Nikki Beach Airtable'),
    h('div', { style: { marginBottom: '10px' } }, nbPill(a.status)),
    h('dl', { class: 'kv' }, rows.filter(c => c.title !== 'Status').flatMap(c => [h('dt', {}, c.title), h('dd', { class: 'small', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 } }, c.text)])),
    notes ? h('details', { style: { marginTop: '8px' } }, h('summary', { class: 'small' }, 'Internal notes'), h('div', { class: 'small', style: { whiteSpace: 'pre-wrap', maxHeight: '320px', overflow: 'auto' } }, notes)) : null,
    a.attachments ? h('div', { class: 'small muted', style: { marginTop: '8px' } }, `${a.attachments} attachment${a.attachments > 1 ? 's' : ''} in Airtable`) : null);
}
// ---------- Overview views (Peter 10/28: "emulate Airtable a little more")
// A list of views on the left, like Airtable's: built-in Airtable Leads (everything in Nikki Beach's Airtable) and
// Continuity Leads (everything we added ourselves: the Monday board plus leads made here), plus any view saved by name.
// Each view shows as a Grid (the grouped table) or a Gallery (cards with a header image). A click opens a pop-up.
const BUILTIN_VIEWS = [
  { id: 'all', name: 'All leads', source: 'all', builtin: true },
  { id: 'airtable', name: 'Airtable Leads', source: 'airtable', builtin: true },
  { id: 'continuity', name: 'Continuity Leads', source: 'continuity', builtin: true },
  { id: 'declined', name: 'Declined by us', source: 'declined', builtin: true },
  { id: 'archived', name: 'Archived deals', source: 'archived', builtin: true },   // 12/9 Peter: his closed Cloze deals, 2016 to 2021   // 11/1 Peter: our own declines get their own list
  { id: 'areas', name: 'Discovery Areas', source: 'areas', builtin: true },   // 11/1 Peter: the map's areas as a list (renamed from search areas)
];
const allViews = () => { const vs = [...BUILTIN_VIEWS, ...(state.views || [])]; const ord = state.viewOrder || []; const rank = (v) => { const i = ord.indexOf(v.id); return i < 0 ? 1000 + vs.indexOf(v) : i; }; return vs.sort((a, b) => rank(a) - rank(b)); };
// 11/1 Peter: move a list up or down on the left; the order is saved for everyone
async function moveView(id, dir) { const ids = allViews().map(v => v.id); const i = ids.indexOf(id), j = i + dir; if (i < 0 || j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; state.viewOrder = ids; try { state.viewOrder = await api('/api/view-order', { method: 'PUT', body: ids }); } catch (err) { toast(err.message, true); } }
const lsGet = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const isAirtableLead = (l) => !!l.airtable;
const isContinuityLead = (l) => !l.airtable || !!l.monday;
// 12/9 Peter via Franka: old Cloze deals (source 'archive' or tag 'cloze-archive') only show under Archived deals.
const isArchivedLead = (l) => l.source === 'archive' || (l.tags || []).includes('cloze-archive');
// "Bahia Cabana OR Selene" matches either phrase
const matchesQ = (l, q) => { if (!q) return true; const hay = [l.name, l.ref, l.address, l.city, l.country, ...(l.monday?.columns || []).map(c => c.text), ...(l.airtable?.columns || []).map(c => c.text)].join(' ').toLowerCase(); return q.split(/\s+OR\s+/i).map(x => x.trim().toLowerCase()).filter(Boolean).some(x => hay.includes(x)); };
const viewLeads = (v, extraQ) => v.source === 'areas' ? (state.areas || []) : state.leads.filter(l => (v.source === 'archived' ? isArchivedLead(l) : isArchivedLead(l) ? false : v.source === 'airtable' ? isAirtableLead(l) && !l.declined_at : v.source === 'continuity' ? isContinuityLead(l) && !l.declined_at : v.source === 'declined' ? !!l.declined_at : true)
  && (!v.nb_status || l.airtable?.status === v.nb_status) && matchesQ(l, v.q) && matchesQ(l, extraQ));
async function saveViews(list) { state.views = await api('/api/views', { method: 'PUT', body: list }); }
function viewModal(v = null) {
  const name = h('input', { class: 'input', value: v?.name || '', placeholder: 'e.g. Peter’s Leads' });
  const source = h('select', { class: 'input' }, [['all', 'All leads'], ['airtable', 'Airtable Leads'], ['continuity', 'Continuity Leads'], ['declined', 'Declined by us']].map(([k, t]) => h('option', { value: k, selected: (v?.source || 'all') === k }, t)));
  const q = h('input', { class: 'input', value: v?.q || '', placeholder: 'Words to match, e.g. Bahia Cabana OR Selene' });
  const st = h('select', { class: 'input' }, h('option', { value: '' }, 'Any'), NB_STATUS_ORDER.map(k => h('option', { value: k, selected: v?.nb_status === k }, nbTitle(k))));
  const layout = h('select', { class: 'input' }, [['grid', 'Grid'], ['gallery', 'Gallery']].map(([k, t]) => h('option', { value: k, selected: (v?.layout || 'grid') === k }, t)));
  const row = (label, el, hint) => h('label', { class: 'field', style: { display: 'block', marginBottom: '12px' } }, h('div', { class: 'small muted', style: { marginBottom: '4px' } }, label), el, hint ? h('div', { class: 'small muted', style: { marginTop: '4px' } }, hint) : null);
  const body = h('div', {}, row('Name', name), row('Show', source), row('Matching', q, 'Leave blank for everything. Put OR between names to match any of them.'), row('Nikki Beach status', st), row('Layout', layout));
  const ov = modal(v ? 'Edit view' : 'New view', 'Views are shared with everyone signed in.', body, (close) => [
    v ? h('button', { class: 'btn ghost danger', 'data-keep': '1', onclick: async () => { if (!confirm(`Delete the view "${v.name}"? The leads in it are not touched.`)) return; try { await saveViews(state.views.filter(x => x.id !== v.id)); state.viewId = 'all'; lsSet('nb_view', 'all'); close(); render(); toast('View deleted'); } catch (err) { toast(err.message, true); } } }, 'Delete view') : null,
    h('button', { class: 'btn primary', 'data-keep': '1', onclick: async () => {
      if (!name.value.trim()) { toast('Give the view a name', true); return; }
      const nv = { id: v?.id || `v${Date.now()}`, name: name.value.trim(), source: source.value, q: q.value.trim(), nb_status: st.value, layout: layout.value };
      try { await saveViews(v ? state.views.map(x => x.id === v.id ? nv : x) : [...(state.views || []), nv]); state.viewId = nv.id; lsSet('nb_view', nv.id); lsSet(`nb_layout_${nv.id}`, nv.layout); close(); render(); toast(v ? 'View saved' : 'View created'); } catch (err) { toast(err.message, true); }
    } }, v ? 'Save' : 'Create view')]);
  ov.dataset.unlocked = '1'; ov.querySelector('.modal-foot .btn:not(.ghost):not(.primary)')?.remove();   // a view form is never read-only
  return ov;
}
// The header image Airtable puts on each gallery card: the property's first photo, else its first Airtable attachment,
// else a map tile of where it is (so every card gets one automatically), else a plain colour block with its initials.
function tileFor(lat, lng, z = 15) {
  const n = 2 ** z, x = (lng + 180) / 360 * n, r = lat * Math.PI / 180, y = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
  return { url: `https://tile.openstreetmap.org/${z}/${Math.floor(x)}/${Math.floor(y)}.png`, fx: x % 1, fy: y % 1 };
}
function headerImage(l, cls = 'g-head') {
  const photo = l.monday?.images?.[0] || l.airtable?.thumb;
  if (photo) return h('div', { class: cls }, h('img', { src: photo, alt: '', loading: 'lazy', decoding: 'async' }));
  if (l.lat && l.lng) { const t = tileFor(l.lat, l.lng);
    return h('div', { class: `${cls} g-map` }, h('img', { src: t.url, alt: '', loading: 'lazy', style: { objectPosition: `${Math.round(t.fx * 100)}% ${Math.round(t.fy * 100)}%` } }), h('span', { class: 'g-pin', html: '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" fill="#e5532e" stroke="#fff" stroke-width="1.2"/></svg>' })); }
  const initials = (l.name || '?').replace(/^[^,–-]*[,–-]\s*/, '').split(/\s+/).filter(w => /^[A-Za-z]/.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  return h('div', { class: `${cls} g-blank` }, h('span', {}, initials || '·'));
}
const atText = (l, t) => ((l.airtable?.columns || []).find(c => c.title === t)?.text || '').trim();
const mdText = (l, t) => ((l.monday?.columns || []).find(c => c.title === t)?.text || '').trim();
const leadType = (l) => atText(l, 'Type') || mdText(l, 'Type') || mdText(l, 'Property Type') || formatLabel(l.format);
const leadIntro = (l) => atText(l, 'Short Intro') || l.summary || mdText(l, 'Notes');
const leadPlace = (l) => [l.city || atText(l, 'City'), l.country || atText(l, 'Country')].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(', ');
const statusPill = (l) => l.airtable ? nbPill(l.airtable.status) : h('span', { class: 'pill', style: { whiteSpace: 'nowrap' } }, l.declined_at ? 'Declined' : l.handed_off_at ? 'Handed off' : stageLabel(l.stage));
function galleryCard(l) {
  const next = atText(l, 'Next Steps');
  return h('div', { class: 'g-card', tabindex: '0', onclick: () => leadPopup(l), onkeydown: (e) => { if (e.key === 'Enter') leadPopup(l); } },
    headerImage(l),
    h('div', { class: 'g-body' },
      h('div', { class: 'g-title', title: l.name }, l.name, isNewListing(l) ? h('span', { class: 'new-listing' }, 'New listing') : null),
      h('div', { class: 'g-place' }, [leadPlace(l), fmt.date(dateAdded(l))].filter(Boolean).join(' · ')),
      h('div', { class: 'g-pills' }, h('span', { class: 'pill' }, leadType(l)), statusPill(l), h('span', { class: `temp ${l.temperature}`, style: { fontSize: '12px' } }, fmt.title(l.temperature))),
      leadIntro(l) ? h('div', { class: 'g-intro' }, leadIntro(l)) : null,
      next ? h('div', { class: 'g-next' }, h('b', {}, 'Next: '), next) : null));
}
// Peter 10/28: a click opens the property as a pop-up over the list, like Airtable's record view. Open full page for everything else.
// 11/16 Peter: lead titles are editable. Click the title (or the pencil), type, Enter or click away to save, Esc to cancel.
function editableTitle(tag, l, attrs = {}, onSaved) {
  const el = h(tag, { ...attrs, class: `${attrs.class || ''} editable-title`.trim(), title: 'Click to rename' }, l.name, h('span', { class: 'title-pencil', 'aria-hidden': 'true' }, ' \u270E'));
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (el.querySelector('input')) return;
    const inp = h('input', { class: 'input title-input', value: l.name, 'data-keep': '1' });
    let done = false;
    const finish = async (commit) => {
      if (done) return; done = true;
      const v = inp.value.trim();
      if (!commit || !v || v === l.name) { el.replaceChildren(l.name, h('span', { class: 'title-pencil', 'aria-hidden': 'true' }, ' \u270E')); return; }
      try {
        const upd = await api(`/api/leads/${l.id}`, { method: 'PATCH', body: { name: v, touch: false } });
        l.name = upd.name; await refreshLeads(); toast('Title saved');
        el.replaceChildren(l.name, h('span', { class: 'title-pencil', 'aria-hidden': 'true' }, ' \u270E'));
        if (onSaved) onSaved(upd);
      } catch (e) { toast(e.message, true); el.replaceChildren(l.name, h('span', { class: 'title-pencil', 'aria-hidden': 'true' }, ' \u270E')); }
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
    inp.addEventListener('click', (e) => e.stopPropagation());
    el.replaceChildren(inp); inp.focus(); inp.select();
  });
  return el;
}

// 11/16 Peter: every email link opens a Gmail compose window straight away (not the Mac Mail app)
const gmailHref = (email) => `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}`;
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href^="mailto:"]'); if (!a) return;
  e.preventDefault(); e.stopPropagation();
  window.open(gmailHref(decodeURIComponent(a.getAttribute('href').slice(7).split('?')[0])), '_blank', 'noopener');
}, true);
// People on the property, shown in the pop-up with one-click email (Gmail) and call links
function popupPeople(l) {
  const box = h('div', { class: 'pop-people' });
  api(`/api/leads/${l.id}`).then(full => {
    const cs = (full.contacts || []);
    if (!cs.length) return;
    box.replaceChildren(h('div', { class: 'eyebrow', style: { margin: '14px 0 6px' } }, `People (${cs.length})`),
      h('div', { class: 'pop-people-list' }, cs.map(c => h('div', { class: 'pop-person' },
        h('div', {}, h('div', { class: 'lead-name' }, c.name), h('div', { class: 'small muted' }, [c.title, c.org_name].filter(Boolean).join(' · '))),
        h('div', { class: 'pop-person-acts' },
          c.email ? h('a', { class: 'btn sm', href: gmailHref(c.email), target: '_blank', rel: 'noopener', title: c.email, 'data-keep': '1' }, 'Email') : null,
          c.phone ? h('a', { class: 'btn sm ghost', href: `tel:${c.phone}`, title: c.phone, 'data-keep': '1' }, 'Call') : null)))));
  }).catch(() => {});
  return box;
}
// 11/16 Peter: colour/order of a named group, borrowed from the Monday leads already in it
function groupLook(name) {
  const m = state.leads.find(x => x.monday?.group === name);
  return m ? [name, m.monday.group_color, m.monday.group_order] : [name, 'var(--muted)', 99];
}
// 11/16 Peter: anything we declined, handed off, parked, lost or passed on can be brought back with one click
const isInactive = (l) => !!(l.declined_at || l.handed_off_at || (!(l.airtable && !l.monday) && (['dead', 'lost', 'parked'].includes(l.status) || l.monday?.group === 'Passed')));
function reactivateLead(l, after) {
  if (!confirm(`Reactivate ${l.name}? It goes back into play as an active property.`)) return;
  const checklist = { ...(l.checklist || {}) };
  if (l.monday?.group === 'Passed' && !checklist.group) checklist.group = 'Our leads';
  api(`/api/leads/${l.id}`, { method: 'PATCH', body: { declined_at: null, decline_reason: null, handed_off_at: null, handed_off_to: null, status: 'active', park_until: null, checklist, touch: false } })
    .then(refreshLeads).then(() => { toast('Reactivated'); after && after(); }).catch(err => toast(err.message, true));
}
// 11/16 Peter: "Suitable for" under the property name, so we can see why it is on the list
const SUITABLE_FOR = ['Nikki Beach Club', 'Lucia Beach Club', 'Cafe Nikki', 'Maison Mère', 'Nikki Beach Hotel and Club', 'Nikki Beach Hotel and Residences', 'Nikki Beach Hotel, Club and Residences'];
function suitablePicker(l) {
  const cur = l.checklist?.suitable_for || '';
  const sel = h('select', { class: 'input suitable-pick', 'data-keep': '1', onclick: (e) => e.stopPropagation(), onchange: async (e) => {
    const v = e.target.value;
    try {
      const upd = await api(`/api/leads/${l.id}`, { method: 'PATCH', body: { checklist: { ...(l.checklist || {}), suitable_for: v || null }, touch: false } });
      l.checklist = upd.checklist; await refreshLeads(); toast(v ? `Suitable for ${v}` : 'Cleared');
    } catch (err) { toast(err.message, true); }
  } }, h('option', { value: '' }, 'Pick one…'), [...SUITABLE_FOR, ...(cur && !SUITABLE_FOR.includes(cur) ? [cur] : [])].map(o => h('option', { value: o, selected: o === cur }, o)));
  return h('div', { class: 'suitable-row' }, h('span', { class: 'suitable-label' }, 'Suitable for'), sel);
}
function leadPopup(l) {
  $('.overlay')?.remove();
  const kv = (t, v) => v ? [h('dt', {}, t), h('dd', { class: 'small', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 } }, v)] : [];
  const at = (l.airtable?.columns || []).filter(c => c.text && !['Status', 'Internal notes'].includes(c.title));
  const md = (l.monday?.columns || []).filter(c => c.text && c.title !== 'Images');
  const imgs = [...(l.monday?.images || []), ...(l.airtable?.thumb ? [l.airtable.thumb] : [])];
  const close = () => ov.remove();
  const ov = h('div', { class: 'overlay', onclick: (e) => { if (e.target === ov) close(); } }, h('div', { class: 'modal rec-pop' },
    h('button', { class: 'rec-x', 'aria-label': 'Close', 'data-keep': '1', onclick: close }, '×'),
    l.lat && l.lng ? liveAreaMap({ lat: l.lat, lng: l.lng, radius_m: 1609, color: '#2f8596', pin: true }, 'rec-head rec-map') : h('div', { onclick: () => imgs.length && lightbox(imgs.map(apiUrl), 0, l.name), style: { cursor: imgs.length ? 'zoom-in' : '' } }, headerImage(l, 'rec-head')),
    l.lat && l.lng && imgs.length ? h('div', { style: { marginTop: '8px' } }, h('button', { class: 'btn sm', 'data-keep': '1', onclick: () => lightbox(imgs.map(apiUrl), 0, l.name) }, `Photos (${imgs.length})`)) : null,
    editableTitle('h2', l, { style: { marginTop: '16px' } }),
    suitablePicker(l),
    h('div', { class: 'sub' }, [l.ref, leadPlace(l), l.address].filter(Boolean).join(' · ')),
    h('div', { class: 'g-pills', style: { marginBottom: '14px' } }, h('span', { class: 'pill' }, leadType(l)), statusPill(l), tempPicker(l)),
    h('dl', { class: 'kv' }, kv(isArchivedLead(l) && l.last_interaction_at ? 'Last interaction' : 'Date added', fmt.date(dateAdded(l))), kv('Declined by us', l.declined_at ? `${fmt.date(l.declined_at)}${l.decline_reason ? ': ' + l.decline_reason : ''}` : ''), kv('Summary', l.airtable ? '' : (l.summary || '')),
      ...at.map(c => kv(c.title, c.title === 'Initial contact made' || c.title === 'Deadline' ? fmt.date(c.text) : c.text)),
      ...md.map(c => kv(c.title, c.text))),
    popupPeople(l),
    h('div', { class: 'modal-foot' },
      l.airtable?.url ? h('a', { class: 'btn', href: l.airtable.url, target: '_blank', rel: 'noopener', style: { marginRight: 'auto' } }, 'Open in Airtable') : null,
      isInactive(l) ? h('button', { class: 'btn primary', 'data-keep': '1', title: 'Bring this property back into play', onclick: () => reactivateLead(l, () => { close(); render(); }) }, 'Reactivate')
        : h('button', { class: 'btn decline', 'data-keep': '1', onclick: () => declineLead(l, () => { close(); render(); }) }, 'Decline'),
      h('button', { class: 'btn ghost danger', 'data-keep': '1', onclick: () => deleteLead(l, () => { close(); render(); }) }, 'Delete'),
      h('button', { class: 'btn ghost', 'data-keep': '1', onclick: close }, 'Close'),
      h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => { close(); navigate(`/lead/${l.id}`); } }, 'Open full page'))));
  ov.dataset.unlocked = '1';
  document.body.append(ov);
}
// 11/1 Peter: delete a lead outright. The server keeps a copy, and an Airtable project stays deleted here even though the sync runs every 15 minutes.
function deleteLead(l, after) {
  const fromAirtable = !!l.airtable && !l.monday;
  if (!confirm(`Delete ${l.name} from the database?${fromAirtable ? ' It stays in Nikki Beach\'s Airtable; it just won\'t come back into this app.' : ''} To keep a record of why we passed, use Decline instead.`)) return;
  api(`/api/leads/${l.id}`, { method: 'DELETE' }).then(refreshLeads).then(() => { toast('Deleted'); after && after(); }).catch(err => toast(err.message, true));
}
// 11/1 Peter: decline from the list, the pop-up or the property page, and always say why (the monthly report reads it)
function declineLead(l, after) {
  if (l.declined_at) {
    if (!confirm(`Bring ${l.name} back into play?`)) return;
    api(`/api/leads/${l.id}`, { method: 'PATCH', body: { declined_at: null, decline_reason: null, touch: false } }).then(refreshLeads).then(() => { toast('Back in play'); after && after(); }).catch(err => toast(err.message, true));
    return;
  }
  const why = h('textarea', { class: 'input', rows: 3, placeholder: 'e.g. too small for Nikki Beach, landlord wants a percentage lease, too far from the beach' });
  const ov = modal(`Decline ${l.name}`, 'It moves to Declined by us, becomes a grey X on the map, and shows up in the monthly report with your reason.', h('div', { class: 'field' }, h('label', {}, 'Why are we declining it?'), why), (close) => [
    h('button', { class: 'btn decline', 'data-keep': '1', onclick: async () => {
      const reason = why.value.trim(); if (!reason) { why.focus(); return toast('Add a short reason so the report can show why', true); }
      try { await api(`/api/leads/${l.id}`, { method: 'PATCH', body: { declined_at: new Date().toISOString(), decline_reason: reason, handed_off_at: null, touch: false } }); await refreshLeads(); close(); toast('Declined'); after && after(); } catch (err) { toast(err.message, true); }
    } }, 'Decline')]);
  ov.dataset.unlocked = '1';
}
// 11/1 Peter: one report per month of what we did: added, declined, handed off, with the date, address, status and why
const leadStatusText = (l) => l.declined_at ? 'Declined by us' : l.handed_off_at ? `Handed off${l.handed_off_to ? ' to ' + l.handed_off_to : ''}` : l.airtable ? (l.airtable.status === 'DECLINED' ? 'Declined by Nikki Beach' : 'Nikki Beach: ' + nbTitle(l.airtable.status)) : stageLabel(l.stage);
const leadWhy = (l) => l.declined_at ? (l.decline_reason || 'No reason recorded') : l.handed_off_at ? `Handed off ${fmt.date(l.handed_off_at)}` : (atText(l, 'Remarks') || atText(l, 'Next Steps') || atText(l, 'Short Intro') || l.summary || mdText(l, 'Notes') || '');
const localYm = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; };
function reportRows(ym) {
  const inMonth = (d) => d && !isNaN(Date.parse(d)) && localYm(d) === ym;
  const rows = [];
  for (const l of state.leads) {
    const addr = l.address || atText(l, 'Address') || mdText(l, 'Address') || leadPlace(l);
    if (inMonth(dateAdded(l))) rows.push({ kind: 'Added', date: dateAdded(l), l, addr });
    if (inMonth(l.declined_at)) rows.push({ kind: 'Declined by us', date: l.declined_at, l, addr });
    if (inMonth(l.handed_off_at)) rows.push({ kind: 'Handed off', date: l.handed_off_at, l, addr });
  }
  for (const e of state.reportEntries || []) if (localYm(e.date + 'T12:00:00') === ym) rows.push({ kind: 'Other activity', date: e.date + 'T12:00:00', entry: e, addr: '' });
  return rows.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}
// 11/1 Peter: the + on the report page logs activity that isn't tied to a property
function addReportEntry(after) {
  const date = h('input', { class: 'input', type: 'date', value: new Date().toLocaleDateString('en-CA') });
  const title = h('input', { class: 'input', placeholder: 'What happened, e.g. Met Kolter at BDNY' });
  const status = h('input', { class: 'input', placeholder: 'Status, e.g. Follow-up booked (optional)' });
  const note = h('textarea', { class: 'input', rows: 3, placeholder: 'Why it matters or what comes next (optional)' });
  const row = (l, el) => h('div', { class: 'field', style: { marginBottom: '10px' } }, h('label', {}, l), el);
  const ov = modal('Add activity', 'For things that belong in the monthly report but are not about one property.', h('div', {}, row('Date', date), row('What happened', title), row('Status', status), row('Notes', note)), (close) => [
    h('button', { class: 'btn primary', 'data-keep': '1', onclick: async () => {
      if (!title.value.trim()) { title.focus(); return toast('Say what happened', true); }
      try { state.reportEntries = await api('/api/report-entries', { method: 'POST', body: { date: date.value, title: title.value.trim(), status: status.value.trim(), note: note.value.trim() } }); close(); toast('Added'); after && after(); } catch (err) { toast(err.message, true); }
    } }, 'Add')]);
  ov.dataset.unlocked = '1';
}
function viewReport(main) {
  const now = new Date(); const months = [];
  for (let i = 0; i < 12; i++) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push(localYm(d)); }
  const monthName = (ym) => new Date(ym + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  let ym = state.reportMonth || months[0];
  const pick = h('select', { class: 'input', 'data-keep': '1', style: { width: 'auto', borderRadius: '999px' }, onchange: (e) => { ym = state.reportMonth = e.target.value; draw(); } }, months.map(m => h('option', { value: m, selected: m === ym }, monthName(m))));
  const wrap = h('div', {});
  const csv = () => { const rows = reportRows(ym); const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const out = [['Date', 'What happened', 'Project', 'Address', 'Status now', 'Why'].join(','), ...rows.map(r => (r.entry ? [fmt.date(r.date), r.kind, r.entry.title, '', r.entry.status || '', r.entry.note || ''] : [fmt.date(r.date), r.kind, r.l.name, r.addr, leadStatusText(r.l), leadWhy(r.l)]).map(q).join(','))].join('\n');
    const a = document.createElement('a'); a.download = `Nikki Beach activity ${ym}.csv`; a.href = URL.createObjectURL(new Blob([out], { type: 'text/csv' })); a.click(); };
  const table = (rows) => h('table', { class: 'table report-table' }, h('thead', {}, h('tr', {}, ['Date', 'What happened', 'Project', 'Address', 'Status now', 'Why'].map(t => h('th', {}, t)))),
    h('tbody', {}, rows.map(r => r.entry
      ? h('tr', {}, h('td', { style: { whiteSpace: 'nowrap' } }, fmt.date(r.date)), h('td', {}, h('span', { class: 'pill', style: { whiteSpace: 'nowrap' } }, r.kind)), h('td', { class: 'lead-name' }, r.entry.title), h('td', { class: 'small' }, ''), h('td', { class: 'small' }, r.entry.status || ''),
          h('td', { class: 'small', style: { maxWidth: '380px' } }, r.entry.note || '', ' ', h('button', { class: 'btn sm ghost danger no-print', 'data-keep': '1', title: 'Remove this entry', onclick: async () => { if (!confirm('Remove this activity entry?')) return; state.reportEntries = await api('/api/report-entries', { method: 'DELETE', body: { id: r.entry.id } }); draw(); } }, 'Remove')))
      : h('tr', { onclick: () => leadPopup(r.l) }, h('td', { style: { whiteSpace: 'nowrap' } }, fmt.date(r.date)), h('td', {}, h('span', { class: 'pill', style: { whiteSpace: 'nowrap' } }, r.kind)), h('td', { class: 'lead-name' }, r.l.name), h('td', { class: 'small' }, r.addr), h('td', { class: 'small' }, leadStatusText(r.l)), h('td', { class: 'small', style: { maxWidth: '380px' } }, leadWhy(r.l))))));
  function draw() {
    const rows = reportRows(ym); const n = (k) => rows.filter(r => r.kind === k).length;
    wrap.replaceChildren(h('div', { class: 'card pad wide-scroll' },
      h('div', { class: 'eyebrow' }, `Higney International · Nikki Beach business development · ${monthName(ym)}`),
      h('h2', { style: { margin: '6px 0 4px' } }, `Activity report, ${monthName(ym)}`),
      h('div', { class: 'small muted', style: { marginBottom: '14px' } }, `${n('Added')} added · ${n('Declined by us')} declined by us · ${n('Handed off')} handed off${n('Other activity') ? ` · ${n('Other activity')} other activity` : ''}`),
      rows.length ? table(rows) : h('div', { class: 'empty' }, 'Nothing happened in this month yet.')));
  }
  main.append(topbar('Monthly report', 'Everything we added, declined or handed off in a month, with the date, address, status and why. Press + Add activity for anything not tied to one property.', pick,
    h('button', { class: 'btn', 'data-keep': '1', onclick: () => addReportEntry(draw) }, '+ Add activity'),
    h('button', { class: 'btn', 'data-keep': '1', onclick: csv }, 'Download CSV'),
    h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => { const p = h('div', { class: 'onepager' }, wrap.firstChild.cloneNode(true)); document.body.append(p); window.print(); setTimeout(() => p.remove(), 500); } }, 'Print / PDF')), wrap);
  draw();
  api('/api/report-entries').then(list => { state.reportEntries = list; draw(); }).catch(() => {});
}
// 11/1 Peter: Discovery Areas as a gallery. Each card's picture is a satellite snapshot of the area with its outline drawn on it.
function areaCard(a) {
  const el = h('div', { class: 'g-head area-shot' });
  const card = h('div', { class: 'g-card', tabindex: '0', onclick: () => areaDetail(a, () => render()) }, el,
    h('div', { class: 'g-body' }, h('div', { class: 'g-title' }, h('span', { style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', background: a.color || '#e94d8c', marginRight: '8px' } }), a.name || 'New Discovery Area'),
      h('div', { class: 'g-place' }, [a.assigned_to ? 'Looking: ' + a.assigned_to : '', fmt.date(a.created_at)].filter(Boolean).join(' · ')),
      a.notes ? h('div', { class: 'g-intro' }, a.notes) : null));
  if (typeof L !== 'undefined') {
    const io = new IntersectionObserver((es) => { if (!es.some(e => e.isIntersecting)) return; io.disconnect(); liveObservers.delete(io);
      const m = L.map(el, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, fadeAnimation: false, zoomAnimation: false });
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }).addTo(m);
      const col = a.color || '#e94d8c', style = { color: col, weight: 2.5, fillColor: col, fillOpacity: 0.25, interactive: false };
      let sh = null; try { sh = a.shape_json ? JSON.parse(a.shape_json) : null; } catch {}
      const layer = sh?.points?.length >= 3 ? L.polygon(sh.points, style) : L.circle([a.lat, a.lng], { radius: a.radius_m || 2000, ...style });
      layer.addTo(m); m.fitBounds(sh?.points?.length >= 3 ? layer.getBounds() : L.latLng(a.lat, a.lng).toBounds((a.radius_m || 2000) * 2), { padding: [14, 14] }); liveMaps.add(m); }, { rootMargin: '300px' });
    setTimeout(() => io.observe(el), 0); liveObservers.add(io);
  }
  return card;
}
const areaPts = (a) => { try { const sh = a.shape_json ? JSON.parse(a.shape_json) : null; if (sh?.points?.length) return sh.points; } catch {} return [[a.lat, a.lng]]; };
// 11/1 Peter: a real map in the pop-ups (drag, zoom, Map or Satellite), not a picture. Properties get a 1-mile ring.
function liveAreaMap(a, cls) {
  const el = h('div', { class: cls, 'data-keep': '1' });
  if (typeof L === 'undefined') return el;
  setTimeout(() => {
    const m = L.map(el, { zoomControl: true, attributionControl: false, scrollWheelZoom: false });
    const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 });
    const sat = L.layerGroup([L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }), L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 })]);
    (lsGet('nb_map_base', 'map') === 'satellite' ? sat : street).addTo(m);
    L.control.layers({ Map: street, Satellite: sat }, null, { position: 'topright' }).addTo(m);
    const col = a.color || '#e94d8c', style = { color: col, weight: 2.5, fillColor: col, fillOpacity: a.pin ? 0.08 : 0.22, dashArray: a.pin ? '6 6' : null, interactive: false };
    let sh = null; try { sh = a.shape_json ? JSON.parse(a.shape_json) : null; } catch {}
    const poly = sh?.points?.length >= 3;
    (poly ? L.polygon(sh.points, style) : L.circle([a.lat, a.lng], { radius: a.radius_m || 2000, ...style })).addTo(m);
    if (a.pin) L.circleMarker([a.lat, a.lng], { radius: 7, color: '#fff', weight: 2, fillColor: col, fillOpacity: 1, interactive: false }).addTo(m);
    m.fitBounds(poly ? L.polygon(sh.points).getBounds() : L.latLng(a.lat, a.lng).toBounds((a.radius_m || 2000) * 2), { padding: [12, 12] });
    liveMaps.add(m);
  }, 30);
  return el;
}
// 11/1 Peter: a Discovery Area opens as its own pop-up: live map, notes, tasks, contacts, and Convert to lead
function areaDetail(a, after) {
  $('.overlay')?.remove();
  let tasks = []; try { tasks = JSON.parse(a.tasks_json || '[]'); } catch {}
  let cids = []; try { cids = JSON.parse(a.contact_ids_json || '[]'); } catch {}
  const patch = async (body) => { const r = await api(`/api/areas/${a.id}`, { method: 'PATCH', body }); Object.assign(a, r); const i = (state.areas || []).findIndex(x => x.id === a.id); if (i >= 0) state.areas[i] = a; return r; };
  const notes = h('textarea', { class: 'input', 'data-keep': '1', rows: 4, placeholder: 'Notes: what to look for, who said what' }, a.notes || '');
  const who = h('input', { class: 'input', 'data-keep': '1', value: a.assigned_to || '', placeholder: 'Who is looking' });
  const name = h('input', { class: 'input', 'data-keep': '1', value: a.name || '', placeholder: 'Name of the area' });
  const taskBox = h('div', {}), contactBox = h('div', {});
  const drawTasks = () => {
    const t = h('input', { class: 'input', 'data-keep': '1', placeholder: 'Add a task', style: { flex: 1 } });
    const due = h('input', { class: 'input', 'data-keep': '1', type: 'date', style: { width: 'auto' } });
    const add = async () => { if (!t.value.trim()) return; tasks.push({ text: t.value.trim(), due: due.value || '', done: false, by: (state.user?.name || state.user || ''), at: today() }); await patch({ tasks }); drawTasks(); };
    t.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    taskBox.replaceChildren(h('div', { class: 'eyebrow', style: { margin: '14px 0 6px' } }, `Tasks · ${tasks.filter(x => !x.done).length} open`),
      ...tasks.map((x, i) => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', margin: '4px 0' } },
        h('input', { type: 'checkbox', 'data-keep': '1', checked: x.done, onchange: async (e) => { tasks[i].done = e.target.checked; await patch({ tasks }); drawTasks(); } }),
        h('span', { style: { flex: 1, textDecoration: x.done ? 'line-through' : '', color: x.done ? 'var(--muted)' : '' } }, x.text, x.due ? h('span', { class: 'small muted' }, ` · due ${fmt.date(x.due)}`) : null),
        h('button', { class: 'btn sm ghost danger', 'data-keep': '1', onclick: async () => { tasks.splice(i, 1); await patch({ tasks }); drawTasks(); } }, 'Remove'))),
      h('div', { class: 'row', style: { gap: '6px', marginTop: '6px' } }, t, due, h('button', { class: 'btn sm', 'data-keep': '1', onclick: add }, 'Add')));
  };
  const drawContacts = () => {
    const pick = h('input', { class: 'input', 'data-keep': '1', list: `ac-${a.id}`, placeholder: 'Type a name: pick someone or add a new person', style: { flex: 1 } });
    const dl = h('datalist', { id: `ac-${a.id}` }, (state.contacts || []).map(c => h('option', { value: c.org_name ? `${c.name} (${c.org_name})` : c.name })));
    const add = async () => {
      const v = pick.value.trim(); if (!v) return;
      let c = (state.contacts || []).find(c => (c.org_name ? `${c.name} (${c.org_name})` : c.name) === v || c.name === v);
      if (!c) { c = await api('/api/contacts', { method: 'POST', body: { name: v } }); state.contacts = await api('/api/contacts'); }
      if (!cids.includes(c.id)) cids.push(c.id); await patch({ contact_ids: cids }); drawContacts(); };
    pick.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const people = cids.map(id => (state.contacts || []).find(c => c.id === id)).filter(Boolean);
    contactBox.replaceChildren(h('div', { class: 'eyebrow', style: { margin: '14px 0 6px' } }, `Contacts · ${people.length}`),
      ...people.map(c => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', margin: '4px 0' } }, h('span', { style: { flex: 1 } }, h('b', {}, c.name), [c.title, c.org_name, c.phone, c.email].filter(Boolean).length ? h('span', { class: 'small muted' }, ' · ' + [c.title, c.org_name, c.phone, c.email].filter(Boolean).join(' · ')) : null),
        h('button', { class: 'btn sm ghost danger', 'data-keep': '1', onclick: async () => { cids = cids.filter(x => x !== c.id); await patch({ contact_ids: cids }); drawContacts(); } }, 'Remove'))),
      h('div', { class: 'row', style: { gap: '6px', marginTop: '6px' } }, pick, dl, h('button', { class: 'btn sm', 'data-keep': '1', onclick: add }, 'Add')));
  };
  drawTasks(); drawContacts();
  const lead = a.lead_id ? state.leads.find(l => l.id === a.lead_id) : null;
  const close = () => { ov.remove(); after && after(); };
  const convert = async () => {
    if (!confirm(`Convert ${a.name || 'this Discovery Area'} into a lead? The area stays on the map and links to the new lead.`)) return;
    try {
      await patch({ name: name.value.trim() || a.name, notes: notes.value, assigned_to: who.value.trim() || null });
      const l = await api('/api/leads', { method: 'POST', body: { name: a.name || 'New site', lat: a.lat, lng: a.lng, summary: a.notes || '', checklist: { tasks: tasks.filter(t => !t.done).map(t => ({ ...t, priority: 'normal' })) } } });
      for (const id of cids) await api(`/api/leads/${l.id}/contacts`, { method: 'POST', body: { contact_id: id } }).catch(() => {});
      await patch({ lead_id: l.id, color: '#2e9e5b' }); await refreshLeads(); ov.remove(); toast(`Lead ${l.ref} created`); navigate(`/lead/${l.id}`);
    } catch (err) { toast(err.message, true); }
  };
  const ov = h('div', { class: 'overlay', 'data-unlocked': '1', onclick: (e) => { if (e.target === ov) close(); } }, h('div', { class: 'modal rec-pop' },
    h('button', { class: 'rec-x', 'aria-label': 'Close', 'data-keep': '1', onclick: close }, '×'),
    liveAreaMap(a, 'rec-head rec-map'),
    h('div', { class: 'field', style: { marginTop: '14px' } }, h('label', {}, 'Discovery Area'), name),
    h('div', { class: 'field' }, h('label', {}, 'Who is looking'), who),
    h('div', { class: 'field' }, h('label', {}, 'Notes'), notes),
    lead ? h('div', { class: 'small', style: { margin: '6px 0' } }, 'Converted to lead ', h('a', { href: `#/lead/${lead.id}`, onclick: () => ov.remove() }, `${lead.ref} ${lead.name}`)) : null,
    taskBox, contactBox,
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn', 'data-keep': '1', style: { marginRight: 'auto' }, onclick: () => { ov.remove(); state.mapFocus = areaPts(a); navigate('/map'); } }, 'Open on map'),
      lead ? null : h('button', { class: 'btn', 'data-keep': '1', onclick: convert }, 'Convert to lead'),
      h('button', { class: 'btn primary', 'data-keep': '1', onclick: async () => { try { await patch({ name: name.value.trim() || a.name, notes: notes.value, assigned_to: who.value.trim() || null }); toast('Saved'); close(); } catch (err) { toast(err.message, true); } } }, 'Save'))));
  document.body.append(ov);
}
function viewPipeline(main) {
  const f = state.filters;
  if (!state.viewId) state.viewId = lsGet('nb_view', 'all');
  let v = allViews().find(x => x.id === state.viewId) || BUILTIN_VIEWS[0];
  let layout = lsGet(`nb_layout_${v.id}`, v.layout || 'grid');
  const search = h('input', { 'data-keep': '1', class: 'input', style: { maxWidth: '420px' }, placeholder: 'Search properties, addresses, brokers, notes…', value: f.q, oninput: (e) => { f.q = e.target.value; clearTimeout(searchT); searchT = setTimeout(draw, 160); } });   // 10/14 Austin (lag): redraw once typing pauses, not per keystroke
  let searchT;
  const wrap = h('div', {});
  const viewList = h('div', { class: 'views-list' });
  const panel = h('aside', { class: 'views-panel' }, h('div', { class: 'eyebrow', style: { margin: '2px 8px 8px' } }, 'Views'), viewList,
    h('button', { class: 'btn sm ghost', 'data-keep': '1', style: { marginTop: '8px', width: '100%', justifyContent: 'flex-start' }, onclick: () => viewModal() }, '+ New view'));
  const layoutBtns = h('div', { class: 'layout-seg' });
  const drawPanel = () => {
    viewList.replaceChildren(...allViews().map(x => h('div', { class: `view-item${x.id === v.id ? ' active' : ''}`, onclick: () => { state.viewId = x.id; lsSet('nb_view', x.id); v = x; layout = lsGet(`nb_layout_${v.id}`, v.layout || 'grid'); drawPanel(); draw(); } },
      h('span', { class: 'view-ico', html: lsGet(`nb_layout_${x.id}`, x.layout || 'grid') === 'gallery' ? '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>' : '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 3h12v10H2zM2 6.5h12M2 10h12M6 3v10" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>' }),
      h('span', { class: 'view-name' }, x.name), h('span', { class: 'n' }, viewLeads(x).length),
      h('span', { class: 'view-move' }, h('button', { class: 'view-edit', title: 'Move up', 'data-keep': '1', onclick: async (e) => { e.stopPropagation(); await moveView(x.id, -1); drawPanel(); } }, '\u25B2'), h('button', { class: 'view-edit', title: 'Move down', 'data-keep': '1', onclick: async (e) => { e.stopPropagation(); await moveView(x.id, 1); drawPanel(); } }, '\u25BC')),
      x.builtin ? null : h('button', { class: 'view-edit', title: 'Edit view', 'data-keep': '1', onclick: (e) => { e.stopPropagation(); viewModal(x); } }, '⋯'))));
    layoutBtns.replaceChildren(...[['grid', 'Grid'], ['gallery', 'Gallery']].map(([k, t]) => h('button', { class: `btn sm${layout === k ? ' on' : ''}`, 'data-keep': '1', onclick: () => { layout = k; lsSet(`nb_layout_${v.id}`, k); drawPanel(); draw(); } }, t)));
  };
  const title = h('h1', {});
  // 11/16 Peter: one left column, not two. On a desktop the views list lives in the main menu, right under Overview.
  const navOverview = window.matchMedia('(min-width: 901px)').matches ? $('.rail .nav a[href="#/"]') : null;
  if (navOverview) { panel.classList.add('views-in-rail'); navOverview.after(panel); }
  main.append(h('div', { class: `ov-layout${navOverview ? ' one-col' : ''}` }, navOverview ? null : panel, h('div', { class: 'ov-main' },
    h('div', { class: 'topbar' }, h('div', {}, title, h('div', { class: 'sub' }, 'Pick a view under Overview on the left. Click any property to open it.')), h('div', { class: 'btn-row' }, h('a', { class: 'btn', href: '/api/export/pipeline.csv' }, 'Export CSV'), h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => newLeadModal() }, '+ New lead'))),
    h('div', { class: 'filters', style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } }, search, layoutBtns), wrap)));
  drawPanel();
  function draw() {
    dropMaps();
    title.textContent = v.name;
    if (v.source === 'areas') {   // 11/1 Peter: Discovery Areas list; a click opens the map on that area
      const q = (f.q || '').toLowerCase();
      const areas = (state.areas || []).filter(a => !q || [a.name, a.assigned_to, a.notes].join(' ').toLowerCase().includes(q));
      if (layout === 'gallery' && areas.length) { wrap.replaceChildren(h('div', { class: 'gallery' }, areas.map(areaCard))); return; }
      wrap.replaceChildren(areas.length ? h('div', { class: 'card wide-scroll' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, ['Discovery Area', 'Who is looking', 'What to look for', 'Added'].map(t => h('th', {}, t)))),
        h('tbody', {}, areas.map(a => h('tr', { onclick: () => areaDetail(a, draw) },
          h('td', {}, h('div', { class: 'lead-name' }, h('span', { style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', background: a.color || '#e94d8c', marginRight: '8px' } }), a.name || 'New Discovery Area')),
          h('td', { class: 'small' }, a.assigned_to || ''), h('td', { class: 'small', style: { maxWidth: '420px' } }, a.notes || ''), h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, fmt.date(a.created_at))))))) : h('div', { class: 'empty' }, h('h3', {}, 'No Discovery Areas yet'), 'Draw one on the Map page with + Circle, + Box or + Draw shape.'));
      return;
    }
    const ls = viewLeads(v, f.q);
    if (layout === 'gallery') {
      const sorted = [...ls].sort((a, b) => Date.parse(dateAdded(b) || 0) - Date.parse(dateAdded(a) || 0));
      wrap.replaceChildren(sorted.length ? h('div', { class: 'gallery' }, sorted.slice(0, state.galleryMax || 120).map(galleryCard)) : h('div', { class: 'empty' }, h('h3', {}, 'No matches'), 'Clear the search or pick another view.'),
        sorted.length > (state.galleryMax || 120) ? h('div', { style: { textAlign: 'center', margin: '18px 0' } }, h('button', { class: 'btn', 'data-keep': '1', onclick: () => { state.galleryMax = (state.galleryMax || 120) + 120; draw(); } }, `Show more (${sorted.length - (state.galleryMax || 120)} left)`)) : null);
      return;
    }
    const groups = new Map();
    // 9/30 Austin: handed-off and declined properties drop out of their area group into two groups at the bottom
    // 10/14 Austin: Nikki Beach's own Airtable projects get groups by THEIR status, so what Nikki Beach declined is obvious
    const bucket = (l) => l.declined_at ? ['Declined', '#e5532e', 2000] : l.handed_off_at ? ['Handed Off', '#7d7a8c', 1000]
      : (l.airtable && !l.monday) ? nbGroup(l.airtable.status)
      : l.checklist?.group ? groupLook(l.checklist.group)   // 11/16 Peter: a property can be filed under a group by hand (Gulfstream -> Palm Beach)
      : [l.monday?.group || 'Our leads', l.monday?.group_color || 'var(--muted)', l.monday?.group_order ?? 99];   // 11/1 Peter: Monday is retired; the group names it left behind stay as our own
    for (const l of [...ls].sort((a, b) => (bucket(a)[2] - bucket(b)[2]) || ((a.monday?.item_order ?? a.airtable?.item_order ?? 999) - (b.monday?.item_order ?? b.airtable?.item_order ?? 999)) || (v.source === 'archived' ? Date.parse(dateAdded(b)) - Date.parse(dateAdded(a)) : 0))) {
      const [g, gc] = bucket(l);
      if (!groups.has(g)) groups.set(g, { color: gc, leads: [] });
      groups.get(g).leads.push(l);
    }
    wrap.replaceChildren(...(groups.size ? [...groups].map(([g, { color, leads }]) => { const box = h('div', { class: 'card wide-scroll grid-compact', style: { borderLeft: `4px solid ${color}` } });   // 11/16 Peter: Airtable-style, one line per property
      const nb = leads.every(l => l.airtable && !l.monday);                 // a Nikki Beach Airtable group: their columns, not Monday's
      const collapsible = nb && NB_COLLAPSED.has(g); const open = !collapsible || state.nbOpen?.[g] || f.q || v.q;
      const cols = nb ? AIRTABLE_COLS : MONDAY_COLS; const cell = nb ? airtableCell : mondayCell;
      if (!open) box.style.display = 'none';
      return h('div', { style: { marginBottom: '16px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', margin: '0 0 6px' } }, h('h3', { style: { color, margin: 0 } }, g), h('span', { class: 'small muted' }, `${leads.length} propert${leads.length > 1 ? 'ies' : 'y'}`),
        collapsible ? h('button', { class: 'btn sm', 'data-keep': '1', onclick: () => { state.nbOpen = { ...(state.nbOpen || {}), [g]: !open }; draw(); } }, open ? 'Hide' : `Show all ${leads.length}`) : null,
        h('span', { style: { marginLeft: 'auto' } }, groupMapButton(leads))),   // area map on the right; More columns buttons removed 9/30 (the scrollbar stays)
      (open && box.append(h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Property'), h('th', { style: { whiteSpace: 'nowrap' } }, v.source === 'archived' ? 'Last interaction' : 'Date added'), h('th', {}, 'Hot / cold'), nb ? null : h('th', { style: { whiteSpace: 'nowrap' } }, 'Nikki Beach status'), cols.map(c => h('th', { style: { whiteSpace: 'nowrap' } }, c)))),
        h('tbody', {}, leads.map(l => h('tr', { class: l.declined_at ? 'handed-off-row declined-row' : l.handed_off_at ? 'handed-off-row' : '', onclick: (e) => { if (e.target.closest('select,a,button')) return; leadPopup(l); } },
          h('td', { style: { minWidth: '200px' } }, h('div', { class: 'lead-name' }, l.name, isNewListing(l) ? h('span', { class: 'new-listing' }, 'New listing') : null), h('div', { class: 'lead-loc' }, l.ref)),
          h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, fmt.date(dateAdded(l))),
          h('td', { style: { minWidth: '110px' } }, tempPicker(l)),
          nb ? null : h('td', {}, l.airtable ? nbPill(l.airtable.status) : ''),
          cols.map(c => cell(l, c)),
        ))))), box)); })
      : [h('div', { class: 'empty' }, h('h3', {}, 'No matches'), 'Clear the search or pick another view.')]));
  }
  draw();
}
async function moveStage(lead, stageKey, extra = {}) {
  try { await api(`/api/leads/${lead.id}`, { method: 'PATCH', body: { stage: stageKey, ...extra } }); await refreshLeads(); toast(`${lead.name} → ${stageLabel(stageKey)}`); render(); }
  catch (err) {
    if (err.status === 409 && err.data?.missing) {
      gateModal(lead, stageKey, err.data);
    } else if (err.status === 409 && err.data?.needs_registration) {
      const f = { why: '' };
      modal('Register before advancing', err.message, h('div', {}, h('p', { class: 'small' }, 'HI is paid only on registered deals. Register now, or record why this one is not being registered.'), h('div', { class: 'field' }, h('label', {}, 'Not registering because'), h('input', { onchange: (e) => f.why = e.target.value }))), (close) => [
        h('button', { class: 'btn', onclick: async () => { if (!f.why) return toast('Give a reason or register', true); close(); await moveStage(lead, stageKey, { gates: { ...(lead.gates || {}), not_registering_because: f.why } }); } }, 'Record reason and move'),
        h('button', { class: 'btn hot', onclick: () => { close(); registerModal(lead); } }, 'Register deal'),
      ]);
    } else if (err.status === 409) toast(err.message, true);
    else toast(err.message, true);
  }
}
function gateModal(lead, stageKey, info) {
  const gates = { ...(lead.gates || {}) };
  const missing = info.missing.map(k => stageObj(k));
  const body = h('div', {}, h('p', { class: 'small' }, 'A lead moves forward on what the counterparty did, not on our optimism. Tick what has actually happened:'), missing.map(s => h('label', { class: 'gate-row' }, h('input', { type: 'checkbox', onchange: (e) => gates[s.key] = e.target.checked }), h('span', {}, h('b', {}, s.label, ': '), s.gate))));
  modal(`Move to ${stageLabel(stageKey)}?`, info.error, body, (close) => [
    h('button', { class: 'btn ghost', onclick: async () => { close(); await moveStage(lead, stageKey, { override_gate: true, gates }); } }, 'Override anyway'),
    h('button', { class: 'btn primary', onclick: async () => { close(); await moveStage(lead, stageKey, { gates }); } }, 'Save gates and move'),
  ]);
}

// ---------- Map
function viewMap(main) {
  // 9/30 Austin: every legend item toggles its markers on and off (remembered while the app is open)
  const on = state.mapLayers || (state.mapLayers = { areas: true, hot: true, warm: true, cold: true, open: true, closed: true, lucia: true, concepts: true, nb_live: true, nb_declined: true });
  if (on.areas === undefined) on.areas = true;
  if (on.nb_live === undefined) { on.nb_live = true; on.nb_declined = true; }
  if (on.our_declined === undefined) on.our_declined = true;
  const items = [['areas', 'Discovery Areas', { background: 'rgba(233,77,140,.25)', border: '2px dashed #e94d8c' }], ['hot', 'hot', { background: tempColor.hot }], ['warm', 'warm', { background: tempColor.warm }], ['cold', 'cold', { background: tempColor.cold }],
    ['open', 'Nikki Beach open / announced', { background: '#16151f', borderRadius: '2px' }], ['closed', 'Nikki Beach closed', { background: '#fff', border: '2px solid #16151f', borderRadius: '2px' }], ['lucia', 'Lucia', { background: '#e9a23b', borderRadius: '2px' }], ['concepts', 'Cocktail Club / Maison Mer', { background: '#2f8596', borderRadius: '2px' }],
    ['nb_live', 'Nikki Beach reviewing', { background: '#fff', border: '3px solid #2f8596' }], ['nb_declined', 'Declined by Nikki Beach', { background: '#e5532e', borderRadius: '2px' }], ['our_declined', 'Declined by us', { background: '#7d7a8c', borderRadius: '2px' }]];
  const layers = {};
  const legend = h('div', { class: 'map-legend', style: { justifyContent: 'center' } }, items.map(([k, label, sw]) => h('button', { class: `legend-toggle${on[k] ? ' on' : ''}`, 'data-keep': '1', 'aria-pressed': String(on[k]), onclick: (e) => {
    on[k] = !on[k]; e.currentTarget.classList.toggle('on', on[k]); e.currentTarget.setAttribute('aria-pressed', String(on[k]));
    if (map) on[k] ? layers[k].addTo(map) : layers[k].remove();
  } }, h('i', { style: sw }), label)));
  // 10/27 Peter: search areas can be a circle, a box (click and drag) or a hand-drawn shape (click the corners, double-click to finish)
  let dropping = false;   // false | 'circle' | 'box' | 'shape'
  const HINTS = { circle: 'Click the map where you want someone to look. Then drag the white dot on the edge to make the circle bigger or smaller.',
    box: 'Click and drag on the map to draw the box. Drag any white corner afterwards to reshape it.',
    shape: 'Click the map to place each corner of the area. Double-click (or click the first corner) to finish. Esc cancels.' };
  const dropBtn = h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => setDropping(dropping === 'circle' ? false : 'circle') }, '+ Circle');
  const boxBtn = h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => setDropping(dropping === 'box' ? false : 'box') }, '+ Box');
  const shapeBtn = h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => setDropping(dropping === 'shape' ? false : 'shape') }, '+ Draw shape');
  const hint = h('div', { class: 'map-hint', style: { display: 'none' } }, '');
  main.append(topbar('Map', 'Candidate sites against the existing Nikki Beach footprint. Mark a Discovery Area with a circle, a box or a shape you draw. Click a legend item to show or hide it.', h('div', { class: 'row', style: { gap: '6px' } }, dropBtn, boxBtn, shapeBtn)), legend, hint);
  const el = h('div', { class: 'map' });
  main.append(el);
  if (typeof L === 'undefined') { el.append(h('div', { class: 'empty' }, 'Map library did not load.')); return; }
  const map = L.map(el, { worldCopyJump: true }).fitBounds([[24.4, -87.6], [31.0, -79.9]]); liveMaps.add(map);   // 11/1 Peter: open on Florida, not the whole world
  if (state.mapFocus) { const f = state.mapFocus; state.mapFocus = null; setTimeout(() => { map.invalidateSize(); f.length > 1 ? map.fitBounds(f, { padding: [60, 60], maxZoom: 15 }) : map.setView(f[0], 14); }, 80); }
  // 11/1 Peter: a satellite option. Esri World Imagery (free, no key) with place names on top; the choice is remembered.
  const streetBase = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19 });
  const satBase = L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics', maxZoom: 19 }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 })]);
  (lsGet('nb_map_base', 'map') === 'satellite' ? satBase : streetBase).addTo(map);
  L.control.layers({ Map: streetBase, Satellite: satBase }, null, { position: 'topright', collapsed: false }).addTo(map);
  map.on('baselayerchange', (e) => lsSet('nb_map_base', e.name === 'Satellite' ? 'satellite' : 'map'));
  for (const [k] of items) layers[k] = L.layerGroup();
  const icon = (cls) => L.divIcon({ className: '', html: `<div class="marker ${cls}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
  for (const f of state.footprint) if (f.lat && f.lng) { const k = /^Lucia\b/.test(f.name) ? 'lucia' : /Cocktail Club|Maison Mer/.test(f.name) ? 'concepts' : f.status === 'closed' ? 'closed' : 'open'; L.marker([f.lat, f.lng], { icon: icon(`fp ${k === 'open' ? '' : k}`), zIndexOffset: k === 'lucia' || k === 'concepts' ? 300 : 0 }).addTo(layers[k]).bindPopup(`<b>${escapeHtml(f.name)}</b><br>${escapeHtml(f.country || '')} · ${escapeHtml(fmt.title(f.format))} · ${escapeHtml(f.status)}${f.opened ? ` · ${f.opened}${f.closed ? `–${f.closed}` : ''}` : ''}${f.outcome ? `<br><span style="color:#6a6a6a">${escapeHtml(f.outcome)}</span>` : ''}`) }

  // 10/14 Austin: every Nikki Beach Airtable project gets a pin, declined ones included, so a site we like can be checked against what they already turned down
  // 11/1 Peter: what we declined ourselves gets a grey X of its own and leaves the other layers
  for (const l of state.leads) if (l.lat && l.lng && l.declined_at) L.marker([l.lat, l.lng], { icon: icon('ourx'), zIndexOffset: 50 }).addTo(layers.our_declined)
    .bindPopup(`<b>${escapeHtml(l.name)}</b><br><span style="color:#5d5a6b;font-weight:600">Declined by us ${escapeHtml(fmt.date(l.declined_at))}</span>${l.decline_reason ? `<br><i>${escapeHtml(l.decline_reason)}</i>` : ''}<br><a href="#/lead/${l.id}">Open lead</a>`);
  for (const l of state.leads) if (l.lat && l.lng && l.airtable && !l.monday && !l.declined_at) {
    const dead = NB_RED.has(l.airtable.status); const approx = l.geo_precision === 'city';
    const col = Object.fromEntries(l.airtable.columns.map(c => [c.title, c.text]));
    L.marker([l.lat, l.lng], { icon: icon(`${dead ? 'nbx' : 'nblive'}${approx ? ' approx' : ''}`), zIndexOffset: dead ? 100 : 400 }).addTo(layers[dead ? 'nb_declined' : 'nb_live'])
      .bindPopup(`<b>${escapeHtml(l.name)}</b><br><span style="color:${dead ? '#c2401f' : '#2f8596'};font-weight:600">${escapeHtml(l.airtable.status === 'DECLINED' ? 'Declined by Nikki Beach' : nbTitle(l.airtable.status))}</span>${col['Initial contact made'] ? ` · first contact ${escapeHtml(fmt.date(col['Initial contact made']))}` : ''}<br>${escapeHtml([col.City, col.Country].filter(Boolean).join(', '))}${col.Remarks ? `<br><i>${escapeHtml(col.Remarks.slice(0, 160))}</i>` : ''}${approx ? '<br><span class="small muted">Pin is the city, not the exact site</span>' : ''}${destPopupHtml(destFor(l))}<br><a href="#/lead/${l.id}">Open lead</a>`);
  }
  for (const l of state.leads) if (l.lat && l.lng && l.status === 'active' && !l.declined_at && layers[l.temperature] && !(l.airtable && !l.monday)) L.marker([l.lat, l.lng], { icon: icon(l.temperature), zIndexOffset: 500 }).addTo(layers[l.temperature]).bindPopup(`<b>${escapeHtml(l.name)}</b><br>${escapeHtml(l.address || l.country || '')}${destPopupHtml(destFor(l))}<br><a href="#/lead/${l.id}">Open lead →</a>`);
  for (const [k] of items) if (on[k]) layers[k].addTo(map);
  setTimeout(() => map.invalidateSize(), 50);

  // ---- Search areas (Austin 10/5): drop a pin, drag the edge dot to set the radius, name it and assign it.
  function setDropping(v) {
    dropping = v; cancelSketch();
    for (const [b, mode, label] of [[dropBtn, 'circle', '+ Circle'], [boxBtn, 'box', '+ Box'], [shapeBtn, 'shape', '+ Draw shape']]) { b.textContent = v === mode ? 'Cancel' : label; b.classList.toggle('primary', v !== mode); }
    hint.textContent = v ? HINTS[v] : ''; hint.style.display = v ? '' : 'none'; el.classList.toggle('dropping', !!v);
    if (v === 'box') map.dragging.disable(); else map.dragging.enable();
    if (v === 'shape') map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
    if (v && !on.areas) { on.areas = true; layers.areas.addTo(map); legend.querySelector('.legend-toggle').classList.add('on'); }
  }
  // ---- Box: press, drag, release.  Shape: click corners, double-click or click the first corner to finish.
  let sketch = null;   // { start, rect } for box, { pts, line, dots } for shape
  function cancelSketch() { if (!sketch) return; for (const l of [sketch.rect, sketch.line, ...(sketch.dots || [])]) if (l) layers.areas.removeLayer(l); sketch = null; }
  const sketchStyle = { color: '#e94d8c', weight: 2, dashArray: '6 6', fillColor: '#e94d8c', fillOpacity: 0.12 };
  // 11/1 Peter: an area stays editable only while you're shaping it. Saved areas are solid: no corner handles, no dragging.
  const solidStyle = { color: '#e94d8c', weight: 2.5, dashArray: null, fillColor: '#e94d8c', fillOpacity: 0.22 };
  const editingAreas = new Set();
  // 11/1 Peter: pick a colour per area, e.g. grey for "already looked, dead".
  const AREA_COLORS = [['#e94d8c', 'Searching'], ['#2e9e5b', 'Promising'], ['#e8a33d', 'In progress'], ['#3b82c4', 'Other'], ['#7d7a8c', 'Dead, already looked']];
  const areaColor = (a) => a.color || AREA_COLORS[0][0];
  const styleFor = (a) => ({ ...(editingAreas.has(a.id) ? sketchStyle : solidStyle), color: areaColor(a), fillColor: areaColor(a), fillOpacity: a.color === '#7d7a8c' ? 0.32 : (editingAreas.has(a.id) ? 0.12 : 0.22) });
  async function createShape(type, pts) {
    const c = centroid(pts);
    try { const a = await api('/api/areas', { method: 'POST', body: { lat: c.lat, lng: c.lng, radius_m: Math.round(shapeRadius(pts, c)), shape: { type, points: pts.map(q => [q.lat, q.lng]) } } }); state.areas.push(a); editingAreas.add(a.id); const d = drawArea(a); d.pin.openPopup(); renderAreaList(); }
    catch (err) { toast(err.message, true); }
  }
  map.on('mousedown', (e) => { if (dropping !== 'box') return; sketch = { start: e.latlng, rect: L.rectangle(L.latLngBounds(e.latlng, e.latlng), { ...sketchStyle, interactive: false }).addTo(layers.areas) }; });
  map.on('mousemove', (e) => {
    if (dropping === 'box' && sketch?.rect) sketch.rect.setBounds(L.latLngBounds(sketch.start, e.latlng));
    if (dropping === 'shape' && sketch?.line) sketch.line.setLatLngs([...sketch.pts, e.latlng]);
  });
  map.on('mouseup', (e) => {
    if (dropping !== 'box' || !sketch?.rect) return;
    const b = L.latLngBounds(sketch.start, e.latlng); cancelSketch(); setDropping(false);
    if (b.getNorthWest().distanceTo(b.getSouthEast()) < 30) { toast('Drag a little further to draw the box', true); return; }
    createShape('box', [b.getNorthWest(), b.getNorthEast(), b.getSouthEast(), b.getSouthWest()]);
  });
  function finishShape() { const pts = sketch?.pts || []; cancelSketch(); setDropping(false); if (pts.length < 3) { toast('A shape needs at least three corners', true); return; } createShape('polygon', pts); }
  map.on('dblclick', (e) => { if (dropping === 'shape' && sketch) { L.DomEvent.stop(e); finishShape(); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dropping) setDropping(false); });
  map.on('click', async (e) => {
    if (dropping === 'shape') {
      if (!sketch) sketch = { pts: [], dots: [], line: L.polyline([], { color: '#e94d8c', weight: 2, dashArray: '6 6', interactive: false }).addTo(layers.areas) };
      if (sketch.pts.length >= 3 && map.latLngToContainerPoint(sketch.pts[0]).distanceTo(map.latLngToContainerPoint(e.latlng)) < 14) { finishShape(); return; }
      if (sketch.pts.length && map.latLngToContainerPoint(sketch.pts[sketch.pts.length - 1]).distanceTo(map.latLngToContainerPoint(e.latlng)) < 4) return;   // second click of a double-click
      sketch.pts.push(e.latlng); sketch.dots.push(L.circleMarker(e.latlng, { radius: 5, color: '#e94d8c', fillColor: '#fff', fillOpacity: 1, weight: 2, interactive: false }).addTo(layers.areas));
      sketch.line.setLatLngs(sketch.pts); return;
    }
    if (dropping !== 'circle') return;
    setDropping(false);
    const zoomedOut = map.getZoom() < 9;   // dropped from the world view: zoom in to the pin and start with a 3 km circle
    const b = map.getBounds(); const radius = zoomedOut ? 3000 : Math.round(Math.max(150, Math.min(50000, b.getNorthEast().distanceTo(b.getSouthWest()) / 12)));
    if (zoomedOut) map.setView(e.latlng, 12);
    try { const a = await api('/api/areas', { method: 'POST', body: { lat: e.latlng.lat, lng: e.latlng.lng, radius_m: radius } }); state.areas.push(a); editingAreas.add(a.id); const d = drawArea(a); d.pin.openPopup(); renderAreaList(); }
    catch (err) { toast(err.message, true); }
  });
  const kmLabel = (m) => m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km (${(m / 1609.34).toFixed(m >= 16093 ? 0 : 1)} mi)` : `${Math.round(m)} m`;
  const drawn = new Map();
  const pinIcon = L.divIcon({ className: '', html: '<div class="area-pin"></div>', iconSize: [22, 30], iconAnchor: [11, 29], popupAnchor: [0, -26] });
  const handleIcon = L.divIcon({ className: '', html: '<div class="area-handle" title="Drag to resize"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
  const edgeOf = (c, r) => { const lat = c.lat * Math.PI / 180; return L.latLng(c.lat, c.lng + (r / (111320 * Math.cos(lat)))); };
  const centroid = (pts) => L.latLng(pts.reduce((t, q) => t + q.lat, 0) / pts.length, pts.reduce((t, q) => t + q.lng, 0) / pts.length);
  const shapeRadius = (pts, c) => Math.max(50, ...pts.map(q => c.distanceTo(q)));
  const shapeOf = (a) => { try { return a.shape_json ? JSON.parse(a.shape_json) : null; } catch { return null; } };
  const sizeLabel = (a) => { const sh = shapeOf(a); if (!sh) return kmLabel(a.radius_m); const b = L.latLngBounds(sh.points); const w = b.getNorthWest().distanceTo(b.getNorthEast()), ht = b.getNorthWest().distanceTo(b.getSouthWest()); const k = (m) => m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m)} m`; return `${k(w)} × ${k(ht)}`; };
  function drawShape(a, sh) {
    let pts = sh.points.map(q => L.latLng(q[0], q[1]));
    const ed = editingAreas.has(a.id);
    const poly = L.polygon(pts, { ...styleFor(a), interactive: false }).addTo(layers.areas);
    const pin = L.marker(centroid(pts), { icon: pinIcon, draggable: ed, zIndexOffset: 800, autoPan: true }).addTo(layers.areas);
    const handles = ed ? pts.map((q, i) => L.marker(q, { icon: handleIcon, draggable: true, zIndexOffset: 900 }).addTo(layers.areas)) : [];
    const persist = () => { const c = centroid(pts); a.lat = c.lat; a.lng = c.lng; save(a, { lat: c.lat, lng: c.lng, radius_m: Math.round(shapeRadius(pts, c)), shape: { type: sh.type, points: pts.map(q => [q.lat, q.lng]) } }); };
    const redraw = () => { poly.setLatLngs(pts); handles.forEach((hd, i) => hd.setLatLng(pts[i])); pin.setLatLng(centroid(pts)); };
    handles.forEach((hd, i) => {
      hd.on('drag', () => {
        const q = hd.getLatLng();
        if (sh.type === 'box') {   // a box stays a box: the dragged corner moves, the two neighbours follow, the opposite corner stays put
          const o = pts[(i + 2) % 4]; const b = L.latLngBounds(q, o);
          pts = [b.getNorthWest(), b.getNorthEast(), b.getSouthEast(), b.getSouthWest()];
          handles.forEach((x, j) => { if (j !== i) x.setLatLng(pts[j]); }); poly.setLatLngs(pts); pin.setLatLng(centroid(pts));
        } else { pts[i] = q; poly.setLatLngs(pts); pin.setLatLng(centroid(pts)); }
      });
      hd.on('dragend', () => { redraw(); persist(); });
    });
    let from = null;
    pin.on('dragstart', () => { from = pin.getLatLng(); });
    pin.on('drag', () => { const c = pin.getLatLng(), dLat = c.lat - from.lat, dLng = c.lng - from.lng; from = c; pts = pts.map(q => L.latLng(q.lat + dLat, q.lng + dLng)); poly.setLatLngs(pts); handles.forEach((hd, i) => hd.setLatLng(pts[i])); });
    pin.on('dragend', () => { persist(); pin.openPopup(); });
    pin.bindPopup(() => areaPopup(a), { minWidth: 260 });
    const d = { circle: poly, pin, handle: null, extra: handles }; drawn.set(a.id, d); return d;
  }
  function drawArea(a) {
    const sh = shapeOf(a); if (sh) return drawShape(a, sh);
    const center = L.latLng(a.lat, a.lng);
    const ed = editingAreas.has(a.id);
    const circle = L.circle(center, { radius: a.radius_m, ...styleFor(a), interactive: false }).addTo(layers.areas);
    const pin = L.marker(center, { icon: pinIcon, draggable: ed, zIndexOffset: 800, autoPan: true }).addTo(layers.areas);
    pin.bindPopup(() => areaPopup(a), { minWidth: 260 });
    if (!ed) { const d = { circle, pin, handle: null }; drawn.set(a.id, d); return d; }
    const handle = L.marker(edgeOf(center, a.radius_m), { icon: handleIcon, draggable: true, zIndexOffset: 900 }).addTo(layers.areas);
    handle.bindTooltip(kmLabel(a.radius_m), { permanent: false, direction: 'right' });
    pin.on('drag', () => { const c = pin.getLatLng(); circle.setLatLng(c); handle.setLatLng(edgeOf(c, a.radius_m)); });
    pin.on('dragend', () => { const c = pin.getLatLng(); a.lat = c.lat; a.lng = c.lng; save(a, { lat: a.lat, lng: a.lng }); pin.openPopup(); });   // Austin 10/5: details pop back up once the pin lands
    handle.on('drag', () => { a.radius_m = Math.min(200000, Math.max(50, pin.getLatLng().distanceTo(handle.getLatLng()))); circle.setRadius(a.radius_m); handle.setTooltipContent(kmLabel(a.radius_m)); handle.openTooltip(); });
    handle.on('dragend', () => { handle.setLatLng(edgeOf(pin.getLatLng(), a.radius_m)); save(a, { radius_m: Math.round(a.radius_m) }); });
    const d = { circle, pin, handle }; drawn.set(a.id, d); return d;
  }
  function undraw(id) { const d = drawn.get(id); if (!d) return; for (const l of [d.circle, d.pin, d.handle, ...(d.extra || [])]) if (l) layers.areas.removeLayer(l); drawn.delete(id); }
  function setEditing(a, on) { on ? editingAreas.add(a.id) : editingAreas.delete(a.id); undraw(a.id); const d = drawArea(a); if (on) d.pin.openPopup(); }
  async function save(a, patch) { try { Object.assign(a, await api(`/api/areas/${a.id}`, { method: 'PATCH', body: patch })); renderAreaList(); } catch (err) { toast(err.message, true); } }
  function areaPopup(a) {
    const f = { name: a.name || '', assigned_to: a.assigned_to || '', notes: a.notes || '' };
    const users = state.config?.users || [];
    return h('div', { class: 'area-pop' },
      h('div', { class: 'field' }, h('label', {}, 'Name'), h('input', { value: f.name, oninput: (e) => f.name = e.target.value, placeholder: 'e.g. Sunny Isles beachfront' })),
      h('div', { class: 'field' }, h('label', {}, 'Who should look'), h('input', { value: f.assigned_to, list: 'area-users', oninput: (e) => f.assigned_to = e.target.value, placeholder: 'employee or broker' }), h('datalist', { id: 'area-users' }, users.map(u => h('option', { value: u })))),
      h('div', { class: 'field' }, h('label', {}, 'What to look for'), h('textarea', { rows: 3, oninput: (e) => f.notes = e.target.value }, f.notes)),
      h('div', { class: 'field' }, h('label', {}, 'Colour'), h('div', { class: 'swatches' }, AREA_COLORS.map(([c, label]) => h('button', { class: `swatch${areaColor(a) === c ? ' on' : ''}`, title: label, style: { background: c }, onclick: async (e) => { e.preventDefault(); await save(a, { color: c }); const d = drawn.get(a.id); if (d) d.circle.setStyle(styleFor(a)); e.target.parentNode.querySelectorAll('.swatch').forEach(x => x.classList.remove('on')); e.target.classList.add('on'); e.target.parentNode.nextSibling.textContent = label; } }))), h('div', { class: 'small muted' }, (AREA_COLORS.find(x => x[0] === areaColor(a)) || AREA_COLORS[0])[1])),
      h('div', { class: 'small muted', style: { margin: '2px 0 10px' } }, editingAreas.has(a.id) ? (shapeOf(a) ? `${shapeOf(a).type === 'box' ? 'Box' : 'Shape'} about ${sizeLabel(a)} · drag the white corners to reshape, the pin to move it` : `Radius ${kmLabel(a.radius_m)} · drag the white dot to change it`) : `${shapeOf(a) ? (shapeOf(a).type === 'box' ? 'Box' : 'Shape') + ' about ' + sizeLabel(a) : 'Radius ' + kmLabel(a.radius_m)} · locked. Press Edit shape to move or reshape it.`),
      h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
        h('button', { class: 'btn sm primary', onclick: async () => { await save(a, f); drawn.get(a.id)?.pin.closePopup(); if (editingAreas.has(a.id)) setEditing(a, false); toast('Saved'); } }, 'Save'),
        editingAreas.has(a.id) ? h('button', { class: 'btn sm', onclick: () => { drawn.get(a.id)?.pin.closePopup(); setEditing(a, false); } }, 'Done editing') : h('button', { class: 'btn sm', onclick: () => { drawn.get(a.id)?.pin.closePopup(); setEditing(a, true); } }, 'Edit shape'),
        h('button', { class: 'btn sm', onclick: async () => { try { await save(a, f); const lead = await api('/api/leads', { method: 'POST', body: { name: f.name || 'New site', lat: a.lat, lng: a.lng, summary: f.notes || '' } }); await refreshLeads(); toast('Lead created'); navigate(`/lead/${lead.id}`); } catch (err) { toast(err.message, true); } } }, 'Make it a lead'),
        h('button', { class: 'btn sm ghost danger', onclick: async () => { if (!confirm('Delete this Discovery Area?')) return; await api(`/api/areas/${a.id}`, { method: 'DELETE' }); undraw(a.id); editingAreas.delete(a.id); state.areas = state.areas.filter(x => x.id !== a.id); renderAreaList(); } }, 'Delete')));
  }
  const areaList = h('div', { class: 'card pad area-list' });
  function renderAreaList() {
    const list = state.areas || [];
    areaList.replaceChildren(h('div', { class: 'eyebrow', style: { marginBottom: '8px' } }, list.length ? `Discovery Areas · ${list.length}` : 'Discovery Areas'),
      list.length ? h('table', { class: 'table' }, h('tbody', {}, list.map(a => h('tr', { onclick: () => { const d = drawn.get(a.id); map.fitBounds(d.circle.getBounds(), { padding: [40, 40] }); d.pin.openPopup(); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } },
        h('td', {}, h('div', { class: 'lead-name' }, a.name || 'New Discovery Area'), h('div', { class: 'lead-loc' }, a.notes || '')), h('td', {}, a.assigned_to || h('span', { class: 'muted' }, 'nobody yet')), h('td', { style: { whiteSpace: 'nowrap' } }, sizeLabel(a)))))) : h('div', { class: 'small muted' }, 'None yet. Press "+ Circle", "+ Box" or "+ Draw shape" above the map to mark where someone should look.'));
  }
  main.append(areaList);
  (async () => { try { state.areas = await api('/api/areas'); } catch { state.areas = []; } for (const a of state.areas) drawArea(a); renderAreaList(); })();
  footprintBelowMap(main);
}

// 9/30 Austin: the Footprint page folded in under the map. Counts first, then every location, earliest first.
function footprintBelowMap(main) {
  const fp = state.footprint;
  const opened = fp.filter(f => f.status !== 'announced'), closed = fp.filter(f => f.status === 'closed'), coming = fp.filter(f => f.status === 'announced');
  const stat = (n, label) => h('div', { class: 'fp-stat' }, h('div', { class: 'v' }, n), h('div', { class: 'small muted' }, label));
  main.append(h('div', { class: 'fp-stats' }, stat(opened.length, 'Opened Since 1998 (All Time)'), stat(closed.length, 'Closed'), stat(opened.length - closed.length, 'Operating'), stat(coming.length, 'Announced, Not Open Yet')));
  // 9/30 Austin: sortable by any column (click a header); Status sorts Operating, then Announced, then Closed
  const sort = state.fpSort || (state.fpSort = { key: 'opened', dir: 1 });
  const years = (f) => f.opened ? `${f.opened}–${f.closed ?? (f.status === 'closed' ? '?' : 'now')}` : (f.status === 'announced' ? 'announced' : f.status === 'closed' ? 'closed, dates unknown' : '');
  const cols = [['name', 'Location', f => f.name], ['opened', 'Years', f => f.opened ?? 9999], ['status', 'Status', f => ({ open: 0, pop_up: 0, seasonal: 0, announced: 1, closed: 2 }[f.status] ?? 3)], ['country', 'Country', f => f.country || ''], ['format', 'Format', f => formatLabel(f.format)], ['structure', 'Structure', f => f.structure || ''], ['outcome', 'What happened', f => f.outcome || f.notes || '']];
  const wrap = h('div', { class: 'card fp-table' });
  const draw = () => {
    const get = cols.find(c => c[0] === sort.key)[2];
    const rows = [...fp].sort((a, b) => { const va = get(a), vb = get(b); if (sort.key === 'opened' && (va === 9999) !== (vb === 9999)) return va === 9999 ? 1 : -1; return (typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb))) * sort.dir || (a.opened ?? 9999) - (b.opened ?? 9999); });
    wrap.replaceChildren(h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, cols.map(([k, label]) => h('th', { class: sort.key === k ? 'sorted' : '', 'data-keep': '1', onclick: () => { sort.dir = sort.key === k ? -sort.dir : 1; sort.key = k; draw(); } }, label, sort.key === k ? (sort.dir > 0 ? ' ↑' : ' ↓') : '')))),
      h('tbody', {}, rows.map(f => h('tr', { style: { cursor: 'default' } },
        h('td', {}, h('div', { class: 'lead-name' }, f.name)),
        h('td', { style: { whiteSpace: 'nowrap' } }, years(f)), h('td', {}, h('span', { class: `pill ${f.status === 'closed' ? 'bad' : f.status === 'announced' ? 'warn' : 'ok'}`, style: { whiteSpace: 'nowrap' } }, f.status === 'closed' ? 'Closed' : f.status === 'announced' ? 'Announced' : 'Operating')), h('td', {}, f.country || ''),
        h('td', {}, formatLabel(f.format)), h('td', {}, f.structure || ''), h('td', {}, f.outcome || f.notes || ''))))));
  };
  draw();
  main.append(wrap);
}

// ---------- Markets
function viewMarkets(main) {
  const markets = Object.entries(state.config.markets).sort((a, b) => (b[1].fit ?? 0) - (a[1].fit ?? 0));
  main.append(topbar('Markets', 'Where Nikki Beach is best suited, ranked by fit with the survivor profile. Each market seeds the "Market & season" criterion.'));
  const byRegion = {};
  for (const l of state.leads.filter(l => l.status === 'active')) (byRegion[l.region] = byRegion[l.region] || []).push(l);
  main.append(h('div', { class: 'card pad' }, markets.map(([k, m]) => h('div', { class: 'market' },
    h('div', {}, h('span', { class: 'name' }, m.label), h('span', { class: 'muted small' }, ` · ${(m.preferred_format || []).map(formatLabel).join(' / ')}${m.season ? ` · ${m.season}` : ''}`)),
    h('div', { class: 'fitbar', title: `Fit ${m.fit}/5` }, [1, 2, 3, 4, 5].map(i => h('i', { class: i <= (m.fit ?? 0) ? 'on' : '' }))),
    h('div', { class: 'why' }, m.why || ''),
    h('div', { class: 'tags' }, (m.watch || []).map(t => h('span', { class: 'pill' }, t)), byRegion[k]?.length ? h('a', { class: 'pill ok', href: '#/', onclick: () => { state.filters.region = k; } }, `${byRegion[k].length} in pipeline`) : h('span', { class: 'pill warn' }, 'no leads yet')),
  ))));
}

// ---------- Tasks (10/7 Peter: every open task on one page, grouped by property). Same checklist.tasks the lead's To do card edits.
function viewTasks(main) {
  const saveTasks = async (l, tasks) => { await api(`/api/leads/${l.id}`, { method: 'PATCH', body: { checklist: { ...(l.checklist || {}), tasks }, touch: false } }); await refreshLeads(); render(); };
  const leadSel = h('select', { class: 'input', 'data-keep': '1', style: { width: '280px' } }, h('option', { value: '' }, 'Property…'), [...state.leads].sort((a, b) => a.name.localeCompare(b.name)).map(l => h('option', { value: l.id }, l.name)));
  const text = h('input', { class: 'input', 'data-keep': '1', placeholder: 'New task', style: { flex: 1, minWidth: '200px' } });
  const due = h('input', { class: 'input', 'data-keep': '1', type: 'date', style: { width: 'auto' }, title: 'Due date (optional)' });
  const prio = h('select', { class: 'input', 'data-keep': '1', style: { width: 'auto' }, title: 'Priority' }, Object.entries(PRIO).map(([k, [l]]) => h('option', { value: k, selected: k === 'normal' }, l)));
  const add = async () => {
    const l = state.leads.find(x => x.id === Number(leadSel.value));
    if (!l) return toast('Pick a property first', true);
    if (!text.value.trim()) return;
    await saveTasks(l, [...((l.checklist || {}).tasks || []), { text: text.value.trim(), due: due.value || '', priority: prio.value, done: false, by: (state.user?.name || state.user || ''), at: today() }]);
  };
  const groups = state.leads.map(l => ({ l, open: ((l.checklist || {}).tasks || []).map((t, i) => [t, i]).filter(([t]) => !t.done) }))
    .filter(g => g.open.length).sort((a, b) => a.l.name.localeCompare(b.l.name));
  const total = groups.reduce((n, g) => n + g.open.length, 0);
  main.append(topbar('Tasks - To Do', `${total} open across ${groups.length} ${groups.length === 1 ? 'property' : 'properties'}. Tick one off and it drops off this list; it stays ticked on the property's To do tab.`),
    h('div', { class: 'card pad', style: { marginBottom: '20px' } }, h('div', { class: 'row' }, leadSel, text, due, prio, h('button', { class: 'btn primary', 'data-keep': '1', onclick: add }, 'Add task'))),
    ...(groups.length ? groups.map(({ l, open }) => h('div', { class: 'card pad', style: { marginBottom: '14px' } },
      h('h3', { style: { marginBottom: '8px' } }, h('a', { href: `#/lead/${l.id}/activity` }, l.name), h('span', { class: 'small muted', style: { marginLeft: '8px' } }, [l.city, `${open.length} open`].filter(Boolean).join(' · '))),
      open.sort((a, b) => (prioRank(a[0]) - prioRank(b[0])) || (a[0].due || '9').localeCompare(b[0].due || '9')).map(([t, i]) => h('label', { class: 'gate-row', style: { alignItems: 'center' } },
        h('input', { type: 'checkbox', 'data-keep': '1', onchange: async () => { const tasks = [...l.checklist.tasks]; tasks[i] = { ...t, done: true, done_at: today() }; await saveTasks(l, tasks); } }),
        h('span', { title: `${PRIO[t.priority || 'normal'][0]} priority`, style: { width: '8px', height: '8px', borderRadius: '50%', flex: '0 0 8px', background: PRIO[t.priority || 'normal'][1] } }),
        h('span', { style: { flex: 1, fontWeight: t.priority === 'high' ? 600 : 400 } }, t.text),
        t.due ? h('span', { class: `small ${t.due < today() ? 'pill warn' : 'muted'}` }, `due ${fmt.date(t.due)}`) : null)))) : [h('div', { class: 'empty' }, 'No open tasks. Add one above, or from a property\'s To do tab.')]));
}

// ---------- Brand library (10/14 Peter: brand-centric documents that belong to no single lead)
async function viewBrand(main) {
  let docs = [];
  const list = h('div', {});
  const draw = () => {
    const brands = [...new Set(docs.map(d => d.brand || 'Other'))];
    list.replaceChildren(...(docs.length ? brands.map(b => h('div', { class: 'card', style: { marginBottom: '16px' } },
      h('div', { class: 'card-head' }, h('h3', { style: { margin: 0 } }, b)),
      h('table', { class: 'table' }, h('tbody', {}, docs.filter(d => (d.brand || 'Other') === b).map(d => h('tr', { style: { cursor: 'default' } },
        h('td', {}, h('a', { href: d.url, target: '_blank', class: 'lead-name' }, d.title), d.notes ? h('div', { class: 'lead-loc' }, d.notes) : null),
        h('td', { class: 'small muted', style: { whiteSpace: 'nowrap' } }, d.size ? (d.size > 1e6 ? `${(d.size / 1e6).toFixed(1)} MB` : `${Math.round(d.size / 1e3)} KB`) : ''),
        h('td', { class: 'small muted', style: { whiteSpace: 'nowrap' } }, `${d.by_user || ''} · ${fmt.date(d.at)}`),
        h('td', { style: { whiteSpace: 'nowrap', textAlign: 'right' } },
          h('a', { class: 'btn sm', href: d.url, target: '_blank', 'data-keep': '1' }, 'View'), ' ',
          h('a', { class: 'btn sm', href: `${d.url}?download=1`, 'data-keep': '1' }, 'Download')))))))) : [h('div', { class: 'empty' }, 'No brand documents yet.')]));
  };
  const brandIn = h('input', { class: 'input', 'data-keep': '1', placeholder: 'Brand (e.g. Casa Nikki)', style: { width: '240px' } });
  const file = h('input', { type: 'file', multiple: true, 'data-keep': '1', style: { display: 'none' }, onchange: async (e) => {
    const files = [...e.target.files]; if (!files.length) return;
    try {
      for (const f of files) { const r = await fetch(`/api/brand-docs/upload?filename=${encodeURIComponent(f.name)}&brand=${encodeURIComponent(brandIn.value || 'Nikki Beach')}`, { method: 'PUT', body: f }); if (!r.ok) throw new Error(`Upload failed: ${f.name}`); docs = await r.json(); }
      toast('Uploaded'); draw();
    } catch (err) { toast(err.message, true); }
  } });
  main.append(topbar('Brand library', 'Brand books, standards and other documents that belong to the brand rather than a single property.'),
    h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('div', { class: 'row' }, brandIn, h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => file.click() }, 'Upload document'), file)),
    list);
  try { docs = await api('/api/brand-docs'); } catch (e) { toast(e.message, true); }
  draw();
}

// ---------- People
// 10/7 Peter: search on the People pages. Filters every table row under `scope` by its text.
function peopleSearch(scope, placeholder = 'Search people and companies…') {
  return h('input', { class: 'input', 'data-keep': '1', placeholder, style: { maxWidth: '420px', marginBottom: '16px' }, oninput: (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const tr of scope().querySelectorAll('tbody tr')) tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none';
  } });
}
function viewPeople(main) {
  // 9/30 Austin: laid out like the Overview, one full-width list per group; click a row for the detail card (Edit bottom left)
  main.append(topbar('People', 'Everyone tied to the properties, and the companies behind them.', h('button', { class: 'btn', 'data-keep': '1', onclick: () => orgModal() }, '+ Organisation'), h('button', { class: 'btn primary', 'data-keep': '1', onclick: () => contactModal() }, '+ Contact')));
  const propsFor = (pred) => state.leads.filter(pred).map(l => h('a', { href: `#/lead/${l.id}`, class: 'pill', style: { marginRight: '4px', whiteSpace: 'nowrap' }, onclick: (e) => e.stopPropagation() }, l.name));
  const linkOrMuted = (v, href) => v ? h('a', { href, onclick: (e) => e.stopPropagation() }, v) : '';
  const clip = (t, n = 120) => t && t.length > n ? t.slice(0, n) + '…' : (t || '');
  const section = (title, count, color, head, rows) => h('div', { style: { marginBottom: '28px' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', margin: '0 0 10px' } }, h('h3', { style: { color, margin: 0 } }, title), h('span', { class: 'small muted' }, `${count}`)),
    h('div', { class: 'card wide-scroll', style: { borderLeft: `4px solid ${color}` } }, h('table', { class: 'table' }, h('thead', {}, h('tr', {}, head.map(x => h('th', { style: { whiteSpace: 'nowrap' } }, x)))), h('tbody', {}, rows))));
  // 11/17 Peter: People list sorts by any column header, contacts can be pinned to the top (shared), and Notes edit in place with one click
  const peopleBox = h('div', {});
  const sortKey = { Name: c => c.name, Title: c => c.title, Company: c => c.org_name, Phone: c => c.phone, Email: c => c.email, Properties: c => state.leads.filter(l => (l.contact_ids || []).includes(c.id)).map(l => l.name).join(' '), Notes: c => (c.notes || '').split('\nMonday:')[0] };
  const ps = state.peopleSort || (state.peopleSort = { key: 'Name', dir: 1 });
  const noteCell = (c) => {
    const visible = () => (c.notes || '').split('\nMonday:')[0];
    const td = h('td', { class: 'small note-cell', style: { minWidth: '260px', maxWidth: '380px' }, title: 'Click to edit the note' }, clip(visible()) || h('span', { class: 'muted' }, 'Add a note'));
    td.addEventListener('click', (e) => {
      e.stopPropagation(); if (td.querySelector('textarea')) return;
      const tail = (c.notes || '').includes('\nMonday:') ? '\nMonday:' + (c.notes || '').split('\nMonday:').slice(1).join('\nMonday:') : '';
      const ta = h('textarea', { class: 'input note-edit', rows: 3, 'data-keep': '1' }); ta.value = visible();
      let done = false;
      const finish = async (save) => {
        if (done) return; done = true;
        const v = ta.value.trim();
        if (save && v !== visible().trim()) {
          try { const upd = await api(`/api/contacts/${c.id}`, { method: 'PATCH', body: { notes: (v + tail) || null } }); c.notes = upd.notes; const sc = state.contacts.find(x => x.id === c.id); if (sc) sc.notes = upd.notes; toast('Note saved'); }
          catch (err) { toast(err.message, true); }
        }
        td.replaceChildren(clip(visible()) || h('span', { class: 'muted' }, 'Add a note'));
      };
      ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); finish(true); } else if (ev.key === 'Escape') finish(false); });
      ta.addEventListener('blur', () => finish(true));
      ta.addEventListener('click', (ev) => ev.stopPropagation());
      td.replaceChildren(ta); ta.focus();
    });
    return td;
  };
  const drawPeople = () => {
    const pinned = new Set(state.pinnedContacts || []);
    const f = sortKey[ps.key];
    const people = [...state.contacts].sort((a, b) => { const x = String(f(a) || '').trim(), y = String(f(b) || '').trim(); return (pinned.has(b.id) - pinned.has(a.id)) || ((!x) - (!y)) || (ps.dir * x.localeCompare(y, undefined, { sensitivity: 'base' })); });   // blanks always last
    const th = (name) => h('th', { class: `sortable${ps.key === name ? ' sorted' : ''}`, style: { whiteSpace: 'nowrap' }, title: 'Click to sort', onclick: () => { if (ps.key === name) ps.dir = -ps.dir; else { ps.key = name; ps.dir = 1; } drawPeople(); } }, name, ps.key === name ? (ps.dir > 0 ? ' \u25B2' : ' \u25BC') : '');
    const pinBtn = (c) => h('button', { class: `pin-btn${pinned.has(c.id) ? ' on' : ''}`, 'data-keep': '1', title: pinned.has(c.id) ? 'Unpin' : 'Pin to top', onclick: async (e) => {
      e.stopPropagation(); const next = pinned.has(c.id) ? [...pinned].filter(x => x !== c.id) : [c.id, ...pinned];
      try { state.pinnedContacts = await api('/api/pinned-contacts', { method: 'PUT', body: next }); drawPeople(); } catch (err) { toast(err.message, true); }
    } }, pinned.has(c.id) ? '\u2605' : '\u2606');
    peopleBox.replaceChildren(h('div', { style: { marginBottom: '28px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', margin: '0 0 10px' } }, h('h3', { style: { color: 'var(--link)', margin: 0 } }, 'People'), h('span', { class: 'small muted' }, `${people.length}${pinned.size ? ` · ${pinned.size} pinned` : ''}`)),
      h('div', { class: 'card wide-scroll', style: { borderLeft: '4px solid var(--link)' } }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', { style: { width: '34px' } }, ''), ...['Name', 'Title', 'Company', 'Phone', 'Email', 'Properties', 'Notes'].map(th))),
        h('tbody', {}, people.map(c => h('tr', { class: pinned.has(c.id) ? 'pinned-row' : '', onclick: () => contactModal(c) },
          h('td', {}, pinBtn(c)),
          h('td', { style: { minWidth: '180px' } }, h('div', { class: 'lead-name' }, c.name)),
          h('td', { class: 'small' }, c.title || ''), h('td', { class: 'small', style: { minWidth: '160px' } }, c.org_name || ''),
          h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, linkOrMuted(c.phone, `tel:${c.phone}`)), h('td', { class: 'small' }, linkOrMuted(c.email, `mailto:${c.email}`)),
          h('td', {}, propsFor(l => (l.contact_ids || []).includes(c.id))),
          noteCell(c))))))));
  };
  drawPeople();
  api('/api/pinned-contacts').then(p => { state.pinnedContacts = p; drawPeople(); }).catch(() => {});

  const orgs = [...state.orgs].sort((a, b) => a.name.localeCompare(b.name));
  main.append(peopleSearch(() => main),
    peopleBox,
    section('Organisations', orgs.length, 'var(--warm)', ['Name', 'Type', 'Country', 'Website', 'Properties', 'Portfolio'], orgs.map(o => h('tr', { onclick: () => orgModal(o) },
      h('td', { style: { minWidth: '180px' } }, h('div', { class: 'lead-name' }, o.name)),
      h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, fmt.title(o.kind)), h('td', { class: 'small' }, o.country || ''),
      h('td', { class: 'small' }, o.website ? h('a', { href: /^https?:/.test(o.website) ? o.website : `https://${o.website}`, target: '_blank', onclick: (e) => e.stopPropagation() }, o.website.replace(/^https?:\/\//, '')) : ''),
      h('td', {}, propsFor(l => (l.orgs || []).some(x => x.id === o.id))),
      h('td', { class: 'small', style: { minWidth: '260px', maxWidth: '380px' }, title: o.portfolio || '' }, clip(o.portfolio))))));
}

// ---------- Footprint
function viewFootprint(main) {
  const open = state.footprint.filter(f => f.status !== 'closed'), closed = state.footprint.filter(f => f.status === 'closed');
  main.append(topbar('Footprint', `${open.length} Nikki Beach locations open, announced or recurring · ${closed.length} closed. The closures are the scorecard.`));
  const tbl = (rows) => h('table', { class: 'table' }, h('thead', {}, h('tr', {}, ['Location', 'Format', 'Years', 'Structure', 'Outcome'].map(x => h('th', {}, x)))), h('tbody', {}, rows.map(f => h('tr', { style: { cursor: 'default' } }, h('td', {}, h('div', { class: 'lead-name' }, f.name), h('div', { class: 'lead-loc' }, f.country)), h('td', { class: 'small' }, formatLabel(f.format)), h('td', { class: 'small mono' }, f.opened ? `${f.opened}${f.closed ? `–${f.closed}` : '–'}` : (f.status === 'announced' ? 'announced' : '')), h('td', { class: 'small' }, f.structure || ''), h('td', { class: 'small' }, f.outcome || f.notes || '')))));
  main.append(h('div', { class: 'card', style: { marginBottom: '16px' } }, h('div', { class: 'card-head' }, h('h3', {}, 'Open, announced, recurring')), tbl(open)), h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, 'Closed, exited, never opened')), tbl(closed)));
}

// ---------- Weekly review
async function viewReview(main) {
  const d = await api('/api/dashboard');
  const active = state.leads.filter(l => l.status === 'active');
  const week = Date.now() - 7 * 86400000;
  const moved = active.filter(l => Date.parse(l.updated_at) > week);
  const hot = active.filter(l => l.temperature === 'hot').sort((a, b) => b.priority - a.priority);
  const tier1 = active.filter(l => l.tier === 1).sort((a, b) => b.priority - a.priority);
  const rotting = active.filter(l => l.score.rotten).sort((a, b) => b.score.idleDays - a.score.idleDays);
  const unreg = active.filter(l => ['A', 'B'].includes(l.grade[0]) && l.stage !== 'identified' && !l.registered);
  const deep = [...new Set([...rotting.slice(0, 2), ...active.filter(l => !l.next_action).slice(0, 2), ...tier1.slice(0, 2)])].slice(0, 5);
  main.append(topbar('Weekly review', `Week ending ${fmt.date(new Date())}. Thirty minutes, fixed agenda. Print it for the Monday call.`, h('button', { class: 'btn', onclick: () => window.print() }, 'Print'), h('a', { class: 'btn', href: '/api/export/pipeline.csv' }, 'CSV')));
  const block = (title, rows, extra) => h('div', { class: 'card', style: { marginBottom: '16px' } }, h('div', { class: 'card-head' }, h('h3', {}, title), h('span', { class: 'pill' }, rows.length)), rows.length ? h('table', { class: 'table' }, h('tbody', {}, rows.map(l => leadRow(l, extra(l))))) : h('div', { class: 'empty small' }, 'Nothing.'));
  main.append(
    h('div', { class: 'grid cols-4', style: { marginBottom: '16px' } }, stat('Active', active.length, 'opportunities'), stat('Tier 1', tier1.length, 'bespoke pursuit'), stat('Moved this week', moved.length, 'touched in 7 days'), stat('Weighted HI fee', fmt.money(d.totals.weighted) || '$0', 'expected fee × probability')),
    block('1. Deep dives (auto-picked: rotting, no next step, Tier 1)', deep, l => l.score.rotten ? `${l.score.idleDays}d without inbound` : (l.next_action || h('span', { class: 'pill warn' }, 'no next action'))),
    block('2. Hot: they are engaging', hot, l => l.next_action ? `${l.next_action}${l.next_action_due ? ` · ${fmt.date(l.next_action_due)}` : ''}` : h('span', { class: 'pill warn' }, 'no next action')),
    block('3. Commission risk: A/B fit past Identified and not registered with Penrod', unreg, () => h('span', { class: 'pill bad' }, 'register now')),
    block('4. Rotting', rotting, l => `${l.score.idleDays}d idle · limit ${l.score.heat.rotDays}d`),
    block('5. Moved this week', moved, l => fmt.ago(l.updated_at)),
  );
}

// ---------- Playbook
function viewPlaybook(main) {
  const card = state.config.scorecard, heat = state.config.heat, eco = state.config.economics;
  main.append(topbar('Playbook', 'How a lead is scored, what kills it, what each stage demands, and how HI gets paid.'));
  main.append(h('div', { class: 'grid cols-2' },
    h('div', {},
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('h2', {}, 'Knock-outs'), h('p', { class: 'muted small' }, 'Fail any one and the site is cold whatever else it scores. Fixable (a written fix the counterparty must agree to) caps it at warm. Unverified caps the fit at B and blocks Qualified. Each one is a Nikki Beach property that died of it.'), card.knockouts.map(k => h('div', { class: 'ko-card' }, h('b', {}, k.label), h('div', { class: 'small' }, k.test), h('div', { class: 'small muted' }, 'Precedent: ', k.precedent)))),
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('h2', {}, 'Scorecard (composite 0–100)'), h('p', { class: 'muted small' }, `Sixteen criteria, each 0–5, in three groups: brand fit (50), deal readiness (35), relationship (15). The fit letter comes from brand fit + deal readiness: A ≥ ${card.fit_grades.A}%, B ≥ ${card.fit_grades.B}%, else C. HOT needs every knock-out passed, composite ≥ ${card.temperature.hot.composite_min}, heat ≥ ${card.temperature.hot.heat_min} and a reply from the counterparty. Untouched ${card.temperature.decay.drop_band_after_days} days drops a band; ${card.temperature.decay.cold_after_days} days is cold; ${card.temperature.decay.dead_after_days_early_stage} days at an early stage is dead. Calibrated against the record: every survivor lands hot or warm, every casualty cold or knocked out.`),
        Object.entries(card.groups).map(([gk, g]) => h('div', { class: 'section' }, h('h3', {}, g.label, h('span', { class: 'mono muted' }, `${g.max} pts`)),
          card.criteria.filter(c => c.group === gk).map(c => h('div', { class: 'crit' }, h('div', {}, h('div', { class: 'l' }, c.label), h('div', { class: 'small muted' }, c.why || '')), h('div', { class: 'w' }, `${c.weight}`), h('div', { class: 'r' }, Object.entries(c.rubric || {}).sort((a, b) => b[0] - a[0]).map(([k, v]) => h('div', {}, h('b', {}, `${k}: `), v)))))))),
      h('div', { class: 'card pad' }, h('h2', {}, 'HI economics and registration'), h('p', { class: 'small' }, `Expected fee per deal = ${fmt.money(eco.closing_fee_usd)} closing fee + ${eco.trailing_pct_of_gross * 100}% of property gross revenue for ${eco.trailing_months} months. Weighted pipeline = expected fee × stage probability. Registration protection runs ${eco.protection_months} months from submission, renewable in ${eco.protection_renewal_months}-month increments on evidence of activity, with a ${eco.tail_months}-month tail. A lead with fit A or B cannot leave Researched until it is registered or a reason is recorded.`), h('p', { class: 'small muted' }, eco.note)),
    ),
    h('div', {},
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('h2', {}, 'Heat (0–100)'), h('p', { class: 'muted small' }, `Engagement with a ${heat.half_life_days}-day half-life. Their reply warms a lead; our email barely does (outbound capped at ${heat.outbound_cap}). Hot ≥ ${card.heat_bands.hot}, warm ≥ ${card.heat_bands.warm}, cooling ≥ ${card.heat_bands.cooling}. A scheduled next action suspends rotting; only inbound resets it.`),
        h('table', { class: 'table' }, h('tbody', {}, Object.entries(heat.events).filter(([, e]) => e.points > 0).sort((a, b) => b[1].points - a[1].points).map(([k, e]) => h('tr', { style: { cursor: 'default' } }, h('td', {}, e.label), h('td', { class: 'small muted' }, e.direction), h('td', { class: 'mono', style: { textAlign: 'right' } }, `+${e.points}`)))))),
      h('div', { class: 'card pad' }, h('h2', {}, 'Stages and gates'), h('p', { class: 'muted small' }, 'A lead advances on what the counterparty did. The gate is a checkbox on the lead; the board refuses to move a card past an unticked gate unless you override. Nothing passes Qualified with a red qualification light; IC approval allows at most two yellows.'),
        state.config.stages.map(s => h('div', { class: 'section' }, h('h3', {}, s.label, h('span', { class: 'mono muted' }, `${Math.round(s.probability * 100)}% · rots after ${heat.rot_days[s.key] ?? 30}d`)), h('dl', { class: 'kv' }, h('dt', {}, 'Enter when'), h('dd', {}, s.entry), h('dt', {}, 'Gate to leave'), h('dd', {}, s.gate), h('dt', {}, 'Default next action'), h('dd', {}, s.next))))),
    ),
  ));
}

// ---------- Lead detail
// Property photos from the Monday Images column (Austin 9/30): small carousel above the map, click for a big flip-through.
function photoCard(lead) {
  const imgs = (lead.monday?.images || []).map(apiUrl);
  const card = h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, imgs.length > 1 ? `Images · ${imgs.length}` : 'Images'));
  if (!imgs.length) { card.append(h('div', { class: 'small muted' }, 'No photos yet. Upload them under Documents.')); return card; }
  let i = 0;
  imgs.forEach(src => { const p = new Image(); p.decoding = 'async'; p.src = src; });   // warm every photo so the arrows are instant
  const img = h('img', { src: imgs[0], alt: lead.name, style: { width: '100%', height: '200px', objectFit: 'cover', display: 'block', cursor: 'zoom-in' }, onclick: () => lightbox(imgs, i, lead.name) });
  const count = h('div', { class: 'photo-count' }, `1 / ${imgs.length}`);
  const go = (d) => { i = (i + d + imgs.length) % imgs.length; img.src = imgs[i]; count.textContent = `${i + 1} / ${imgs.length}`; };
  card.append(h('div', { class: 'photo-box' }, img,
    imgs.length > 1 ? [h('button', { class: 'photo-arrow left', 'data-keep': '1', 'aria-label': 'Previous photo', onclick: () => go(-1) }, '‹'), h('button', { class: 'photo-arrow right', 'data-keep': '1', 'aria-label': 'Next photo', onclick: () => go(1) }, '›'), count] : null));
  return card;
}
function lightbox(imgs, start, title) {
  let i = start;
  const img = h('img', { src: imgs[i], alt: title });
  const count = h('div', { class: 'lb-count' }, `${i + 1} / ${imgs.length}`);
  const go = (d) => { i = (i + d + imgs.length) % imgs.length; img.src = imgs[i]; count.textContent = `${i + 1} / ${imgs.length}`; };
  const close = () => { lb.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); };
  const lb = h('div', { class: 'lightbox', onclick: (e) => { if (e.target === lb) close(); } }, img,
    h('button', { class: 'lb-close', 'aria-label': 'Close', onclick: close }, '×'),
    imgs.length > 1 ? [h('button', { class: 'lb-arrow left', 'aria-label': 'Previous photo', onclick: () => go(-1) }, '‹'), h('button', { class: 'lb-arrow right', 'aria-label': 'Next photo', onclick: () => go(1) }, '›'), count] : null);
  document.addEventListener('keydown', key);
  document.body.append(lb);
}
// Client documents on every property page (Peter 10/1): view, download, upload more. 10/27: upload, rename and remove need no Edit lead lock.
const DOC_KINDS = [['teaser', 'Teaser / IM'], ['nda', 'NDA'], ['loi', 'LOI / term sheet'], ['hma_draft', 'HMA draft'], ['feasibility', 'Feasibility / market study'], ['site_plan', 'Site plan / survey'], ['photos', 'Photos / drone'], ['title', 'Title / tenure'], ['licence', 'Licences'], ['ic_memo', 'IC memo'], ['other', 'Other']];
function docActions(d) {
  if (!d.url) return [];
  const uploaded = d.url.startsWith('/api/uploads/');
  return [h('a', { class: 'btn sm', href: d.url, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, uploaded ? 'View' : 'Open'),
    uploaded ? h('a', { class: 'btn sm', href: `${d.url}?download=1`, download: d.title, onclick: (e) => e.stopPropagation() }, 'Download') : null];
}
function uploadDoc(lead, kind, reload) {
  const file = h('input', { type: 'file', multiple: true, 'data-keep': '1', style: { display: 'none' }, onchange: async (e) => {
    const files = [...e.target.files]; if (!files.length) return;
    try {
      for (const f of files) { const r = await fetch(`/api/leads/${lead.id}/documents/upload?filename=${encodeURIComponent(f.name)}&kind=${kind()}`, { method: 'PUT', body: f }); if (!r.ok) throw new Error(`Upload failed: ${f.name}`); }
      toast(files.length > 1 ? `Uploaded ${files.length} documents` : 'Uploaded'); reload();
    } catch (err) { toast(err.message, true); }
  } });
  return file;
}
// 10/27 Peter: rename and remove a document right on the property page, no Edit lead lock needed.
function docEdits(lead, d, reload) {
  return [h('button', { class: 'btn sm ghost', 'data-keep': '1', onclick: async (e) => { e.stopPropagation(); const t = prompt('Rename document', d.title); if (!t || t.trim() === d.title) return;
      try { await api(`/api/leads/${lead.id}/documents/${d.id}`, { method: 'PATCH', body: { title: t.trim() } }); toast('Renamed'); reload(); } catch (err) { toast(err.message, true); } } }, 'Rename'),
    h('button', { class: 'btn sm ghost danger', 'data-keep': '1', onclick: async (e) => { e.stopPropagation(); if (!confirm(`Remove "${d.title}" from this property?`)) return;
      try { await api(`/api/leads/${lead.id}/documents/${d.id}`, { method: 'DELETE' }); toast('Removed'); reload(); } catch (err) { toast(err.message, true); } } }, 'Remove')];
}
function docsCard(lead, reload) {
  const file = uploadDoc(lead, () => 'other', reload);
  const card = h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, lead.documents.length ? `Documents · ${lead.documents.length}` : 'Documents'));
  if (lead.documents.length) card.append(...lead.documents.map(d => h('div', { class: 'doc-row' },
    h('div', { class: 'doc-name' }, h('div', { class: 'lead-name', title: d.title }, d.title), h('div', { class: 'small muted' }, `${fmt.title(d.kind)}${d.size ? ` · ${(d.size / 1e6).toFixed(1)} MB` : ''} · ${fmt.date(d.at)}`)),
    h('div', { class: 'btn-row' }, docActions(d), docEdits(lead, d, reload)))));
  else card.append(h('div', { class: 'small muted' }, 'No documents yet.'));
  card.append(h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn sm', 'data-keep': '1', onclick: () => file.click() }, 'Upload documents'), file));
  return card;
}
// ---------- Destination profiles (Peter 10/27): season, visitor volume split from cruise/day traffic, wealth rating, all sourced.
function destFor(l) {
  if (!l || !state.destinations) return null;
  const key = `${l.country || ''}|${l.city || ''}`;
  return state.destinations.find(d => (d.members || []).includes(key)) || null;
}
const fmtCount = (n) => n == null ? null : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const hnwDots = (r) => r ? '●'.repeat(r) + '○'.repeat(5 - r) : '';
function destSeason(d) {
  return [d.peak_months && `Peak ${d.peak_months}`, d.shoulder_months && `shoulder ${d.shoulder_months}`, d.closed_or_dead_months && `quiet ${d.closed_or_dead_months}`].filter(Boolean).join(', ') || (d.year_round ? 'Year-round' : null);
}
function destVisitors(d) {
  const a = fmtCount(d.stayover_visitors_annual), b = fmtCount(d.cruise_or_day_visitors_annual);
  const parts = [a && `${a} overnight`, b && `${b} cruise/day`].filter(Boolean);
  return parts.length ? `${parts.join(' · ')}${d.data_year ? ` (${d.data_year})` : ''}` : null;
}
function destPopupHtml(d) {
  if (!d) return '';
  const rows = [
    `<b>${escapeHtml(d.destination)}</b>${d.hnw_rating ? ` <span title="High-net-worth rating, 1 to 5" style="color:#2f8596;letter-spacing:1px">${hnwDots(d.hnw_rating)}</span>` : ''}`,
    destSeason(d) && escapeHtml(destSeason(d)),
    destVisitors(d) && escapeHtml(destVisitors(d)),
    d.hnw_reason && `<i>${escapeHtml(d.hnw_reason)}</i>`];
  return `<div style="margin-top:8px;padding-top:8px;border-top:1px solid #e5e5e5;font-size:12px;line-height:1.45">${rows.filter(Boolean).join('<br>')}</div>`;
}
// 11/1 Peter: a People box on the right of the property page. Pick someone already in People or type a new name.
function peopleCard(lead, reload) {
  const label = (c) => c.org_name ? `${c.name} (${c.org_name})` : c.name;
  const pick = h('input', { class: 'input', 'data-keep': '1', list: `pc-${lead.id}`, placeholder: 'Add a person: type a name', style: { flex: 1, minWidth: '120px' } });
  const add = async () => {
    const v = pick.value.trim(); if (!v) return;
    try {
      if (!state.contacts) state.contacts = await api('/api/contacts');
      const c = state.contacts.find(c => label(c).toLowerCase() === v.toLowerCase() || c.name.toLowerCase() === v.toLowerCase());
      if (c) { await api(`/api/leads/${lead.id}/contacts`, { method: 'POST', body: { contact_id: c.id } }); toast('Added'); reload(); return; }
      // 11/16 Peter: someone new gets a short form so their email and phone come in with them (then Email works from the pop-up)
      const f = (ph, val = '', type = 'text') => h('input', { class: 'input', type, placeholder: ph, value: val, 'data-keep': '1' });
      const nm = f('Full name', v), em = f('Email', '', 'email'), ph = f('Phone', '', 'tel'), ti = f('Position / company');
      const fld = (lbl, el) => h('div', { class: 'field' }, h('label', {}, lbl), el);
      modal(`New person for ${lead.name}`, 'They are added to People and linked to this property.', h('div', {}, fld('Name', nm), fld('Email', em), fld('Phone', ph), fld('Position / company', ti)), (close) => [
        h('button', { class: 'btn primary', 'data-keep': '1', onclick: async () => {
          const name = nm.value.trim(); if (!name) { nm.focus(); return toast('Add a name', true); }
          try {
            const nc = await api('/api/contacts', { method: 'POST', body: { name, email: em.value.trim() || null, phone: ph.value.trim() || null, title: ti.value.trim() || null } });
            await api(`/api/leads/${lead.id}/contacts`, { method: 'POST', body: { contact_id: nc.id } });
            state.contacts = await api('/api/contacts'); close(); toast('Added'); reload();
          } catch (err) { toast(err.message, true); }
        } }, 'Add person')]);
      setTimeout(() => em.focus(), 50);
      return;
    } catch (err) { toast(err.message, true); }
  };
  pick.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  const card = h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, lead.contacts.length + lead.orgs.length ? `People · ${lead.contacts.length + lead.orgs.length}` : 'People'));
  for (const c of lead.contacts) card.append(h('div', { class: 'doc-row' },
    h('div', { class: 'doc-name' }, h('div', { class: 'lead-name' }, c.name), h('div', { class: 'small muted' }, [c.title, c.org_name].filter(Boolean).join(' · ')),
      h('div', { class: 'small' }, c.phone ? h('a', { href: `tel:${c.phone}` }, c.phone) : null, c.phone && c.email ? ' · ' : '', c.email ? h('a', { href: `mailto:${c.email}` }, c.email) : null)),
    h('button', { class: 'btn sm ghost danger', 'data-keep': '1', title: 'Remove from this property', onclick: async () => { if (!confirm(`Remove ${c.name} from this property? They stay in People.`)) return; await api(`/api/leads/${lead.id}/contacts/${c.id}`, { method: 'DELETE' }); reload(); } }, 'Remove')));
  for (const o of lead.orgs) card.append(h('div', { class: 'doc-row' }, h('div', { class: 'doc-name' }, h('div', { class: 'lead-name' }, o.name), h('div', { class: 'small muted' }, [fmt.title(o.role), o.kind ? fmt.title(o.kind) : ''].filter(Boolean).join(' · ')))));
  if (!lead.contacts.length && !lead.orgs.length) card.append(h('div', { class: 'small muted' }, 'Nobody linked yet.'));
  card.append(h('div', { class: 'row', style: { gap: '6px', marginTop: '10px' } }, pick, h('datalist', { id: `pc-${lead.id}` }, (state.contacts || []).map(c => h('option', { value: label(c) }))), h('button', { class: 'btn sm', 'data-keep': '1', onclick: add }, 'Add')));
  return card;
}
function destCard(lead) {
  const d = destFor(lead);
  const card = h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'Destination'));
  if (!d) { card.append(h('div', { class: 'small muted' }, 'No destination profile for this location yet.')); return card; }
  const line = (label, val) => val ? h('div', { class: 'group-row', style: { gridTemplateColumns: '110px 1fr' } }, h('span', { class: 'small muted' }, label), h('span', { class: 'small' }, val)) : null;
  card.append(...[h('div', { class: 'lead-name', style: { marginBottom: '6px' } }, d.destination, d.hnw_rating ? h('span', { title: 'High-net-worth rating, 1 to 5', style: { marginLeft: '8px', color: '#2f8596', letterSpacing: '1px' } }, hnwDots(d.hnw_rating)) : null),
    line('Season', destSeason(d)),
    line('Visitors', destVisitors(d)),
    line('Figures cover', d.scope),
    line('Avg stay', d.avg_stay_nights ? `${d.avg_stay_nights} nights` : null),
    line('Avg spend', d.avg_spend_per_visitor_usd ? `$${Math.round(d.avg_spend_per_visitor_usd).toLocaleString()} per visitor` : null),
    line('Luxury hotels', d.five_star_or_luxury_hotel_count != null ? String(d.five_star_or_luxury_hotel_count) : null),
    line('Yachts', d.superyacht_or_marina_note), line('Private jets', d.private_jet_note), line('Second homes', d.uhnw_second_home_note),
    d.hnw_reason ? h('div', { class: 'small', style: { marginTop: '8px', fontStyle: 'italic' } }, d.hnw_reason) : null,
    (d.sources || []).length ? h('div', { class: 'small muted', style: { marginTop: '8px' } }, 'Sources: ', ...d.sources.flatMap((x, i) => [i ? ' · ' : '', x.url ? h('a', { href: x.url, target: '_blank', rel: 'noopener' }, `${x.label}${x.year ? ` (${x.year})` : ''}`) : `${x.label}${x.year ? ` (${x.year})` : ''}`])) : null].filter(Boolean));
  return card;
}
// Small location map on the lead page (Austin 9/30). Pin comes from Peter's Monday Address column.
function miniMap(lead) {
  const card = h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'Location'));
  if (!lead.lat || !lead.lng || typeof L === 'undefined') { card.append(h('div', { class: 'small muted' }, lead.address ? `No map pin yet for ${lead.address}` : 'No address yet. Add it with Edit lead.')); return card; }
  const el = h('div', { style: { height: '200px', borderRadius: '10px', overflow: 'hidden' } });
  card.append(el, lead.address ? h('div', { class: 'small muted', style: { marginTop: '8px' } }, h('a', { href: `https://www.google.com/maps/search/?api=1&query=${lead.lat},${lead.lng}`, target: '_blank' }, lead.address)) : null);
  setTimeout(() => {
    const map = L.map(el, { zoomControl: false, attributionControl: false }).setView([lead.lat, lead.lng], 15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
    L.marker([lead.lat, lead.lng], { icon: L.divIcon({ className: '', html: `<div class="marker ${lead.temperature}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] }) }).addTo(map);
    map.invalidateSize();
  }, 60);
  return card;
}

async function viewLead(main, id, tab) {
  let lead;
  try { lead = await api(`/api/leads/${id}`); } catch { main.append(h('div', { class: 'empty' }, 'Lead not found.')); return; }
  const reload = () => { const y = window.scrollY; main.replaceChildren(); viewLead(main, id, tab).then(() => window.scrollTo(0, y)); };
  const save = async (patch, quiet = false) => {
    try { lead = await api(`/api/leads/${id}`, { method: 'PATCH', body: patch }); await refreshLeads(); if (!quiet) toast('Saved'); return lead; }
    catch (e) { if (e.status === 409 && e.data?.missing) gateModal(lead, patch.stage, e.data); else toast(e.message, true); throw e; }
  };
  const st = stageObj(lead.stage);
  const head = h('div', { class: 'detail-head' }, ring(lead, true), h('div', { style: { flex: 1 } },
    h('div', { class: 'eyebrow' }, `${lead.ref} · ${formatLabel(lead.format)} · ${[lead.city, lead.country].filter(Boolean).join(', ')} · Tier ${lead.tier}`),
    editableTitle('h1', lead),
    suitablePicker(lead),
    h('div', { class: 'meta' }, gradeChip(lead), tempPicker(lead, () => reload()), h('span', { class: 'pill' }, `${stageLabel(lead.stage)} · ${lead.days_in_stage}d`), lead.registered ? h('span', { class: 'pill ok' }, `Registered ${fmt.date(lead.registered_at)}`)  : null, lead.status !== 'active' ? h('span', { class: 'pill bad' }, lead.status) : null, lead.score.knockouts.map(k => h('span', { class: 'pill bad', title: k.precedent }, `KO: ${k.label}`)), lead.score.fit.unknown_knockouts.length ? h('span', { class: 'pill warn', title: lead.score.fit.unknown_knockouts.map(k => k.label).join('; ') }, `${lead.score.fit.unknown_knockouts.length} knock-outs unverified`) : null, lead.score.rotten ? h('span', { class: 'pill bad' }, `rotting: ${lead.score.idleDays}d without inbound`) : null,
      h('button', { class: 'btn sm', 'data-keep': '1', onclick: () => { document.body.append(onePager(lead)); window.print(); setTimeout(() => $('.onepager')?.remove(), 500); } }, 'Download report'),
      h('button', { class: `btn sm${lead.handed_off_at ? '' : ' primary'}`, 'data-keep': '1', title: lead.handed_off_at ? 'Bring this property back into play' : 'Nikki Beach takes it from here; the page greys out', onclick: async () => {
        if (lead.handed_off_at) { await save({ handed_off_at: null, handed_off_to: null, touch: false }, true); return render(); }
        // 9/30 Austin: centred pop-up asking who it is handed off to, then Done
        const who = h('input', { placeholder: 'Name or company', value: '' });
        modal(`Hand off ${lead.name}`, 'Who is this being handed off to?', h('div', { class: 'field' }, h('label', {}, 'Handed off to'), who), (close) => [
          h('button', { class: 'btn primary', onclick: async () => {
            const name = who.value.trim(); if (!name) { who.focus(); return toast('Type who it is handed off to', true); }
            await save({ handed_off_at: new Date().toISOString(), handed_off_to: name, declined_at: null, touch: false }, true); close(); render();
          } }, 'Done')]);
        who.addEventListener('keydown', (e) => { if (e.key === 'Enter') who.closest('.modal').querySelector('.btn.primary').click(); });
      } }, lead.handed_off_at ? 'Undo handoff' : 'Handoff'),
      isInactive(lead) ? h('button', { class: 'btn sm primary', 'data-keep': '1', title: 'Bring this property back into play', onclick: () => reactivateLead(lead, () => render()) }, 'Reactivate')
        : h('button', { class: 'btn sm decline', 'data-keep': '1', title: 'Pass on this property; it moves to Declined by us', onclick: () => declineLead(lead, () => render()) }, 'Decline'),
      h('button', { class: 'btn sm ghost danger', 'data-keep': '1', title: 'Remove this lead from the database', onclick: () => deleteLead(lead, () => navigate('/')) }, 'Delete')),
  ), h('div', { class: 'btn-row' },
    h('select', { class: 'input', style: { width: 'auto', borderRadius: '999px' }, onchange: (e) => moveStage(lead, e.target.value) }, state.config.stages.map(s => h('option', { value: s.key, selected: s.key === lead.stage }, s.label))),
    h('button', { class: 'btn ghost', onclick: () => statusModal(lead, save) }, lead.status === 'active' ? 'Park / lose / win' : 'Reactivate'),
  ));
  const tabs = [['overview', 'Overview'], ['score', 'Scorecard'], ['checklist', 'Winner / loser'], ['sitepack', 'Site pack'], ['people', `People (${lead.contacts.length + lead.orgs.length})`], ['activity', `To do & activity (${((lead.checklist || {}).tasks || []).filter(t => !t.done).length} open)`], ['documents', `Documents (${lead.documents.length})`], ['terms', 'Terms'], ['destination', 'About Destination']];   // 11/1 Peter: destination moved out of the side column into its own tab, last
  const tabsEl = h('div', { class: 'tabs' }, tabs.map(([k, l]) => h('button', { class: k === tab ? 'active' : '', onclick: () => navigate(`/lead/${id}/${k}`) }, l)));
  // 10/14 Austin: a site we found ourselves gets checked against Nikki Beach's own pipeline (exact/address/site pins within 400 m)
  if (!lead.airtable && lead.lat && lead.lng) {
    const km = (a, b) => { const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
    const seen = state.leads.filter(o => o.airtable && !o.monday && o.lat && o.lng && o.geo_precision !== 'city' && km(lead, o) < 0.4);
    if (seen.length) setTimeout(() => main.querySelector('.detail-head')?.after(h('div', { class: 'handoff-banner declined' }, 'Nikki Beach already has this area in their own CRM: ',
      seen.map((o, i) => [i ? ' · ' : '', h('a', { href: `#/lead/${o.id}` }, o.name), ` (${o.airtable.status === 'DECLINED' ? 'declined' : nbTitle(o.airtable.status)}, ${Math.round(km(lead, o) * 1000)} m away)`]))), 0);
  }
  if (NB_RED.has(lead.airtable?.status)) setTimeout(() => main.querySelector('.detail-head')?.after(h('div', { class: 'handoff-banner declined' }, `${lead.airtable.status === 'DECLINED' ? 'Declined by Nikki Beach' : nbTitle(lead.airtable.status)} in their own Airtable CRM. Check with Peter before spending time here.`)), 0);
  if (lead.handed_off_at) setTimeout(() => { main.classList.add('handed-off'); main.querySelector('.detail-head')?.after(h('div', { class: 'handoff-banner' }, `Handed off to ${lead.handed_off_to || 'Nikki Beach'} on ${fmt.date(lead.handed_off_at)}.`)); }, 0);
  else if (lead.declined_at) setTimeout(() => { main.classList.add('handed-off'); main.querySelector('.detail-head')?.after(h('div', { class: 'handoff-banner declined' }, `Declined on ${fmt.date(lead.declined_at)}.${lead.decline_reason ? ' Why: ' + lead.decline_reason : ' This property was passed on and is no longer being pursued.'}`)); }, 0);
  const body = h('div', {});
  const gateBox = h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'Gate to leave this stage'),
    h('label', { class: 'gate-row' }, h('input', { type: 'checkbox', checked: !!lead.gates[lead.stage], onchange: (e) => save({ gates: { ...lead.gates, [lead.stage]: e.target.checked }, touch: false }) }), h('span', {}, st?.gate || '')),
    h('div', { class: 'small muted', style: { marginTop: '8px' } }, 'Default next action: ', st?.next || ''));
  const side = h('div', { class: 'side' },
    // 11/1 Peter: the Airtable box on the property page is gone; the pop-up still shows their fields
    photoCard(lead),
    miniMap(lead),
    peopleCard(lead, reload),   // 11/1 Peter: people on the right-hand side
    docsCard(lead, reload),
    gateBox,
    h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'Score'),
      h('div', { class: 'group-row' }, h('span', {}, 'Composite'), h('div', { class: 'bar' }, h('i', { style: { width: `${lead.composite}%`, background: gradeColor[lead.grade[0]] } })), h('span', { class: 'mono', style: { textAlign: 'right' } }, Math.round(lead.composite))),
      h('div', { class: 'group-row' }, h('span', {}, 'Heat'), h('div', { class: 'bar' }, h('i', { style: { width: `${lead.heat_score}%`, background: tempColor[lead.temperature] } })), h('span', { class: 'mono', style: { textAlign: 'right' } }, Math.round(lead.heat_score))),
      h('div', { class: 'small muted', style: { marginTop: '6px' } }, `${fmt.title(lead.temperature)}: ${lead.temperature_reason}. ${lead.rank ? `Rank ${lead.rank}, Tier ${lead.tier}.` : ''} ${lead.score.answered}/${state.config.scorecard.criteria.filter(c => !c.computed).length} criteria scored.`),
      h('div', { style: { marginTop: '10px' } }, Object.entries(lead.score.groups).map(([g, v]) => h('div', { class: 'group-row' }, h('span', { class: 'small' }, state.config.scorecard.groups[g]?.label || g), h('div', { class: 'bar' }, h('i', { style: { width: `${v}%` } })), h('span', { class: 'mono small', style: { textAlign: 'right' } }, Math.round(v)))))),
    h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'HI economics'), h('dl', { class: 'kv' }, h('dt', {}, 'Expected fee'), h('dd', {}, fmt.money(lead.expected_fee_usd_calc)), h('dt', {}, 'Weighted'), h('dd', {}, `${fmt.money(lead.weighted_fee_usd)} at ${Math.round((st?.probability ?? 0) * 100)}%`), h('dt', {}, 'Gross revenue'), h('dd', {}, fmt.money(lead.est_revenue_usd) || h('span', { class: 'muted' }, 'set in Overview')))),
    h('div', { class: 'card pad' }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, 'Market'), lead.region && state.config.markets[lead.region] ? h('div', {}, h('div', { class: 'lead-name' }, regionLabel(lead.region)), h('div', { class: 'fitbar', style: { margin: '6px 0' } }, [1, 2, 3, 4, 5].map(i => h('i', { class: i <= (state.config.markets[lead.region].fit ?? 0) ? 'on' : '' }))), h('div', { class: 'small muted' }, state.config.markets[lead.region].why)) : h('div', { class: 'small muted' }, 'Assign a market in Overview to pull in the fit suggestion.')),
  );
  // 10/8 Peter: the lead's tasks in their own box on the lead page. 'side' = top of the right column (default), 'top' = full-width strip above the tabs, 'tab' = To do tab only.
  const taskPos = (() => { try { return localStorage.getItem('nb_taskpos') || 'side'; } catch { return 'side'; } })();
  if (taskPos === 'side') side.prepend(todoCard(lead, save, { openOnly: true }));
  main.append(head, ...(taskPos === 'top' ? [todoCard(lead, save, { openOnly: true })] : []), tabsEl, h('div', { class: 'detail' }, body, side));

  if (tab === 'overview') body.append(leadForm(lead, save));
  else if (tab === 'score') body.append(scoreTab(lead, save));
  else if (tab === 'checklist') body.append(checklistTab(lead, save));
  else if (tab === 'sitepack') body.append(sitepackTab(lead, save));
  else if (tab === 'people') body.append(peopleTab(lead, save, reload));
  else if (tab === 'activity') body.append(activityTab(lead, reload, save));
  else if (tab === 'documents') body.append(documentsTab(lead, reload));
  else if (tab === 'terms') body.append(termsTab(lead, save));
  else if (tab === 'destination') body.append(destCard(lead) || h('div', { class: 'card pad small muted' }, 'No destination profile for this location yet.'));
}
const REG_EVENTS = [['acknowledged', 'Penrod acknowledged'], ['disputed', 'Disputed by Penrod'], ['renewed', 'Renewed (+12 months on evidence of activity)'], ['converted', 'Converted (agreement signed)'], ['commission', 'Commission event (closing fee / trailing)'], ['released', 'Released'], ['expired', 'Expired'], ['note', 'Note']];
function registrationTab(lead, reload) {
  const f = { event: 'acknowledged', reference: '', evidence_url: '', amount_usd: '', notes: '', at: today() };
  const composer = lead.registered ? h('div', { class: 'card pad composer' }, h('div', { class: 'row' },
    h('select', { class: 'input', style: { width: 'auto' }, onchange: (e) => f.event = e.target.value }, REG_EVENTS.map(([v, l]) => h('option', { value: v }, l))),
    h('input', { class: 'input', type: 'date', value: f.at, style: { width: 'auto' }, onchange: (e) => f.at = e.target.value }),
    h('input', { class: 'input', placeholder: 'reference (email subject, statement no.)', style: { flex: 1 }, onchange: (e) => f.reference = e.target.value })),
    h('div', { class: 'row' }, h('input', { class: 'input', placeholder: 'evidence link (the email or PDF)', style: { flex: 2 }, onchange: (e) => f.evidence_url = e.target.value }), h('input', { class: 'input', type: 'number', placeholder: 'USD (commission events)', style: { width: '180px' }, onchange: (e) => f.amount_usd = e.target.value })),
    h('div', { class: 'row' }, h('input', { class: 'input', placeholder: 'notes', style: { flex: 1 }, onchange: (e) => f.notes = e.target.value }), h('button', { class: 'btn primary', onclick: async () => { await api(`/api/leads/${lead.id}/registrations`, { method: 'POST', body: f }); toast('Logged'); reload(); } }, 'Append to ledger')))
    : h('div', { class: 'card pad' }, h('h3', {}, 'Not registered'), h('p', { class: 'small muted' }, 'Registration is the evidence chain HI is paid on. Register before Nikki Beach hears the name from anyone else.'), h('button', { class: 'btn hot', onclick: () => registerModal(lead) }, 'Register deal with Nikki Beach'));
  const gates = Object.entries(lead.gates).filter(([k, v]) => v === true);
  return h('div', {}, composer,
    h('div', { class: 'card', style: { marginTop: '16px' } }, h('div', { class: 'card-head' }, h('h3', {}, 'Ledger (append-only)'), h('div', { class: 'btn-row' }, lead.protection_expires_at ? h('span', { class: `pill ${Date.parse(lead.protection_expires_at) - Date.now() < 60 * 86400000 ? 'bad' : 'ok'}` }, `protection to ${fmt.date(lead.protection_expires_at)}`) : null, h('button', { class: 'btn sm', onclick: () => { document.body.append(procuringPack(lead)); window.print(); setTimeout(() => $('.onepager')?.remove(), 500); } }, 'Procuring-cause pack'))),
      lead.registrations.length ? h('table', { class: 'table' }, h('tbody', {}, lead.registrations.map(r => h('tr', { style: { cursor: 'default' } }, h('td', {}, h('div', { class: 'lead-name' }, fmt.title(r.event)), h('div', { class: 'lead-loc' }, [r.submitted_to, r.via, r.reference, r.counterparties].filter(Boolean).join(' · '))), h('td', { class: 'small' }, r.notes || '', r.amount_usd ? h('div', { class: 'mono' }, `$${Number(r.amount_usd).toLocaleString()}`) : null, r.protection_expires_at ? h('div', { class: 'small muted' }, `protection to ${fmt.date(r.protection_expires_at)}`) : null), h('td', { class: 'small muted', style: { textAlign: 'right', whiteSpace: 'nowrap' } }, `${fmt.dt(r.at)}`, h('div', {}, r.by_user || ''), r.evidence_url ? h('a', { href: r.evidence_url, target: '_blank' }, 'evidence') : null))))) : h('div', { class: 'empty small' }, 'No registration events yet.')),
    h('div', { class: 'card pad', style: { marginTop: '16px' } }, h('h3', {}, 'Gates ticked (counterparty actions)'), gates.length ? h('ul', { class: 'small' }, gates.map(([k]) => h('li', {}, `${stageLabel(k)}: ${stageObj(k)?.gate || ''}`))) : h('div', { class: 'small muted' }, 'None yet. Gates are ticked on the lead as the counterparty acts.')));
}
function procuringPack(lead) {
  return h('div', { class: 'onepager' },
    h('div', { class: 'eyebrow' }, `Higney International · Procuring-cause pack · ${lead.ref} · generated ${fmt.dt(new Date())} by ${state.user}`),
    h('h1', {}, lead.name), h('p', {}, `${formatLabel(lead.format)} · ${[lead.city, lead.country].filter(Boolean).join(', ')} · stage ${stageLabel(lead.stage)} · created ${fmt.date(lead.created_at)} by ${lead.created_by || ''}`),
    h('h3', {}, 'Counterparties'), h('ul', {}, lead.orgs.map(o => h('li', {}, `${o.name}: ${fmt.title(o.role)} (${o.confidence})${o.source_url ? ` · ${o.source_url}` : ''}`)), lead.contacts.map(c => h('li', {}, `${c.name}${c.title ? `, ${c.title}` : ''}${c.org_name ? ` (${c.org_name})` : ''}: ${fmt.title(c.lead_role || c.role || 'contact')}`))),
    h('h3', {}, 'Registration ledger'), h('table', { class: 'table' }, h('tbody', {}, lead.registrations.map(r => h('tr', {}, h('td', {}, fmt.dt(r.at)), h('td', {}, fmt.title(r.event)), h('td', {}, [r.submitted_to, r.via, r.reference, r.counterparties, r.notes].filter(Boolean).join(' · ')), h('td', {}, r.first_contact_at ? `first contact ${fmt.date(r.first_contact_at)}` : ''), h('td', {}, r.protection_expires_at ? `protection to ${fmt.date(r.protection_expires_at)}` : ''), h('td', {}, r.by_user || ''))))),
    h('h3', {}, 'Stage gates (counterparty actions, with who ticked them)'), h('ul', {}, Object.entries(lead.gates).filter(([, v]) => v === true).map(([k]) => h('li', {}, `${stageLabel(k)}: ${stageObj(k)?.gate || ''}`))),
    h('h3', {}, 'Activity timeline'), h('table', { class: 'table' }, h('tbody', {}, [...lead.activities].reverse().map(a => h('tr', {}, h('td', { style: { whiteSpace: 'nowrap' } }, fmt.dt(a.at)), h('td', {}, `${fmt.title(a.kind)}${a.direction ? ` (${a.direction})` : ''}`), h('td', {}, a.body || ''), h('td', {}, a.by_user || ''))))),
    h('h3', {}, 'Documents'), h('ul', {}, lead.documents.map(d => h('li', {}, `${fmt.title(d.kind)}: ${d.title} · ${fmt.dt(d.at)} · ${d.by_user || ''}${d.url ? ` · ${d.url}` : ''}`))),
  );
}

const SEL = {
  format: () => state.config.formats.map(f => [f.key, f.label]),
  site_type: () => [['greenfield', 'Greenfield land'], ['existing_operation', 'Existing beach club / venue'], ['closed_venue', 'Closed or distressed venue'], ['repositioning', 'Hotel or resort repositioning'], ['concession', 'Beach concession'], ['masterplan_component', 'Component of a masterplan']],
  counterparty_type: () => [['developer', 'Master developer / landowner with residential upside'], ['sovereign', 'Sovereign fund / tourism authority developer'], ['family_office', 'Family office / private owner'], ['investor', 'Investor-owner using a third-party manager'], ['government', 'Government body'], ['hotel_operator', 'Hotel operator with its own F&B'], ['restaurant_group', 'Restaurant / beach club group'], ['casino', 'Casino / gaming operator']],
  land_control: () => [['owned', 'Freehold owned'], ['long_lease', 'Long lease (20y+)'], ['option', 'Option / under offer'], ['under_contract', 'Under contract'], ['concession', 'Public concession'], ['unknown', 'Unknown'], ['none', 'No control of land']],
  capital_status: () => [['funded', 'Fully funded'], ['partially_funded', 'Partially funded'], ['seeking', 'Seeking capital'], ['unknown', 'Unknown']],
  deal_structure: () => [['management_agreement', 'Management agreement (HMA)'], ['lease', 'Lease'], ['licence', 'Licence'], ['jv', 'Joint venture'], ['unknown', 'Unknown']],
  orientation: () => [['W', 'West (sunset)'], ['SW', 'South-west'], ['S', 'South'], ['SE', 'South-east'], ['E', 'East (sunrise)'], ['N', 'North'], ['none', 'No sea view']],
  alcohol_licence: () => [['in_place', 'In place'], ['obtainable', 'Obtainable'], ['restricted', 'Restricted / dry'], ['unknown', 'Unknown']],
  region: () => Object.entries(state.config.markets).map(([k, m]) => [k, m.label]),
  source: () => [['hi_network', 'HI network / introduction'], ['penrod_network', 'Nikki Beach / Penrod network'], ['broker', 'Broker (JLL, CBRE, C&W, HVS, local)'], ['owner_inbound', 'Owner inbound'], ['thp_alert', 'TOPHOTELPROJECTS / pipeline data'], ['research', 'Desk research'], ['conference', 'Conference (IHIF, FHS, ALIS, HICAP)'], ['rfp', 'RFP / tender'], ['press', 'Press / announcement'], ['other', 'Other']],
};
function fld(lead, key, label, type = 'text', opts = {}) {
  const val = lead[key] ?? '';
  let input;
  if (type === 'select') input = h('select', { onchange: (e) => opts.save({ [key]: e.target.value }) }, h('option', { value: '' }, '—'), SEL[opts.options || key]().map(([v, l]) => h('option', { value: v, selected: String(val) === v }, l)));
  else if (type === 'textarea') input = h('textarea', { onchange: (e) => opts.save({ [key]: e.target.value }) }, val);
  else if (type === 'checkbox') input = h('input', { type: 'checkbox', checked: !!val, style: { width: 'auto' }, onchange: (e) => opts.save({ [key]: e.target.checked ? 1 : 0 }) });
  else input = h('input', { type, value: val, placeholder: opts.placeholder || '', step: type === 'number' ? 'any' : null, onchange: (e) => opts.save({ [key]: e.target.value }) });
  return h('div', { class: `field${opts.full ? ' full' : ''}` }, h('label', {}, label), input);
}
// Primary contact, right under Format (Austin 9/30). People linked to this property on Monday come first.
function primaryContactField(lead, save) {
  const linked = new Set(lead.contacts.map(c => c.id));
  const all = [...state.contacts].sort((a, b) => (linked.has(b.id) - linked.has(a.id)) || a.name.localeCompare(b.name));
  const cur = state.contacts.find(c => c.id === lead.primary_contact_id);
  const opt = (c) => h('option', { value: c.id, selected: c.id === lead.primary_contact_id }, c.name + (c.org_name ? ` (${c.org_name})` : ''));
  return h('div', { class: 'field' }, h('label', {}, 'Primary contact'),
    h('select', { onchange: (e) => save({ primary_contact_id: e.target.value ? Number(e.target.value) : null }).then(() => render()) },
      h('option', { value: '' }, 'Not set'),
      linked.size ? h('optgroup', { label: 'Linked to this property' }, all.filter(c => linked.has(c.id)).map(opt)) : null,
      h('optgroup', { label: linked.size ? 'Everyone else' : 'All contacts' }, all.filter(c => !linked.has(c.id)).map(opt))),
    cur ? h('div', { class: 'small muted', style: { marginTop: '6px' } }, [cur.phone, cur.email].filter(Boolean).map((v, k) => h('a', { href: v.includes('@') ? `mailto:${v}` : `tel:${v}`, style: { marginRight: '12px' } }, v))) : null);
}
function leadForm(lead, save) {
  const s = (patch) => save({ ...patch, touch: false }, true).then(() => { if ('region' in patch || 'status' in patch || 'format' in patch || 'counterparty_type' in patch || 'land_control' in patch || 'alcohol_licence' in patch) render(); });
  const o = { save: s };
  return h('div', {},
    h('div', { class: 'section' }, h('h3', {}, 'The opportunity'), h('div', { class: 'form-grid' },
      fld(lead, 'name', 'Site / property name', 'text', o), fld(lead, 'format', 'Format', 'select', o),
      fld(lead, 'site_type', 'Site type', 'select', o), primaryContactField(lead, s),
      fld(lead, 'counterparty_type', 'Counterparty type (drives the #2 criterion)', 'select', o),
      fld(lead, 'source', 'Source', 'select', o), fld(lead, 'source_detail', 'Source detail (who told us, link)', 'text', o),
      fld(lead, 'summary', 'Summary: what is it, why now, why Nikki', 'textarea', { ...o, full: true }))),
    h('div', { class: 'section' }, h('h3', {}, 'Where'), h('div', { class: 'form-grid' },
      fld(lead, 'country', 'Country', 'text', o), fld(lead, 'region', 'Market (seeds the fit score)', 'select', o),
      fld(lead, 'city', 'City / area', 'text', o), fld(lead, 'address', 'Address / parcel', 'text', o),
      fld(lead, 'lat', 'Latitude', 'number', o), fld(lead, 'lng', 'Longitude', 'number', o))),
    h('div', { class: 'section' }, h('h3', {}, 'Land, capital, structure'), h('div', { class: 'form-grid' },
      fld(lead, 'land_control', 'Land control (concession = tenure knock-out)', 'select', o), fld(lead, 'tenure_years', 'Tenure remaining (years)', 'number', o),
      fld(lead, 'capital_status', 'Capital status', 'select', o), fld(lead, 'deal_structure', 'Likely structure', 'select', o),
      fld(lead, 'est_capex_usd', 'Est. project capex (USD)', 'number', o), fld(lead, 'est_revenue_usd', 'Est. annual gross revenue once open (USD)', 'number', { ...o, placeholder: 'drives HI trailing commission' }),
      fld(lead, 'expected_fee_usd', 'Expected HI fee override (USD)', 'number', { ...o, placeholder: 'leave blank to compute' }))),
    h('div', { class: 'section' }, h('h3', {}, 'The site'), h('div', { class: 'form-grid' },
      fld(lead, 'beach_frontage_m', 'Beach frontage (m)', 'number', o), fld(lead, 'orientation', 'Orientation', 'select', o),
      fld(lead, 'seating_capacity', 'Club capacity (covers + beds)', 'number', o), fld(lead, 'hotel_keys', 'Hotel keys', 'number', o),
      fld(lead, 'residences_units', 'Branded residences (units)', 'number', o), fld(lead, 'land_area_sqm', 'Land area (sqm)', 'number', o),
      fld(lead, 'airport_minutes', 'Minutes from international airport', 'number', o), fld(lead, 'season_months', 'Operating season (months)', 'number', o),
      fld(lead, 'marina_access', 'Marina berths or tender dock at the site', 'checkbox', o))),
    h('div', { class: 'section' }, h('h3', {}, 'Licensing and timing'), h('div', { class: 'form-grid' },
      fld(lead, 'alcohol_licence', 'Alcohol licence', 'select', o), fld(lead, 'music_curfew', 'Outdoor music curfew', 'text', { ...o, placeholder: 'e.g. amplified until 23:00' }),
      fld(lead, 'target_open', 'Target opening', 'month', o), fld(lead, 'timeline_months', 'Months to opening (est.)', 'number', o),
      fld(lead, 'regulatory_notes', 'Regulatory notes', 'textarea', { ...o, full: true }))),
    h('div', { class: 'section' }, h('h3', {}, 'Competition and tags'), h('div', { class: 'form-grid' },
      h('div', { class: 'field full' }, h('label', {}, 'Brands circling this site or destination'), h('div', { class: 'btn-row' }, state.config.competitors.map(c => h('button', { class: `chip${lead.competitors.includes(c.name) ? ' on' : ''}`, title: c.note, onclick: (e) => { const set = new Set(lead.competitors); set.has(c.name) ? set.delete(c.name) : set.add(c.name); e.target.classList.toggle('on'); s({ competitors: [...set] }); } }, c.name)))),
      h('div', { class: 'field full' }, h('label', {}, 'Tags (comma separated)'), h('input', { value: lead.tags.join(', '), onchange: (e) => s({ tags: e.target.value.split(',').map(x => x.trim()).filter(Boolean) }) })))),
  );
}
function scoreTab(lead, save) {
  const card = state.config.scorecard;
  const scores = { ...lead.scores };
  const auto = lead.auto_scores || {};
  const wrap = h('div', {});
  const draw = () => {
    const y = window.scrollY;
    wrap.replaceChildren(...[
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('div', { class: 'btn-row', style: { justifyContent: 'space-between' } }, h('div', {}, h('h2', {}, `Composite ${Math.round(lead.composite)} / 100 · fit ${Math.round(lead.fit_score)} (${lead.grade[0]})`), h('div', { class: 'small muted' }, `Fit letter from brand fit + deal readiness (85 pts): A ≥ ${card.fit_grades.A}%, B ≥ ${card.fit_grades.B}%. Temperature: ${lead.temperature} (${lead.temperature_reason}). Blue numbers are suggested from the fields you filled in; click to accept or override. Knock-outs are answered on the Winner / loser tab.`)), h('button', { class: 'btn sm', onclick: async () => { for (const [k, v] of Object.entries(auto)) if (scores[k] == null) scores[k] = v; lead = await save({ scores, touch: false }); draw(); } }, 'Accept all suggestions')), lead.score.knockouts.map(k => h('div', { class: 'ko', style: { marginTop: '10px' } }, `Knock-out: ${k.label}`)), lead.score.fit.unknown_knockouts.length ? h('div', { class: 'small', style: { marginTop: '10px', color: '#8a6512' } }, `Grade capped at B until verified: ${lead.score.fit.unknown_knockouts.map(k => k.label).join(', ')}`) : null, lead.score.fit.fixable_knockouts.length ? h('div', { class: 'small', style: { marginTop: '6px', color: '#8a6512' } }, `Capped at warm until the fix is agreed in writing: ${lead.score.fit.fixable_knockouts.map(k => k.label).join(', ')}`) : null),
      ...Object.entries(card.groups).map(([gk, g]) => h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('div', { class: 'group-row', style: { marginBottom: '14px' } }, h('h3', {}, `${g.label} (${g.max} pts)`), h('div', { class: 'bar' }, h('i', { style: { width: `${lead.score.groups[gk] || 0}%` } })), h('span', { class: 'mono', style: { textAlign: 'right' } }, Math.round(lead.score.groups[gk] || 0))),
        card.criteria.filter(c => c.group === gk).map(c => h('div', { class: 'crit' },
          h('div', {}, h('div', { class: 'l' }, c.label, ' ', h('span', { class: 'w' }, `${c.weight} pts`)), h('div', { class: 'small muted' }, c.why || '')),
          c.computed ? h('div', { class: 'pill' }, `${lead.score.per[c.key].value} from heat ${Math.round(lead.heat_score)}`) : h('div', { class: 'seg' }, [0, 1, 2, 3, 4, 5].map(v => h('button', { 'data-keep': '1', class: `${scores[c.key] === v ? 'on' : ''}${scores[c.key] == null && auto[c.key] === v ? ' auto' : ''}`, title: c.rubric?.[v] || '', onclick: async () => { if (scores[c.key] === v) delete scores[c.key]; else scores[c.key] = v; lead = await save({ scores, touch: false }); draw(); } }, v))),
          h('div', { class: 'r' }, (c.computed ? lead.score.per[c.key].value : scores[c.key]) != null ? h('span', {}, h('b', {}, `${c.computed ? lead.score.per[c.key].value : scores[c.key]}: `), c.rubric?.[c.computed ? lead.score.per[c.key].value : scores[c.key]] || '') : h('span', {}, Object.entries(c.rubric || {}).sort((a, b) => b[0] - a[0]).map(([k, v]) => h('div', {}, h('b', {}, `${k} `), v)))),
        )))),
    ]);
    window.scrollTo(0, y);
  };
  draw();
  return wrap;
}
// 10/7 (Peter): Nikki Beach's standard site questions (Celia Serra), answered per lead so we hand them a full pack up front.
function sitepackTab(lead, save) {
  const sp = state.config.sitepack;
  const answers = { ...((lead.checklist || {}).sitepack || {}) };
  const done = () => sp.items.filter(i => (answers[i.key] || '').trim()).length;
  const head = h('h2', {}, `${done()} of ${sp.items.length} answered`);
  const persist = async () => { const cl = { ...(lead.checklist || {}), sitepack: answers }; lead = await save({ checklist: cl, touch: false }, true); head.textContent = `${done()} of ${sp.items.length} answered`; };
  const copy = h('button', { class: 'btn', onclick: async () => {
    const txt = `${lead.name}: site information\n\n` + sp.items.map(i => `${i.label}\n${(answers[i.key] || '').trim() || '(still to confirm)'}`).join('\n\n');
    try { await navigator.clipboard.writeText(txt); toast('Copied, ready to paste into an email'); } catch { toast('Copy failed'); }
  } }, 'Copy as email text');
  return h('div', {},
    h('div', { class: 'card pad', style: { marginBottom: '16px' } }, head, h('div', { class: 'small muted' }, sp.intro), h('div', { class: 'btn-row', style: { marginTop: '10px' } }, copy)),
    ...sp.items.map(i => h('div', { class: 'card pad', style: { marginBottom: '12px' } },
      h('h3', { style: { marginBottom: '4px' } }, i.label), h('div', { class: 'small muted', style: { marginBottom: '8px' } }, i.ask),
      h('textarea', { class: 'input', rows: 3, placeholder: 'Answer from the owner, with the source (plan, permit, email)', onchange: async (e) => { answers[i.key] = e.target.value; await persist(); } }, answers[i.key] || ''))));
}
function checklistTab(lead, save) {
  const cl = state.config.checklist;
  const answers = { ...lead.checklist };
  const wrap = h('div', {});
  const draw = () => {
    // 11/1 Peter: two gate questions open the water section. If the site has no pool AND isn't on the ocean, the other water questions disappear and the water knock-out counts as failed.
    const noWater = answers.has_pool === 'no' && answers.on_ocean === 'no';
    // 11/1 Peter: pick the product type first; only the questions that fit that type are shown
    const pt = answers.product_type || '';
    const shown = (sec, i) => !(sec.key === 'water' && noWater && !i.gate) && (!pt || !i.types || i.types.includes(pt));
    const eff = noWater ? { ...answers, ko_water: 'no' } : answers;
    const all = cl.sections.flatMap(s => s.items.filter(i => !i.gate && shown(s, i)).concat(noWater && s.key === 'water' ? s.items.filter(i => i.key === 'ko_water') : []));
    const yes = all.filter(i => eff[i.key] === 'yes').length, no = all.filter(i => eff[i.key] === 'no').length;
    const fatal = all.filter(i => i.fatal && eff[i.key] === 'no');
    const fixable = all.filter(i => i.fatal && eff[i.key] === 'fixable');
    const unk = all.filter(i => i.fatal && !eff[i.key]);
    const y = window.scrollY;
    const verdict = fatal.length ? 'Loser: a knock-out failed' : fixable.length ? `Conditional: ${fixable.length} knock-out(s) fixable, capped at warm` : unk.length ? `${yes} winner traits, ${unk.length} knock-outs still to verify` : (yes >= all.length * 0.7 && no <= 2 ? 'Looks like a winner' : `${yes} of ${all.length} winner traits confirmed`);
    wrap.replaceChildren(...[
      // 11/1 Peter: an overview at the top. Each section's yes / no / open count, the share of answered questions that came back yes, and the verdict.
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('div', { class: 'eyebrow' }, pt ? `Overview · ${(cl.product_types.find(x => x[0] === pt) || [, pt])[1]}` : 'Overview · pick a product type below'),
        h('div', { class: 'wl-overview' }, cl.sections.filter(sec => sec.items.some(i => !i.gate && shown(sec, i))).map(sec => { const its = sec.items.filter(i => !i.gate && shown(sec, i)); const y = its.filter(i => eff[i.key] === 'yes').length, n = its.filter(i => eff[i.key] === 'no').length, f = its.filter(i => eff[i.key] === 'fixable').length, open = its.length - y - n - f;
          return h('div', { class: 'wl-row' }, h('div', { class: 'wl-label' }, sec.label), h('div', { class: 'wl-bar' }, h('i', { class: 'y', style: { flex: y } }), h('i', { class: 'f', style: { flex: f } }), h('i', { class: 'n', style: { flex: n } }), h('i', { class: 'o', style: { flex: open } })), h('div', { class: 'small muted wl-count' }, `${y} yes · ${n + f ? `${n} no${f ? ` · ${f} fixable` : ''} · ` : ''}${open} open`)); })),
        (() => { const answered = all.filter(i => ['yes', 'no', 'fixable'].includes(eff[i.key])).length; const pct = answered ? Math.round(yes / answered * 100) : 0; return h('div', { style: { marginTop: '12px', display: 'flex', gap: '18px', flexWrap: 'wrap', alignItems: 'baseline' } }, h('div', { class: 'wl-big' }, answered ? `${pct}%` : '–'), h('div', { class: 'small' }, answered ? `${yes} of ${answered} answered questions came back yes; ${all.length - answered} still open.` : 'Nothing answered yet.')); })()),
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('h2', {}, verdict), h('div', { class: 'small muted' }, cl.intro || ''), fatal.map(i => h('div', { class: 'ko', style: { marginTop: '10px' } }, `Fatal: ${i.label}`))),
      h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('div', { class: 'field', style: { margin: 0 } }, h('label', {}, 'Type of product'),
        h('select', { class: 'input', 'data-keep': '1', style: { maxWidth: '360px' }, onchange: async (e) => { answers.product_type = e.target.value || undefined; if (!answers.product_type) delete answers.product_type; await save({ checklist: answers, touch: false }); draw(); } },
          h('option', { value: '' }, 'Choose the product type…'), (cl.product_types || []).map(([k, t]) => h('option', { value: k, selected: pt === k }, t)))),
        h('div', { class: 'small muted', style: { marginTop: '6px' } }, pt ? 'Only the questions that apply to this type are shown.' : 'Pick one and the questions narrow to what matters for it.')),
      ...cl.sections.filter(sec => sec.items.some(i => shown(sec, i))).map(sec => h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('h3', { style: { marginBottom: '6px' } }, sec.label), sec.key === 'water' && noWater ? h('div', { class: 'ko', style: { margin: '6px 0 10px' } }, 'No pool and not on the ocean: no water, so this site fails the water knock-out. The other water questions are hidden.') : null, sec.items.filter(i => shown(sec, i)).map(i => h('div', { class: 'chk-item' },
        h('div', {}, i.label, i.fatal ? h('span', { class: 'pill bad', style: { marginLeft: '8px' } }, 'knock-out') : null),
        h('div', { class: 'tri' }, (i.fatal ? [['yes', 'Pass'], ['fixable', 'Fixable'], ['no', 'Fail'], ['unk', '?']] : [['yes', 'Yes'], ['no', 'No'], ['unk', '?']]).map(([v, l]) => h('button', { 'data-keep': '1', class: `${v}${(answers[i.key] || 'unk') === v ? ' on' : ''}`, onclick: async () => { if (v === 'unk' || answers[i.key] === v) delete answers[i.key]; else answers[i.key] = v; lead = await save({ checklist: answers, touch: false }, true); draw(); } }, l))),
        i.fatal && answers[i.key] === 'fixable' ? h('input', { class: 'input', style: { gridColumn: '1 / -1' }, placeholder: 'The fix the counterparty must agree to in writing (e.g. floating swim platform in the marina basin)', value: answers[`${i.key}_fix`] || '', onchange: async (e) => { answers[`${i.key}_fix`] = e.target.value; lead = await save({ checklist: answers, touch: false }, true); } }) : null,
        i.hint ? h('div', { class: 'hint' }, i.hint) : null)))),
    ]);
    window.scrollTo(0, y);
  };
  draw();
  return wrap;
}
const QUAL = { economic_buyer: ['Economic buyer', 'The principal who signs: developer owner, landowner, fund IC. Named and met?'], champion: ['Champion', 'Someone inside the counterparty who wants the Nikki flag and will fight for it.'], decision_process: ['Decision process', 'How they decide: board, IC, lender consent, government approval. Do we know the steps and dates?'], paper_process: ['Paper process', 'HMA + TSA + residences licence + any concession or planning consent. Who drafts, who approves.'], why_nikki: ['Why Nikki', 'The residential premium, the day-club F&B, the yacht crowd. Can they say it back to us?'], competition: ['Competition', 'Which brands are circling and where we stand.'], land_control: ['Land control', 'Freehold, long lease or HMA-grade tenure confirmed with documents.'], capital: ['Capital', 'Equity and debt committed or credibly in process.'] };
function qualifyTab(lead, save) {
  const q = { ...lead.qualification };
  const wrap = h('div', {});
  const draw = () => {
    const y = window.scrollY;
    const reds = Object.values(q).filter(v => v === 'red').length, yellows = Object.values(q).filter(v => v === 'yellow').length, greens = Object.values(q).filter(v => v === 'green').length;
    wrap.replaceChildren(h('div', { class: 'card pad' }, h('h2', {}, `${greens} green · ${yellows} yellow · ${reds} red`), h('p', { class: 'small muted' }, 'MEDDPICC adapted for a management-agreement pursuit. Green = validated with the counterparty\'s own words or documents. Yellow = partly known. Red = unknown or guessed. Nothing passes Qualified with a red; IC approval allows at most two yellows.'),
      Object.entries(QUAL).map(([k, [label, hint]]) => h('div', { class: 'chk-item' }, h('div', {}, h('b', {}, label), h('div', { class: 'small muted' }, hint)), h('div', { class: 'tri lights' }, [['green', 'Green'], ['yellow', 'Yellow'], ['red', 'Red']].map(([v, l]) => h('button', { class: `${v}${q[k] === v ? ' on' : ''}`, onclick: async () => { if (q[k] === v) delete q[k]; else q[k] = v; lead = await save({ qualification: q, touch: false }, true); draw(); } }, l)))))));
    window.scrollTo(0, y);
  };
  draw();
  return wrap;
}
const ORG_ROLES = [['true_owner', 'True owner'], ['recorded_owner', 'Recorded owner (SPV)'], ['developer', 'Developer'], ['capital_partner', 'Capital partner / investor'], ['lender', 'Lender'], ['master_planner', 'Master planner'], ['architect', 'Architect'], ['broker', 'Broker / advisor'], ['operator', 'Current operator'], ['government', 'Government / authority']];
const CONTACT_ROLES = [['economic_buyer', 'Economic buyer'], ['champion', 'Champion'], ['blocker', 'Blocker'], ['advisor', 'Advisor'], ['introduced_by', 'Introduced us']];
function peopleTab(lead, save, reload) {
  const orgSel = h('select', { class: 'input', style: { width: '240px' } }, h('option', { value: '' }, 'Organisation…'), state.orgs.map(o => h('option', { value: o.id }, `${o.name} (${fmt.title(o.kind)})`)));
  const roleSel = h('select', { class: 'input', style: { width: 'auto' } }, ORG_ROLES.map(([v, l]) => h('option', { value: v }, l)));
  const confSel = h('select', { class: 'input', style: { width: 'auto' } }, [['confirmed', 'Confirmed'], ['probable', 'Probable'], ['rumoured', 'Rumoured']].map(([v, l]) => h('option', { value: v, selected: v === 'probable' }, l)));
  const srcIn = h('input', { class: 'input', placeholder: 'source URL (registry, press)', style: { flex: 1, minWidth: '160px' } });
  const orgRow = h('div', { class: 'btn-row', style: { marginBottom: '14px' } }, orgSel, roleSel, confSel, srcIn,
    h('button', { class: 'btn', onclick: async () => { if (!orgSel.value) return; await api(`/api/leads/${lead.id}/orgs`, { method: 'POST', body: { org_id: Number(orgSel.value), role: roleSel.value, confidence: confSel.value, source_url: srcIn.value } }); toast('Linked'); await refreshLeads(); reload(); } }, 'Link'),
    h('button', { class: 'btn primary', onclick: () => orgModal(null, async (o) => { await api(`/api/leads/${lead.id}/orgs`, { method: 'POST', body: { org_id: o.id, role: roleSel.value, confidence: confSel.value } }); await refreshLeads(); reload(); }) }, '+ New organisation'));
  const cSel = h('select', { class: 'input', style: { width: '260px' } }, h('option', { value: '' }, 'Link an existing contact…'), state.contacts.filter(c => !lead.contacts.some(x => x.id === c.id)).map(c => h('option', { value: c.id }, `${c.name}${c.org_name ? ` · ${c.org_name}` : ''}`)));
  const cRole = h('select', { class: 'input', style: { width: 'auto' } }, h('option', { value: '' }, 'role on this deal'), CONTACT_ROLES.map(([v, l]) => h('option', { value: v }, l)));
  const linkRow = h('div', { class: 'btn-row', style: { marginBottom: '14px' } }, cSel, cRole,
    h('button', { class: 'btn', onclick: async () => { if (!cSel.value) return; await api(`/api/leads/${lead.id}/contacts`, { method: 'POST', body: { contact_id: Number(cSel.value), role: cRole.value } }); toast('Linked'); reload(); } }, 'Link'),
    h('button', { class: 'btn primary', onclick: () => contactModal(null, async (c) => { await api(`/api/leads/${lead.id}/contacts`, { method: 'POST', body: { contact_id: c.id, role: cRole.value || c.role } }); reload(); }) }, '+ Add contact'));
  // 10/7 Peter: adding people works without "Edit lead"
  for (const el of [...orgRow.querySelectorAll('*'), ...linkRow.querySelectorAll('*')]) el.dataset.keep = '1';
  const wrap = h('div', {});
  wrap.append(peopleSearch(() => wrap, 'Search people on this deal…'),
    h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('h3', { style: { marginBottom: '10px' } }, 'Ownership chain and partners'), orgRow,
      lead.orgs.length ? h('table', { class: 'table' }, h('tbody', {}, lead.orgs.map(o => h('tr', { onclick: () => orgModal(state.orgs.find(x => x.id === o.id) || o) }, h('td', {}, h('div', { class: 'lead-name' }, o.name), h('div', { class: 'lead-loc' }, [fmt.title(o.kind), o.country].filter(Boolean).join(' · '))), h('td', {}, h('span', { class: 'pill' }, fmt.title(o.role)), ' ', h('span', { class: `pill ${o.confidence === 'confirmed' ? 'ok' : o.confidence === 'rumoured' ? 'warn' : ''}` }, o.confidence)), h('td', { class: 'small' }, o.source_url ? h('a', { href: o.source_url, target: '_blank', onclick: (e) => e.stopPropagation() }, 'source') : h('span', { class: 'muted' }, 'no source')), h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn sm ghost danger', onclick: async (e) => { e.stopPropagation(); await api(`/api/leads/${lead.id}/orgs/${o.id}/${o.role}`, { method: 'DELETE' }); await refreshLeads(); reload(); } }, 'Unlink')))))) : h('div', { class: 'empty small' }, 'Who owns the land, who develops it, who funds it. Each with a confidence and a source.')),
    h('div', { class: 'card pad' }, h('h3', { style: { marginBottom: '10px' } }, 'People on this deal'), linkRow,
      lead.contacts.length ? h('table', { class: 'table' }, h('tbody', {}, lead.contacts.map(c => h('tr', { onclick: () => contactModal(c) }, h('td', {}, h('div', { class: 'lead-name' }, c.name), h('div', { class: 'lead-loc' }, [c.title, c.org_name].filter(Boolean).join(' · '))), h('td', {}, c.lead_role ? h('span', { class: 'pill' }, fmt.title(c.lead_role)) : ''), h('td', { class: 'small' }, c.email ? h('a', { href: `mailto:${c.email}`, onclick: (e) => e.stopPropagation() }, c.email) : '', c.phone ? h('div', {}, c.phone) : ''), h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn sm ghost danger', onclick: async (e) => { e.stopPropagation(); await api(`/api/leads/${lead.id}/contacts/${c.id}`, { method: 'DELETE' }); reload(); } }, 'Unlink')))))) : h('div', { class: 'empty small' }, 'No contacts linked. Who is the economic buyer, who is the champion, who can walk us in?')));
  return wrap;
}
// 10/7 Peter: the lead's open tasks sit on top of the activity log. Stored in checklist.tasks, works without "Edit lead".
// 10/8 Peter: priorities, and the same box on the lead page itself (placement: TASK_POS, see viewLead).
const PRIO = { high: ['High', 'var(--hot, #d9534f)'], normal: ['Normal', 'var(--muted, #888)'], low: ['Low', 'var(--hairline, #ccc)'] };
const prioRank = (t) => ({ high: 0, normal: 1, low: 2 })[t.priority || 'normal'];
function todoCard(lead, save, opts = {}) {
  const tasks = [...((lead.checklist || {}).tasks || [])];
  const card = h('div', { class: 'card pad task-box', style: { marginBottom: '16px', borderRadius: '14px', borderLeft: '4px solid var(--link)' } });
  const persist = async () => { lead = await save({ checklist: { ...(lead.checklist || {}), tasks }, touch: false }, true); draw(); };
  const draw = () => {
    const text = h('input', { class: 'input', 'data-keep': '1', placeholder: 'Add a task for this lead', style: { flex: 1, minWidth: '140px' } });
    const due = h('input', { class: 'input', 'data-keep': '1', type: 'date', style: { width: 'auto' }, title: 'Due date (optional)' });
    const prio = h('select', { class: 'input', 'data-keep': '1', style: { width: 'auto' }, title: 'Priority' }, Object.entries(PRIO).map(([k, [l]]) => h('option', { value: k, selected: k === 'normal' }, l)));
    const add = async () => { if (!text.value.trim()) return; tasks.push({ text: text.value.trim(), due: due.value || '', priority: prio.value, done: false, by: (state.user?.name || state.user || ''), at: today() }); await persist(); };
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const open = tasks.filter(t => !t.done).length;
    const order = tasks.map((t, i) => [t, i]).filter(([t]) => !opts.openOnly || !t.done)
      .sort((a, b) => (a[0].done - b[0].done) || (prioRank(a[0]) - prioRank(b[0])) || (a[0].due || '9').localeCompare(b[0].due || '9'));
    card.replaceChildren(
      h('h3', { style: { marginBottom: '10px' } }, `Tasks (${open} open)`),
      ...order.map(([t, i]) => h('label', { class: 'gate-row', style: { opacity: t.done ? 0.5 : 1, alignItems: 'center' } },
        h('input', { type: 'checkbox', 'data-keep': '1', checked: !!t.done, onchange: async (e) => { tasks[i] = { ...t, done: e.target.checked, done_at: e.target.checked ? today() : '' }; await persist(); } }),
        h('span', { title: `${PRIO[t.priority || 'normal'][0]} priority`, style: { width: '8px', height: '8px', borderRadius: '50%', flex: '0 0 8px', background: PRIO[t.priority || 'normal'][1] } }),
        h('div', { style: { flex: 1 } }, h('div', { style: { textDecoration: t.done ? 'line-through' : '', fontWeight: t.priority === 'high' && !t.done ? 600 : 400 } }, t.text),
          t.due ? h('div', { class: `small ${!t.done && t.due < today() ? 'pill warn' : 'muted'}`, style: { marginTop: '2px', display: 'inline-block' } }, `due ${fmt.date(t.due)}`) : null),
        h('button', { class: 'btn ghost sm', 'data-keep': '1', title: 'Remove', onclick: async (e) => { e.preventDefault(); tasks.splice(i, 1); await persist(); } }, '×'))),
      ...(order.length ? [] : [h('div', { class: 'empty small' }, 'No open tasks.')]),
      h('div', { class: 'row', style: { marginTop: '10px', flexWrap: 'wrap', gap: '6px' } }, text, due, prio, h('button', { class: 'btn primary', 'data-keep': '1', onclick: add }, 'Add task')));
  };
  draw();
  return card;
}
function activityTab(lead, reload, save) {
  const events = state.config.heat.events;
  let kind = 'note';
  const ta = h('textarea', { class: 'input', placeholder: 'What happened? What did they say? What did we promise?', style: { minHeight: '84px' } });
  const na = h('input', { class: 'input', placeholder: 'Next action (optional)', style: { flex: 1 } });
  const nd = h('input', { class: 'input', type: 'date', style: { width: 'auto' } });
  const at = h('input', { class: 'input', type: 'date', value: today(), style: { width: 'auto' }, title: 'When it happened' });
  const chips = h('div', { class: 'row' }, Object.entries(events).map(([k, e]) => h('button', { class: `chip${k === kind ? ' on' : ''}${e.direction === 'inbound' ? ' inbound' : ''}`, title: e.points ? `+${e.points} heat (${e.direction})` : 'no heat', onclick: (ev) => { kind = k; chips.querySelectorAll('.chip').forEach(c => c.classList.remove('on')); ev.target.classList.add('on'); } }, e.label)));
  const composer = h('div', { class: 'card pad composer' }, h('div', { class: 'small muted' }, 'Inbound events (their reply, a meeting, a site visit) heat the lead. Our outbound barely does.'), chips, ta, h('div', { class: 'row' }, at, na, nd, h('button', { class: 'btn primary', onclick: async () => { if (!ta.value.trim() && kind === 'note') return toast('Write something first', true); const body = { kind, body: ta.value.trim(), at: at.value }; if (na.value) body.next_action = na.value; if (nd.value) body.next_action_due = nd.value; await api(`/api/leads/${lead.id}/activities`, { method: 'POST', body }); await refreshLeads(); toast('Logged'); reload(); } }, 'Log')));
  return h('div', {}, todoCard(lead, save), composer, h('div', { class: 'card pad', style: { marginTop: '16px' } }, lead.activities.length ? lead.activities.map(a => h('div', { class: `tl ${a.kind} ${a.direction || ''}` }, h('div', { class: 'dot' }), h('div', {}, h('div', { class: 'who' }, `${events[a.kind]?.label || fmt.title(a.kind)}${a.direction && a.direction !== 'none' ? ` · ${a.direction}` : ''} · ${a.by_user || 'system'} · ${fmt.dt(a.at)}`, events[a.kind]?.points ? h('span', { class: 'mono', style: { marginLeft: '8px' } }, `+${events[a.kind].points}`) : null, ['system', 'stage_change', 'score_change'].includes(a.kind) ? null : h('button', { class: 'btn sm ghost danger', style: { marginLeft: '8px' }, onclick: async () => { if (!confirm('Delete this entry?')) return; await api(`/api/leads/${lead.id}/activities/${a.id}`, { method: 'DELETE' }); await refreshLeads(); reload(); } }, 'delete')), h('div', { class: 'body' }, a.body)))) : h('div', { class: 'empty small' }, 'No activity yet.')));
}
// 11/3 Peter: the Documents tab works without Edit lead, same as the Documents card (10/27).
function documentsTab(lead, reload) {
  const kindSel = h('select', { class: 'input', 'data-keep': '1', style: { width: 'auto' } }, DOC_KINDS.map(([k, l]) => h('option', { value: k }, l)));
  const file = uploadDoc(lead, () => kindSel.value, reload);
  const title = h('input', { class: 'input', 'data-keep': '1', placeholder: 'Title', style: { flex: 1 } }), url = h('input', { class: 'input', 'data-keep': '1', placeholder: 'https:// link (Drive, Dropbox, listing…)', style: { flex: 2 } });
  return h('div', {},
    h('div', { class: 'card pad composer' }, h('div', { class: 'row' }, kindSel, h('button', { class: 'btn', 'data-keep': '1', onclick: () => file.click() }, 'Upload file'), file, h('span', { class: 'muted small' }, 'or link one:')), h('div', { class: 'row' }, title, url, h('button', { class: 'btn primary', 'data-keep': '1', onclick: async () => { if (!title.value) return toast('Title required', true); await api(`/api/leads/${lead.id}/documents`, { method: 'POST', body: { title: title.value, url: url.value, kind: kindSel.value } }); toast('Linked'); reload(); } }, 'Add link'))),
    h('div', { class: 'card', style: { marginTop: '16px' } }, lead.documents.length ? h('table', { class: 'table' }, h('tbody', {}, lead.documents.map(d => h('tr', { style: { cursor: 'default' } }, h('td', {}, h('a', { href: d.url || '#', target: '_blank', class: 'lead-name' }, d.title), h('div', { class: 'lead-loc' }, `${fmt.title(d.kind)} · ${d.by_user || ''} · ${fmt.dt(d.at)}${d.size ? ` · ${(d.size / 1e6).toFixed(1)} MB` : ''}`)), h('td', { style: { textAlign: 'right' } }, h('div', { class: 'btn-row', style: { justifyContent: 'flex-end' } }, docActions(d), h('button', { class: 'btn sm ghost danger', 'data-keep': '1', onclick: async () => { if (!confirm('Remove this document?')) return; await api(`/api/leads/${lead.id}/documents/${d.id}`, { method: 'DELETE' }); reload(); } }, 'Remove'))))))) : h('div', { class: 'empty small' }, 'Nothing attached. Teaser, NDA, site plan, drone photos, title docs, IC memo all live here.')));
}
const TERMS = [['hma_term_years', 'Initial term (years)', 'number', 'Benchmark: 10-year initial with renewals'], ['base_fee_pct', 'Base fee (% of gross revenue)', 'number', 'Lifestyle brands: 2-4%'], ['incentive_fee_pct', 'Incentive fee (% of GOP)', 'number', 'Typically 8-12% above a hurdle'], ['tsa_fee', 'Technical services fee (USD)', 'number', '1-1.5% of development cost'], ['key_money', 'Key money (USD)', 'number', 'Nil or modest; above 5% of project cost scores 0'], ['residences_licence_pct', 'Residences licence (% of gross sales)', 'number', 'Brand licence on residences: about 4-5%'], ['residences_mgmt_fee_pct', 'Residences management fee (%)', 'number', ''], ['performance_test', 'Performance test', 'text', 'GOP vs budget, RevPAR index; cure rights'], ['area_of_protection', 'Area of protection (radius)', 'text', 'Territorial exclusivity around the site'], ['owner_approvals', 'Owner approval matrix', 'text', 'Budget, GM, capex thresholds'], ['exclusivity', 'Exclusivity / non-compete on exit', 'text', 'The Bodrum / Cabo protection'], ['hi_closing_fee', 'HI closing fee (USD)', 'number', 'Redline: $75,000 flat per signed agreement'], ['hi_trailing_pct', 'HI trailing commission (% of gross)', 'number', 'Redline: 0.5% for 36 months'], ['notes', 'Notes', 'textarea', '']];
function termsTab(lead, save) {
  const t = { ...lead.terms };
  const early = state.config.stages.findIndex(s => s.key === lead.stage) < state.config.stages.findIndex(s => s.key === 'site_visit');
  return h('div', { class: 'card pad' }, h('h3', { style: { marginBottom: '4px' } }, 'Deal terms'), h('p', { class: 'small muted' }, early ? 'Usually filled from Site visit onwards. Benchmarks are in the placeholders.' : 'Benchmarks are in the placeholders. These feed the "Deal economics" criterion and the one-pager.'),
    h('div', { class: 'form-grid' }, TERMS.map(([k, label, type, hint]) => h('div', { class: `field${type === 'textarea' ? ' full' : ''}` }, h('label', {}, label), type === 'textarea' ? h('textarea', { placeholder: hint, onchange: (e) => { t[k] = e.target.value; save({ terms: t, touch: false }); } }, t[k] || '') : h('input', { type, step: 'any', value: t[k] ?? '', placeholder: hint, onchange: (e) => { t[k] = e.target.value; save({ terms: t, touch: false }); } })))));
}
function onePager(lead) {
  const m = state.config.markets[lead.region];
  const owner = lead.orgs.find(o => o.role === 'true_owner' || o.role === 'recorded_owner'), dev = lead.orgs.find(o => o.role === 'developer'), cap = lead.orgs.find(o => o.role === 'capital_partner');
  return h('div', { class: 'onepager' },
    h('div', { class: 'eyebrow' }, `Higney International · Nikki Beach lead ${lead.ref} · ${fmt.date(new Date())} · Confidential`),
    h('h1', {}, lead.name), h('p', {}, `${formatLabel(lead.format)} · ${[lead.city, lead.country].filter(Boolean).join(', ')} · ${stageLabel(lead.stage)} · Fit ${Math.round(lead.fit_score)} (${lead.grade[0]}) · Heat ${Math.round(lead.heat_score)} (${lead.temperature})`),
    h('p', {}, lead.summary || ''),
    h('dl', { class: 'kv' }, ...[['Owner', owner?.name], ['Developer', dev?.name], ['Capital partner', cap?.name], ['Counterparty type', fmt.title(lead.counterparty_type)], ['Land control', fmt.title(lead.land_control)], ['Structure', fmt.title(lead.deal_structure)], ['Capital', fmt.title(lead.capital_status)], ['Frontage', lead.beach_frontage_m ? `${lead.beach_frontage_m} m, ${lead.orientation || ''}` : ''], ['Club capacity', lead.seating_capacity], ['Hotel keys', lead.hotel_keys], ['Residences', lead.residences_units], ['Yacht access', lead.marina_access ? 'marina / tender dock' : ''], ['Airport', lead.airport_minutes ? `${lead.airport_minutes} min` : ''], ['Season', lead.season_months ? `${lead.season_months} months` : ''], ['Alcohol', fmt.title(lead.alcohol_licence)], ['Curfew', lead.music_curfew], ['Target opening', lead.target_open], ['Est. gross revenue', fmt.money(lead.est_revenue_usd)], ['Market', m ? `${m.label} (fit ${m.fit}/5)` : ''], ['Competitors circling', lead.competitors.join(', ')], ['Registered with Penrod', lead.registered ? `${fmt.date(lead.registered_at)} (${lead.registration_ref || 'no ref'})` : 'NOT YET']].filter(([, v]) => v).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    h('h3', { style: { marginTop: '16px' } }, 'Brand fit'), h('dl', { class: 'kv' }, Object.entries(lead.score.groups).flatMap(([g, v]) => [h('dt', {}, state.config.scorecard.groups[g]?.label || g), h('dd', {}, `${Math.round(v)} / 100`)])),
    lead.score.knockouts.length ? h('p', {}, h('b', {}, 'Knock-outs failed: '), lead.score.knockouts.map(k => k.label).join('; ')) : null,
    lead.score.fit.unknown_knockouts.length ? h('p', {}, h('b', {}, 'Knock-outs to verify: '), lead.score.fit.unknown_knockouts.map(k => k.label).join('; ')) : null,
    h('h3', { style: { marginTop: '16px' } }, 'Next action'), h('p', {}, lead.next_action ? `${lead.next_action}${lead.next_action_due ? ` (due ${fmt.date(lead.next_action_due)})` : ''}` : 'none set'),
  );
}

// ---------- Modals
function modal(title, sub, bodyEl, actions) {
  const ov = h('div', { class: 'overlay', onclick: (e) => { if (e.target === ov) ov.remove(); } }, h('div', { class: 'modal' }, h('h2', {}, title), sub ? h('div', { class: 'sub' }, sub) : null, bodyEl, h('div', { class: 'modal-foot' }, h('button', { class: 'btn ghost', 'data-keep': '1', onclick: () => ov.remove() }, 'Cancel'), ...actions(() => ov.remove()))));
  if (/^(New |Hand off )/.test(title)) ov.dataset.unlocked = '1';
  else if (!state.editing) {   // 9/30 Austin: detail pop-ups open read-only with an Edit button bottom left
    const foot = ov.querySelector('.modal-foot');
    const edit = h('button', { class: 'btn', 'data-keep': '1', style: { marginRight: 'auto' }, onclick: () => {
      ov.dataset.unlocked = '1'; ov.classList.remove('locked');
      for (const el of ov.querySelectorAll('[data-lock-disabled]')) { el.disabled = false; delete el.dataset.lockDisabled; }
      edit.remove(); ov.querySelector('input,select,textarea')?.focus();
    } }, 'Edit');
    foot.prepend(edit);
  }
  document.body.append(ov);
  setTimeout(() => ov.querySelector('input,select,textarea')?.focus(), 30);
  return ov;
}
function newLeadModal() {
  const f = {};
  const inp = (key, label, type = 'text', options) => h('div', { class: `field${type === 'textarea' ? ' full' : ''}` }, h('label', {}, label), options ? h('select', { onchange: (e) => f[key] = e.target.value }, h('option', { value: '' }, '—'), options().map(([v, l]) => h('option', { value: v }, l))) : type === 'textarea' ? h('textarea', { onchange: (e) => f[key] = e.target.value }) : h('input', { type, onchange: (e) => f[key] = e.target.value }));
  const body = h('div', { class: 'form-grid' }, inp('name', 'Site / property name'), inp('format', 'Format', 'select', SEL.format), inp('country', 'Country'), inp('region', 'Market', 'select', SEL.region), inp('city', 'City / area'), inp('source', 'How we found it', 'select', SEL.source), inp('counterparty_type', 'Counterparty type (if known)', 'select', SEL.counterparty_type), inp('land_control', 'Land control (if known)', 'select', SEL.land_control), inp('summary', 'Summary: what is it and why now', 'textarea'));
  modal('New lead', 'A name is enough to start. Everything else can wait until you know it.', body, (close) => [h('button', { class: 'btn primary', onclick: async () => { if (!f.name) return toast('Name required', true); try { const lead = await api('/api/leads', { method: 'POST', body: f }); await refreshLeads(); close(); toast('Lead created'); navigate(`/lead/${lead.id}`); } catch (e) { toast(e.message, true); } } }, 'Create lead')]);
}
function registerModal(lead) {
  const f = { registered_with: 'Penrod Management Group', registered_at: today(), registration_ref: '' };
  const body = h('div', { class: 'form-grid' }, h('div', { class: 'field' }, h('label', {}, 'Registered with'), h('input', { value: f.registered_with, onchange: (e) => f.registered_with = e.target.value })), h('div', { class: 'field' }, h('label', {}, 'Date'), h('input', { type: 'date', value: f.registered_at, onchange: (e) => f.registered_at = e.target.value })), h('div', { class: 'field full' }, h('label', {}, 'Reference (email subject, ref number)'), h('input', { onchange: (e) => f.registration_ref = e.target.value })));
  modal('Register deal', 'Registration is what protects the HI closing fee and trailing commission. Register before Nikki Beach hears the name from anyone else.', body, (close) => [h('button', { class: 'btn hot', onclick: async () => { await api(`/api/leads/${lead.id}/register`, { method: 'POST', body: f }); await refreshLeads(); close(); toast('Registered'); render(); } }, 'Register')]);
}
function statusModal(lead, save, preset) {
  const f = { status: preset || (lead.status === 'active' ? 'parked' : 'active'), lost_reason: lead.lost_reason || '', lost_to: lead.lost_to || '', park_until: lead.park_until || '' };
  const body = h('div', { class: 'form-grid' },
    h('div', { class: 'field' }, h('label', {}, 'Status'), h('select', { onchange: (e) => f.status = e.target.value }, [['active', 'Active'], ['parked', 'Parked (revisit later)'], ['lost', 'Lost (went elsewhere)'], ['dead', 'Dead (never viable)'], ['won', 'Won (agreement signed)']].map(([v, l]) => h('option', { value: v, selected: v === f.status }, l)))),
    h('div', { class: 'field' }, h('label', {}, 'Revisit on (if parked)'), h('input', { type: 'date', value: f.park_until, onchange: (e) => f.park_until = e.target.value })),
    h('div', { class: 'field' }, h('label', {}, 'Lost to (brand)'), h('input', { value: f.lost_to, list: 'comp-list', onchange: (e) => f.lost_to = e.target.value }), h('datalist', { id: 'comp-list' }, state.config.competitors.map(c => h('option', { value: c.name })))),
    h('div', { class: 'field full' }, h('label', {}, 'Reason'), h('input', { value: f.lost_reason, onchange: (e) => f.lost_reason = e.target.value, placeholder: 'e.g. owner signed with Nammos; concession not renewed; hotel operator wanted its own F&B' })));
  modal('Change status', 'Lost and dead leads keep their history. Reasons feed the footprint lessons.', body, (close) => [h('button', { class: 'btn primary', onclick: async () => { await save(f); close(); render(); } }, 'Save')]);
}
function orgModal(org = null, after) {
  const f = { name: org?.name || '', kind: org?.kind || 'developer', country: org?.country || '', website: org?.website || '', portfolio: org?.portfolio || '', brands_worked_with: org?.brands_worked_with || '', notes: org?.notes || '' };
  const kinds = [['developer', 'Master developer / landowner'], ['sovereign', 'Sovereign fund / tourism authority developer'], ['family_office', 'Family office / private owner'], ['investor', 'Investor / fund'], ['hotel_operator', 'Hotel operator'], ['restaurant_group', 'Restaurant / beach club group'], ['broker', 'Broker / advisor'], ['government', 'Government / authority'], ['lender', 'Lender'], ['architect', 'Architect / master planner'], ['other', 'Other']];
  const t = (k, l) => h('div', { class: 'field' }, h('label', {}, l), h('input', { value: f[k], onchange: (e) => f[k] = e.target.value }));
  const body = h('div', { class: 'form-grid' }, t('name', 'Name'), h('div', { class: 'field' }, h('label', {}, 'Type'), h('select', { onchange: (e) => f.kind = e.target.value }, kinds.map(([v, l]) => h('option', { value: v, selected: v === f.kind }, l)))), t('country', 'Country'), t('website', 'Website'), h('div', { class: 'field full' }, h('label', {}, 'Portfolio (what they own or have built)'), h('textarea', { onchange: (e) => f.portfolio = e.target.value }, f.portfolio)), h('div', { class: 'field full' }, h('label', {}, 'Hospitality brands they have worked with'), h('input', { value: f.brands_worked_with, onchange: (e) => f.brands_worked_with = e.target.value })), h('div', { class: 'field full' }, h('label', {}, 'Notes (reputation, who we know there)'), h('textarea', { onchange: (e) => f.notes = e.target.value }, f.notes)));
  modal(org ? org.name : 'New organisation', org ? `${fmt.title(org.kind)} · added ${fmt.date(org.created_at)}` : 'Developers, landowners, investors, brokers, authorities.', body, (close) => [org ? h('button', { class: 'btn ghost danger', onclick: async () => { if (!confirm('Delete this organisation?')) return; await api(`/api/orgs/${org.id}`, { method: 'DELETE' }); await loadAll(); close(); render(); } }, 'Delete') : null, h('button', { class: 'btn primary', onclick: async () => { if (!f.name) return toast('Name required', true); const saved = org ? await api(`/api/orgs/${org.id}`, { method: 'PATCH', body: f }) : await api('/api/orgs', { method: 'POST', body: f }); await loadAll(); close(); toast('Saved'); if (after) after(saved); else render(); } }, 'Save')]);
}
function contactModal(c = null, after) {
  const f = { name: c?.name || '', title: c?.title || '', org_id: c?.org_id || '', company: c?.org_name || (state.orgs.find(o => o.id === c?.org_id)?.name) || '', email: c?.email || '', phone: c?.phone || '', linkedin: c?.linkedin || '', role: c?.role || '', introduced_by: c?.introduced_by || '', notes: c?.notes || '', private: !!c?.private_to };
  const t = (k, l, type = 'text') => h('div', { class: 'field' }, h('label', {}, l), h('input', { type, value: f[k], onchange: (e) => f[k] = e.target.value }));
  const body = h('div', { class: 'form-grid' }, t('name', 'Name'), t('title', 'Title'), h('div', { class: 'field' }, h('label', {}, 'Company'), h('input', { list: 'contact-orgs', 'data-keep': '1', value: f.company, placeholder: 'Type a company, new or existing', onchange: (e) => f.company = e.target.value.trim() }), h('datalist', { id: 'contact-orgs' }, state.orgs.map(o => h('option', { value: o.name })))), h('div', { class: 'field' }, h('label', {}, 'Typical role'), h('select', { onchange: (e) => f.role = e.target.value }, h('option', { value: '' }, '—'), CONTACT_ROLES.map(([v, l]) => h('option', { value: v, selected: v === f.role }, l)))), t('email', 'Email', 'email'), t('phone', 'Phone'), t('linkedin', 'LinkedIn'), t('introduced_by', 'Introduced by'), h('div', { class: 'field full' }, h('label', {}, 'Notes'), h('textarea', { onchange: (e) => f.notes = e.target.value }, f.notes)), h('label', { class: 'gate-row full' }, h('input', { type: 'checkbox', checked: f.private, onchange: (e) => f.private = e.target.checked }), h('span', {}, 'Private to me (family network stays private)')));
  modal(c ? c.name : 'New contact', c ? [c.title, c.org_name].filter(Boolean).join(' · ') : 'Who owns the decision, and who can walk us in.', body, (close) => [c ? h('button', { class: 'btn ghost danger', onclick: async () => { if (!confirm('Delete this contact?')) return; await api(`/api/contacts/${c.id}`, { method: 'DELETE' }); await loadAll(); close(); render(); } }, 'Delete') : null, h('button', { class: 'btn primary', onclick: async () => { if (!f.name) return toast('Name required', true); let orgId = null; if (f.company) { const hit = state.orgs.find(o => o.name.trim().toLowerCase() === f.company.toLowerCase()); orgId = hit ? hit.id : (await api('/api/orgs', { method: 'POST', body: { name: f.company, kind: 'other' } })).id; } const { company, ...rest } = f; const payload = { ...rest, org_id: orgId }; const saved = c ? await api(`/api/contacts/${c.id}`, { method: 'PATCH', body: payload }) : await api('/api/contacts', { method: 'POST', body: payload }); await loadAll(); close(); toast('Saved'); if (after) after(saved); else render(); } }, 'Save')]);
}

// ---------- Command palette
function openCmdk() {
  $('.cmdk')?.remove();
  const list = h('div', { class: 'cmdk-list' });
  const input = h('input', { placeholder: 'Jump to a lead, contact, market or view…', oninput: () => draw(input.value) });
  const box = h('div', { class: 'cmdk', onclick: (e) => { if (e.target === box) box.remove(); } }, h('div', { class: 'cmdk-box' }, input, list));
  let sel = 0, items = [];
  const draw = (q) => {
    const s = q.toLowerCase();
    items = [
      ...NAV.filter(n => n[0] !== 'sep' && n[1].toLowerCase().includes(s)).map(([p, l]) => ({ label: l, meta: 'view', go: () => navigate(p) })),
      ...state.leads.filter(l => [l.name, l.country, l.ref, l.city].join(' ').toLowerCase().includes(s)).slice(0, 8).map(l => ({ label: l.name, meta: `${l.ref} · ${l.country || ''} · ${l.grade} · ${l.temperature}`, go: () => navigate(`/lead/${l.id}`) })),
      ...state.contacts.filter(c => [c.name, c.org_name].join(' ').toLowerCase().includes(s)).slice(0, 5).map(c => ({ label: c.name, meta: c.org_name || 'contact', go: () => contactModal(c) })),
      ...state.orgs.filter(o => o.name.toLowerCase().includes(s)).slice(0, 5).map(o => ({ label: o.name, meta: fmt.title(o.kind), go: () => orgModal(o) })),
      ...Object.entries(state.config.markets).filter(([, m]) => m.label.toLowerCase().includes(s)).slice(0, 4).map(([k, m]) => ({ label: m.label, meta: `market · fit ${m.fit}/5`, go: () => { state.filters.region = k; navigate('/'); } })),
    ];
    if (s) items.push({ label: `Create lead "${q}"`, meta: 'action', go: () => { newLeadModal(); setTimeout(() => { const i = $('.modal input'); if (i) { i.value = q; i.dispatchEvent(new Event('change')); } }, 50); } });
    sel = 0;
    list.replaceChildren(...items.map((it, i) => h('div', { class: `cmdk-item${i === sel ? ' sel' : ''}`, onclick: () => { box.remove(); it.go(); } }, h('span', {}, it.label), h('span', { class: 'muted small' }, it.meta))));
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') sel = Math.min(items.length - 1, sel + 1); else if (e.key === 'ArrowUp') sel = Math.max(0, sel - 1); else if (e.key === 'Enter') { box.remove(); items[sel]?.go(); return; } else return; list.querySelectorAll('.cmdk-item').forEach((el, i) => el.classList.toggle('sel', i === sel)); });
  document.body.append(box); draw(''); input.focus();
}

boot();
