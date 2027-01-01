// Consolas de Claude — cliente.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Por si el servidor no envía la lista (p. ej. una versión vieja aún corriendo).
const FALLBACK_MODELS = [
  { id: '', label: T('Por defecto (configuración de Claude Code)'), group: T('Recomendado') },
  { id: 'fable', label: T('Fable (última versión)'), group: T('Siempre la versión más nueva') },
  { id: 'opus', label: T('Opus (última versión)'), group: T('Siempre la versión más nueva') },
  { id: 'sonnet', label: T('Sonnet (última versión)'), group: T('Siempre la versión más nueva') },
  { id: 'haiku', label: T('Haiku (última versión)'), group: T('Siempre la versión más nueva') },
];
const COLORS = ['#8b5cf6', '#3b82f6', '#06b6d4', '#10b981', '#84cc16', '#f59e0b', '#f97316', '#ef4444', '#ec4899', '#94a3b8'];

const S = { settings: {}, groups: [], consoles: [], home: '', activeId: localGet('activeId'), mdTab: 'view', mdDirty: false };
const terms = new Map(); // id -> { term, fit, el }
let ws;

function localGet(k) { try { return localStorage.getItem('consolas.' + k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem('consolas.' + k, v); } catch {} }

// ------------------------------------------------------------ red
async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || res.statusText);
  return j;
}
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (e) => onMsg(JSON.parse(e.data));
  ws.onopen = () => { for (const id of terms.keys()) terms.get(id).attached = false; if (S.activeId) attach(S.activeId); };
  ws.onclose = () => {
    if (S.off) return;
    toast(T('Conexión perdida con el servidor, reintentando…'), true); setTimeout(connect, 1500);
  };
}
const wsSend = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };

function onMsg(m) {
  if (m.type === 'state') {
    if (m.settings.language && m.settings.language !== LANG) { localSet('lang', m.settings.language); return location.reload(); }
    if (!m.settings.language && !S.langSent) { S.langSent = true; api('PUT', '/api/settings', { language: LANG }).catch(() => {}); }
    const prev = new Map(S.consoles.map((c) => [c.id, c]));
    Object.assign(S, { settings: m.settings, groups: m.groups, consoles: m.consoles, home: m.home, models: m.models, defaultModel: m.defaultModel });
    for (const c of S.consoles) track(prev.get(c.id), c);
    syncAttention();
    if (S.activeId && !con(S.activeId)) S.activeId = null;
    renderTree(); renderMain();
  } else if (m.type === 'console') {
    const i = S.consoles.findIndex((c) => c.id === m.console.id);
    track(i >= 0 ? S.consoles[i] : null, m.console);
    if (i >= 0) S.consoles[i] = m.console; else S.consoles.push(m.console);
    renderTree();
    if (m.console.id === S.activeId) renderHead();
  } else if (m.type === 'replay') {
    const t = terms.get(m.id); if (!t) return;
    t.term.reset(); t.term.write(m.data);
    const c = con(m.id);
    if (!m.data && c && c.runtime.status !== 'running') {
      t.term.write(`\x1b[38;5;244m${c.currentSessionId
        ? T('Consola detenida. Pulsa «Reanudar» para seguir con la última sesión.')
        : T('Consola nueva. Pulsa «Iniciar» para abrir Claude Code aquí.')}\x1b[0m\r\n`);
    }
    setTimeout(() => { fitActive(); wsSend({ type: 'redraw', id: m.id }); }, 60);
  } else if (m.type === 'data') {
    terms.get(m.id)?.term.write(m.data);
  } else if (m.type === 'md' && m.id === S.activeId) {
    loadMd(true);
  }
}

// ------------------------------------------------------------ helpers
const con = (id) => S.consoles.find((c) => c.id === id);
const grp = (id) => S.groups.find((g) => g.id === id);
const short = (p) => (p || '').replace(S.home, '~');
const fmtK = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(2) + 'M' : Math.round(n / 1000) + 'k');
function ago(ms) {
  if (!ms) return T('nunca');
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return T('hace un momento');
  if (s < 60) return T`hace ${s} s`;
  if (s < 3600) return T`hace ${Math.round(s / 60)} min`;
  if (s < 86400) return T`hace ${Math.round(s / 3600)} h`;
  return new Date(ms).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' });
}
function statusOf(c) {
  const r = c.runtime;
  if (r.status === 'running' && r.waiting) return ['wait', r.waiting.kind === 'question' ? T('Te pregunta algo') : T('Pide permiso')];
  if (r.renew) return ['renew', r.renew === 'handoff' ? T('Escribiendo traspaso…') : T('Renovando…')];
  if (r.status === 'running') return r.busy ? ['busy', T('Trabajando')] : ['running', T('Lista')];
  return ['stopped', c.currentSessionId ? T('Detenida') : T('Sin iniciar')];
}
// Modelo real según el servidor; con un servidor anterior, lo mejor que se sabe.
function modelOf(c) {
  const r = c.runtime; if (r.model) return r.model;
  return r.ctx?.model && !r.ctx.model.startsWith('<') ? { id: r.ctx.model, kind: 'last' } : { id: c.model || S.defaultModel || '', kind: 'next' };
}
const niceModel = (id) => (id || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1').replace(/^./, (x) => x.toUpperCase());
function pctClass(p) {
  if (p >= (S.settings.renewPct || 85)) return 'bad';
  if (p >= (S.settings.warnPct || 70)) return 'warn';
  return '';
}
let toastT;
function toast(msg, bad = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), 3200);
}

// ------------------------------------------------------------ avisos
// Una consola «pide atención» cuando termina su turno (o se cierra sola) y no la estás mirando.
const native = window.webkit?.messageHandlers?.consolas;
const toNative = (msg) => { try { native?.postMessage(msg); } catch {} };
const attention = new Set((() => { try { return JSON.parse(localGet('attention') || '[]'); } catch { return []; } })());
const viewing = (id) => id === S.activeId && document.hasFocus() && !document.hidden;

function track(prev, c) {
  if (!prev || S.off) return;
  const a = prev.runtime; const b = c.runtime;
  const asks = b.status === 'running' && !a.waiting && !!b.waiting; // pide permiso o pregunta algo
  if (!asks && (a.renew || b.renew)) return; // la renovación cierra y abre sesiones a propósito
  const finished = a.status === 'running' && a.busy && b.status === 'running' && !b.busy;
  const died = a.status === 'running' && b.status !== 'running';
  if (!finished && !died && !asks) return;
  if (viewing(c.id)) return;
  attention.add(c.id);
  const g = grp(c.groupId);
  const title = `${g ? g.name + ' · ' : ''}${c.name}`;
  const body = asks ? (b.waiting.kind === 'question' ? T('Claude te hizo una pregunta.') : b.waiting.tool ? T`Claude pide permiso para usar ${b.waiting.tool}.` : T('Claude pide permiso para continuar.'))
    : died ? T('La sesión de Claude se cerró.') : T('Claude terminó y espera tu respuesta.');
  if (native) toNative({ type: 'notify', id: c.id, title, body });
  else if (window.Notification?.permission === 'granted') {
    const n = new Notification(title, { body, tag: c.id }); n.onclick = () => { focus(); select(c.id); };
  }
  if (document.hasFocus()) toast(`${title}: ${asks ? T('te necesita') : died ? T('se cerró') : T('terminó')}`);
  syncAttention();
}
function syncAttention() {
  for (const id of [...attention]) if (!con(id) || viewing(id)) attention.delete(id);
  localSet('attention', JSON.stringify([...attention]));
  const n = attention.size;
  toNative({ type: 'badge', count: n });
  document.title = (n ? `(${n}) ` : '') + T('Consolas de Claude');
  renderTree();
}
addEventListener('focus', () => { if (S.activeId && attention.has(S.activeId)) syncAttention(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncAttention(); });
if (!native && window.Notification?.permission === 'default') addEventListener('click', () => Notification.requestPermission(), { once: true });
window.selectConsole = (id) => { if (con(id)) select(id); };

// ------------------------------------------------------------ atajos
// ⌘1…⌘9 consola N · ⌘⇧] / ⌘⇧[ (o ⌃Tab / ⌃⇧Tab) siguiente / anterior · ⌘J siguiente que pide atención · ⌘K buscar
const order = () => S.groups.flatMap((g) => S.consoles.filter((c) => c.groupId === g.id && !c.archived));
function step(d) {
  const list = order(); if (!list.length) return;
  const i = list.findIndex((c) => c.id === S.activeId);
  select(list[(i + d + list.length) % list.length].id);
}
addEventListener('keydown', (e) => {
  if ($('#dlg').open) return;
  const cmd = e.metaKey && !e.ctrlKey && !e.altKey;
  let done = true;
  if (cmd && !e.shiftKey && /^[1-9]$/.test(e.key)) { const c = order()[Number(e.key) - 1]; if (c) select(c.id); }
  else if (cmd && e.shiftKey && (e.code === 'BracketRight' || e.code === 'BracketLeft')) step(e.code === 'BracketRight' ? 1 : -1);
  else if (e.ctrlKey && !e.metaKey && e.key === 'Tab') step(e.shiftKey ? -1 : 1);
  else if (cmd && !e.shiftKey && e.key.toLowerCase() === 'j') {
    const list = order().filter((c) => c.id !== S.activeId && (attention.has(c.id) || needs(c)));
    if (list.length) select(list[0].id); else toast(T('Ninguna consola está esperando'));
  } else if (cmd && !e.shiftKey && e.key.toLowerCase() === 'k') { const q = $('#search'); q.focus(); q.select(); }
  else done = false;
  if (done) { e.preventDefault(); e.stopPropagation(); }
}, true);
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const first = $('#tree [data-con]'); if (first) { e.preventDefault(); select(first.dataset.con); $('#search').value = ''; renderTree(); } }
  else if (e.key === 'Escape') { $('#search').value = ''; renderTree(); terms.get(S.activeId)?.term.focus(); }
});

// ------------------------------------------------------------ barra lateral
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/></svg>',
  fold: '<svg viewBox="0 0 24 24"><path d="M7 9l5-5 5 5M7 15l5 5 5-5"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
};
S.filter = localGet('filter') || 'all';
// Monograma: iniciales de palabras / mayúsculas internas (MiTienda → MT), o 1.ª letra + 1.ª consonante (Acme → AC).
function mono(name) {
  const n = (name || '?').trim();
  const words = n.split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
  const caps = n.slice(1).match(/[A-ZÁÉÍÓÚÑ]/);
  if (caps) return (n[0] + caps[0]).toUpperCase();
  const cons = n.slice(1).normalize('NFD').match(/[b-df-hj-np-tv-z]/i);
  return (n[0] + (cons ? cons[0] : n[1] || '')).toUpperCase();
}
function lastAt(c) {
  const last = c.sessions?.[c.sessions.length - 1];
  return c.runtime.lastAt || (last && Date.parse(last.endedAt || last.startedAt)) || 0;
}
function agoShort(ms) {
  if (!ms) return '';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return T('ahora');
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return d < 30 ? `${d} d` : new Date(ms).toLocaleDateString(LOC, { day: 'numeric', month: 'short' });
}
function rowState(c) {
  const [st, label] = statusOf(c);
  if (st === 'wait') return ['attn', label];
  if (attention.has(c.id)) return ['attn', T('Te espera')];
  return [st, label];
}
const needs = (c) => c.runtime.status === 'running' && !!c.runtime.waiting;
const modelTag = (c) => { const m = modelOf(c); return m.kind === 'next' ? '' : ` · ${esc(niceModel(m.id))}`; };
function conRow(c, { showGroup = false, num = 0 } = {}) {
  const g = grp(c.groupId) || {}; const r = c.runtime;
  const [st, label] = rowState(c); const p = r.pct; const pc = pctClass(p);
  const when = agoShort(lastAt(c));
  const sub = `<b>${esc(label)}</b>${when && st !== 'busy' ? ` · ${when}` : ''}${modelTag(c)}`;
  const running = r.status === 'running';
  return `<div class="row con st-${st} ${st === 'attn' ? 'attn' : ''} ${c.id === S.activeId ? 'active' : ''} ${c.archived ? 'archived' : ''}"
      data-con="${c.id}" draggable="${showGroup ? 'false' : 'true'}" style="--gc:${esc(g.color || '#8b5cf6')}" title="${esc(c.name)} · ${esc(label)}${when ? ` · ${when}` : ''}${num ? ` · ⌘${num}` : ''}">
    <span class="ic"></span>
    <div class="row-main">
      <div class="row-top"><span class="row-name">${showGroup ? `<em>${esc(g.name)}</em> · ` : ''}${esc(c.name)}</span></div>
      ${showGroup ? `<div class="row-sub">${sub}</div>` : ''}
    </div>
    ${!showGroup && (st === 'attn' || st === 'busy' || st === 'renew') ? `<span class="row-meta st">${esc(label)}</span>` : !showGroup && when ? `<span class="row-meta">${when}</span>` : ''}
    ${r.ctx ? `<span class="pct ${pc}">${p}%</span>` : ''}${num ? `<kbd>⌘${num}</kbd>` : ''}
    <button class="quick ${running ? 'stop' : ''}" data-quick="${c.id}" title="${running ? T('Detener') : c.currentSessionId ? T('Reanudar') : T('Iniciar')}">${running ? ICON.stop : ICON.play}</button>
    ${pc ? `<span class="ctxbar"><i class="${pc}" style="width:${Math.min(p, 100)}%"></i></span>` : ''}
  </div>`;
}
function groupBadge(list) {
  if (list.some((c) => attention.has(c.id) || needs(c))) return 'attn';
  if (list.some((c) => c.runtime.status === 'running' && c.runtime.busy)) return 'busy';
  if (list.some((c) => c.runtime.status === 'running')) return 'running';
  return '';
}
function renderTree() {
  const q = $('#search').value.trim().toLowerCase();
  const showArch = $('#show-archived').checked;
  const nums = new Map(order().slice(0, 9).map((c, i) => [c.id, i + 1]));
  const visible = S.consoles.filter((c) => showArch || !c.archived);
  const isActive = (c) => c.runtime.status === 'running' || !!c.runtime.renew;
  const nAct = visible.filter(isActive).length; const nWait = visible.filter((c) => attention.has(c.id) || needs(c)).length;
  $('#f-active').textContent = nAct || ''; $('#f-waiting').textContent = nWait || '';
  $$('#filters button').forEach((b) => b.classList.toggle('on', b.dataset.filter === S.filter));
  const pass = (c) => S.filter === 'all' || (S.filter === 'active' ? isActive(c) : attention.has(c.id) || needs(c));

  let html = '';
  // «Ahora»: lo que está trabajando o te espera, de cualquier empresa.
  const now = order().filter((c) => attention.has(c.id) || isActive(c))
    .sort((a, b) => (attention.has(b.id) - attention.has(a.id)) || (lastAt(b) - lastAt(a)));
  if (!q && S.filter === 'all' && now.length) {
    html += `<div class="sec-head">${T`Ahora`} <span class="n">${now.length}</span></div><div class="now">${now.map((c) => conRow(c, { showGroup: true })).join('')}</div>`;
  }
  html += `<div class="sec-head">${T`Empresas`} <span class="n">${S.groups.length}</span><span class="sec-tools">
      <button data-act="fold-all" title="${T`Plegar / desplegar todas`}">${ICON.fold}</button>
      <button data-act="new-group" title="${T`Nuevo grupo`}">${ICON.plus}</button></span></div>`;

  let shown = 0;
  for (const g of S.groups) {
    const all = visible.filter((c) => c.groupId === g.id);
    const gMatch = q && g.name.toLowerCase().includes(q);
    const list = all.filter((c) => pass(c) && (!q || gMatch || c.name.toLowerCase().includes(q)));
    if ((q || S.filter !== 'all') && !list.length) continue;
    shown++;
    const badge = groupBadge(all);
    const tools = `<span class="row-tools"><button data-addcon="${g.id}" title="${T`Nueva consola`}">${ICON.plus}</button><button data-gmenu="${g.id}" title="${T`Más opciones`}">${ICON.more}</button></span>`;
    const av = `<span class="av">${esc(mono(g.name))}<i class="badge ${badge}"></i></span>`;
    if (all.length === 1 && list.length === 1) {
      // Empresa con una sola consola: una fila que la abre directamente.
      const c = list[0]; const r = c.runtime; const [st, label] = rowState(c); const p = r.pct; const pc = pctClass(p);
      const when = agoShort(lastAt(c)); const num = nums.get(c.id); const running = r.status === 'running';
      html += `<div class="grp solo" data-grp="${g.id}" draggable="true">
        <div class="row grp-head con st-${st} ${st === 'attn' ? 'attn' : ''} ${c.id === S.activeId ? 'active' : ''}" data-con="${c.id}" style="--gc:${esc(g.color)}" title="${esc(g.name)} · ${esc(c.name)}${num ? ` · ⌘${num}` : ''}">
          ${av}
          <div class="row-main"><div class="row-top"><span class="row-name">${esc(g.name)}</span></div>
            <div class="row-sub">${c.name !== 'General' ? esc(c.name) + ' · ' : ''}<b>${esc(label)}</b>${when && st !== 'busy' ? ` · ${when}` : ''}</div></div>
          ${r.ctx ? `<span class="pct ${pc}">${p}%</span>` : ''}${num ? `<kbd>⌘${num}</kbd>` : ''}
          ${tools}
          <button class="quick ${running ? 'stop' : ''}" data-quick="${c.id}" title="${running ? T('Detener') : c.currentSessionId ? T('Reanudar') : T('Iniciar')}">${running ? ICON.stop : ICON.play}</button>
          ${pc ? `<span class="ctxbar"><i class="${pc}" style="width:${Math.min(p, 100)}%"></i></span>` : ''}
        </div></div>`;
      continue;
    }
    const nRun = all.filter((c) => c.runtime.status === 'running').length;
    const nAtt = all.filter((c) => attention.has(c.id) || needs(c)).length;
    const sum = `<span class="grp-sum">${nAtt ? `<span class="pill attn" title="${T`Te esperan`}">${nAtt}</span>` : ''}${nRun ? `<span class="pill ok" title="${T`Abiertas`}">${nRun} ▸</span>` : ''}</span>`;
    const collapsed = g.collapsed && !q && S.filter === 'all';
    html += `<div class="grp ${collapsed ? 'collapsed' : ''}" data-grp="${g.id}" draggable="true">
      <div class="row grp-head" data-toggle="${g.id}" style="--gc:${esc(g.color)}">
        ${av}<div class="row-main"><div class="row-top"><span class="row-name">${esc(g.name)}</span></div>
          <div class="row-sub">${all.length === 1 ? T('1 consola') : T`${all.length} consolas`}${nRun ? ` · <b style="color:var(--ok)">${nRun} ${nRun === 1 ? T('abierta') : T('abiertas')}</b>` : ''}</div></div>
        ${sum}${tools}${ICON.chev}
      </div>
      <div class="grp-list">${list.map((c) => conRow(c, { num: nums.get(c.id) })).join('') || '<div class="grp-empty">${T`Sin consolas`}</div>'}</div></div>`;
  }
  if (!S.groups.length) html += `<div class="tree-empty">${T`Crea tu primer grupo<br>(una empresa o un proyecto).`}</div>`;
  else if (!shown) html += `<div class="tree-empty">${q ? T`Nada coincide con «${esc(q)}».` : S.filter === 'waiting' ? T('Ninguna consola te está esperando.') : T('No hay consolas abiertas.')}</div>`;
  $('#tree').innerHTML = html;
  // Si la activa ya sale en «Ahora», abajo se marca más suave (una sola selección a la vista).
  $('#tree').classList.toggle('has-now', !!$('#tree .now .active'));
}
setInterval(() => { if (!$('#menu').hidden || document.hidden) return; renderTree(); }, 30000);

async function quick(id) {
  const c = con(id); if (!c) return;
  if (c.runtime.status === 'running') {
    if (confirm(T`¿Detener «${c.name}»? Podrás reanudarla después.`)) api('POST', `/api/consoles/${id}/stop`).catch((e) => toast(e.message, true));
    return;
  }
  if (S.activeId !== id) select(id);
  const t = terms.get(id);
  api('POST', `/api/consoles/${id}/start`, { mode: 'auto', cols: t?.term.cols, rows: t?.term.rows }).catch((e) => toast(e.message, true));
}
function toggleGroup(g, collapsed = !g.collapsed) {
  g.collapsed = collapsed; api('PUT', `/api/groups/${g.id}`, { collapsed }).catch(() => {});
}

$('#tree').addEventListener('click', (e) => {
  const q = e.target.closest('[data-quick]'); if (q) { e.stopPropagation(); return quick(q.dataset.quick); }
  const add = e.target.closest('[data-addcon]'); if (add) { e.stopPropagation(); return consoleDialog(null, add.dataset.addcon); }
  const gm = e.target.closest('[data-gmenu]'); if (gm) { e.stopPropagation(); const r = gm.getBoundingClientRect(); return groupMenu(grp(gm.dataset.gmenu), r.left, r.bottom + 4); }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'new-group') return groupDialog(null);
  if (act === 'fold-all') { const fold = S.groups.some((g) => !g.collapsed); S.groups.forEach((g) => toggleGroup(g, fold)); return renderTree(); }
  const c = e.target.closest('[data-con]'); if (c) return select(c.dataset.con);
  const t = e.target.closest('[data-toggle]'); if (t) { toggleGroup(grp(t.dataset.toggle)); renderTree(); }
});
$('#tree').addEventListener('dblclick', (e) => {
  const c = e.target.closest('[data-con]'); if (c && !e.target.closest('button')) { const x = con(c.dataset.con); if (x && x.runtime.status !== 'running') quick(x.id); }
});
$('#tree').addEventListener('contextmenu', (e) => {
  const c = e.target.closest('[data-con]'); const g = e.target.closest('[data-grp]');
  if (!c && !g) return;
  e.preventDefault();
  if (c && !e.target.closest('.av')) consoleMenu(con(c.dataset.con), e.clientX, e.clientY);
  else groupMenu(grp(g.dataset.grp), e.clientX, e.clientY);
});
$('#search').addEventListener('input', renderTree);
$('#show-archived').addEventListener('change', renderTree);
$('#filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]'); if (!b) return;
  S.filter = b.dataset.filter; localSet('filter', S.filter); renderTree();
});

// ------------------------------------------------------------ menú contextual
function showMenu(items, x, y) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : it.label && !it.run ? `<div class="ml">${esc(it.label)}</div>`
    : `<button class="mi ${it.danger ? 'danger' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>${it.dot ? `<span class="dotc" style="background:${esc(it.dot)}"></span>` : ''}${esc(it.text)}</button>`).join('');
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  m.onclick = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; hideMenu(); items[Number(b.dataset.i)].run(); };
}
function hideMenu() { $('#menu').hidden = true; }
addEventListener('mousedown', (e) => { if (!$('#menu').hidden && !e.target.closest('#menu')) hideMenu(); }, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#menu').hidden) hideMenu(); });
addEventListener('blur', hideMenu);

const openPath = (kind, id, what) => api('POST', `/api/${kind}/${id}/open`, { what }).catch((e) => toast(e.message, true));
function consoleMenu(c, x, y) {
  if (!c) return;
  const running = c.runtime.status === 'running';
  const others = S.groups.filter((g) => g.id !== c.groupId);
  showMenu([
    running ? { text: T('Detener'), run: () => quick(c.id) } : { text: c.currentSessionId ? T('Reanudar') : T('Iniciar'), run: () => quick(c.id) },
    { text: T('Renovar sesión…'), disabled: !c.currentSessionId || !!c.runtime.renew, run: () => { select(c.id); renew(); } },
    '-',
    { text: T('Configurar…'), run: () => consoleDialog(c) },
    { text: T('Duplicar en este grupo'), run: async () => { const nc = await api('POST', '/api/consoles', { name: c.name + ' 2', groupId: c.groupId, model: c.model, enforceMd: c.enforceMd, autoRenew: c.autoRenew }); select(nc.id); } },
    { text: c.archived ? T('Desarchivar') : T('Archivar'), run: () => api('PUT', `/api/consoles/${c.id}`, { archived: !c.archived }) },
    '-',
    { text: T('Abrir carpeta en Finder'), run: () => openPath('consoles', c.id, 'folder') },
    { text: T('Abrir el md de contexto'), run: () => openPath('consoles', c.id, 'md') },
    { text: T('Copiar ruta del md'), run: () => navigator.clipboard.writeText(c.mdPathAbs).then(() => toast(T('Ruta copiada'))) },
    ...(others.length ? ['-', { label: T('Mover a') }, ...others.map((g) => ({ text: g.name, dot: g.color,
      run: () => { if (confirm(T`¿Mover «${c.name}» a «${g.name}»? Su md y su carpeta de trabajo no se mueven.`)) api('PUT', `/api/consoles/${c.id}`, { groupId: g.id }); } }))] : []),
  ], x, y);
}
function groupMenu(g, x, y) {
  if (!g) return;
  const list = S.consoles.filter((c) => c.groupId === g.id && !c.archived);
  const stopped = list.filter((c) => c.runtime.status !== 'running');
  showMenu([
    { text: T('Nueva consola'), run: () => consoleDialog(null, g.id) },
    { text: T`Abrir todas (${stopped.length})`, disabled: !stopped.length, run: () => stopped.forEach((c) => api('POST', `/api/consoles/${c.id}/start`, { mode: 'auto' }).catch(() => {})) },
    '-',
    { text: T('Editar grupo…'), run: () => groupDialog(g) },
    { text: T('Abrir carpeta en Finder'), run: () => openPath('groups', g.id) },
    { text: g.collapsed ? T('Desplegar') : T('Plegar'), disabled: list.length < 2, run: () => { toggleGroup(g); renderTree(); } },
  ], x, y);
}

// ------------------------------------------------------------ arrastrar para ordenar
(() => {
  let drag = null; // { kind: 'group'|'console', id, groupId }
  const clear = () => $$('#tree .drop-before').forEach((el) => el.classList.remove('drop-before'));
  $('#tree').addEventListener('dragstart', (e) => {
    const c = e.target.closest?.('.grp-list [data-con]');
    const g = e.target.closest?.('[data-grp]');
    if (c) drag = { kind: 'console', id: c.dataset.con, groupId: con(c.dataset.con)?.groupId };
    else if (g) drag = { kind: 'group', id: g.dataset.grp };
    else return;
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag.id);
  });
  const target = (e) => {
    if (!drag) return null;
    if (drag.kind === 'console') {
      const row = e.target.closest('.grp-list [data-con]');
      if (row && con(row.dataset.con)?.groupId === drag.groupId) return { el: row, beforeId: row.dataset.con };
      const g = e.target.closest('[data-grp]');
      if (g?.dataset.grp === drag.groupId) return { el: null, beforeId: null };
      return null;
    }
    const g = e.target.closest('[data-grp]');
    return g ? { el: g, beforeId: g.dataset.grp } : null;
  };
  $('#tree').addEventListener('dragover', (e) => {
    const t = target(e); if (!t) return;
    e.preventDefault(); clear(); if (t.el && t.beforeId !== drag.id) t.el.classList.add('drop-before');
  });
  $('#tree').addEventListener('dragleave', (e) => { if (!e.relatedTarget || !$('#tree').contains(e.relatedTarget)) clear(); });
  $('#tree').addEventListener('drop', (e) => {
    const t = target(e); clear(); if (!t || t.beforeId === drag.id) return;
    e.preventDefault();
    api('POST', '/api/order', drag.kind === 'group' ? { group: drag.id, beforeId: t.beforeId } : { console: drag.id, beforeId: t.beforeId }).catch((er) => toast(er.message, true));
  });
  $('#tree').addEventListener('dragend', () => { drag = null; clear(); });
})();

// ------------------------------------------------------------ ancho de la barra
(() => {
  const w = localGet('sideW'); if (w) $('#app').style.setProperty('--side-w', w);
  const rz = $('#side-resizer'); let on = false;
  rz.onmousedown = (e) => { on = true; rz.classList.add('drag'); document.body.style.userSelect = 'none'; e.preventDefault(); };
  rz.ondblclick = () => { $('#app').style.removeProperty('--side-w'); localSet('sideW', ''); fitActive(); };
  addEventListener('mousemove', (e) => { if (on) $('#app').style.setProperty('--side-w', Math.min(Math.max(e.clientX, 230), 460) + 'px'); });
  addEventListener('mouseup', () => {
    if (!on) return; on = false; rz.classList.remove('drag'); document.body.style.userSelect = '';
    localSet('sideW', $('#app').style.getPropertyValue('--side-w')); fitActive();
  });
})();

// ------------------------------------------------------------ consola activa
function select(id) {
  if (S.mdDirty && !confirm(T('Tienes cambios sin guardar en el md. ¿Descartarlos?'))) return;
  S.mdDirty = false;
  S.activeId = id; localSet('activeId', id || '');
  const g = id && grp(con(id)?.groupId);
  if (g?.collapsed) { g.collapsed = false; api('PUT', `/api/groups/${g.id}`, { collapsed: false }).catch(() => {}); }
  attention.delete(id); syncAttention(); renderMain();
}

function renderMain() {
  const c = S.activeId && con(S.activeId);
  $('#empty').hidden = !!c;
  $('#console-view').hidden = !c;
  if (!c) return;
  renderHead();
  showTerm(c.id);
  loadMd(false);
}

function renderHead() {
  const c = con(S.activeId); if (!c) return;
  const g = grp(c.groupId); const r = c.runtime;
  $('#console-view').style.setProperty('--gc', g?.color || '#8b5cf6');
  $('#cv-av').textContent = mono(g?.name);
  $('#cv-group').textContent = g?.name || '—';
  $('#cv-name').textContent = c.name;
  $('.cv-id').title = `${short(c.cwd)}\n${c.currentSessionId ? T`Sesión ${c.currentSessionId.slice(0, 8)} · ${c.sessions.length} en total` + (c.renewals ? T` · renovaciones: ${c.renewals}` : '') : T('Sin sesión')}`;
  $('#btn-folder').title = T`Abrir ${short(c.cwd)} en Finder`;
  const [st, label] = statusOf(c);
  const s = $('#cv-status'); s.className = 'status ' + st; s.textContent = label;
  const m = modelOf(c);
  $('#cv-model-kind').textContent = { live: T('Modelo en uso'), last: T('Último modelo'), next: r.status === 'running' ? T('Modelo elegido') : T('Iniciará con') }[m.kind];
  $('#cv-model-name').textContent = niceModel(m.id) || T('Predeterminado');
  $('#cv-model').title = `${m.id || T('El predeterminado de Claude Code')}\n${T`Clic para configurar la consola`}`;

  const p = r.pct; const cls = pctClass(p);
  $('#cv-ctx').className = 'fact ctx ' + cls;
  $('#cv-ctx-fill').style.width = Math.min(p, 100) + '%';
  $('#cv-ctx-label').textContent = r.ctx ? T`${fmtK(r.ctx.tokens)} de ${fmtK(r.limit)}` : '';
  $('#cv-ctx-pct').textContent = r.ctx ? `${p}%` : '—';

  const running = r.status === 'running';
  const start = $('#btn-start');
  start.hidden = running;
  start.textContent = c.currentSessionId ? T('Reanudar') : T('Iniciar');
  $('#btn-stop').hidden = !running;
  const rb = $('#btn-renew');
  rb.disabled = !!r.renew || (!c.currentSessionId);
  rb.className = 'btn' + (cls ? ' hot' : '');

  const b = $('#cv-banner');
  if (r.renew === 'handoff') {
    b.hidden = false; b.className = 'banner info';
    b.innerHTML = `<span>${T`Claude está escribiendo el traspaso en el md. Cuando termine, la sesión se cierra y se abre una nueva que retoma desde el archivo.`}</span>
      <button class="btn" data-act="renew-force">${T`Renovar ya sin esperar`}</button><button class="btn ghost" data-act="renew-cancel">${T`Cancelar`}</button>`;
  } else if (r.renew === 'restarting') {
    b.hidden = false; b.className = 'banner info'; b.textContent = T('Abriendo la sesión nueva desde el md…');
  } else if (cls === 'bad' && r.ctx) {
    b.hidden = false; b.className = 'banner warn';
    b.innerHTML = `<span>${T`El contexto va en <b>${p}%</b>. Conviene renovar: Claude deja todo en el md y sigue en una sesión limpia.`}</span>
      <button class="btn" data-act="renew">${T`Renovar ahora`}</button>`;
  } else b.hidden = true;
  renderFresh();
}
$('#cv-banner').addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
  if (a === 'renew') renew();
  if (a === 'renew-force') api('POST', `/api/consoles/${S.activeId}/renew`, { force: true });
  if (a === 'renew-cancel') api('POST', `/api/consoles/${S.activeId}/renew-cancel`);
});

function renderFresh() {
  const c = con(S.activeId); if (!c) return;
  const r = c.runtime; const el = $('#md-fresh');
  const stale = r.turnStartedAt && r.mdMtime && r.mdMtime < r.turnStartedAt && !r.busy;
  el.className = 'md-fresh' + (stale ? ' stale' : '') + (Date.now() - (r.mdMtime || 0) < 4000 ? ' flash' : '');
  el.textContent = T`Actualizado ${ago(r.mdMtime)}` + (stale ? T(' · sin cambios en el último turno') : c.enforceMd === false ? T(' · no obligatorio') : '');
}
setInterval(renderFresh, 15000);

// ------------------------------------------------------------ terminal
function showTerm(id) {
  for (const [k, t] of terms) t.el.hidden = k !== id;
  let t = terms.get(id);
  if (!t) {
    const el = document.createElement('div'); el.className = 'term';
    $('#term-wrap').appendChild(el);
    const term = new Terminal({
      fontFamily: '"SF Mono", Menlo, "JetBrains Mono", monospace', fontSize: 13, lineHeight: 1.15,
      cursorBlink: true, scrollback: 20000, allowProposedApi: true, macOptionIsMeta: true,
      theme: { background: '#0f1014', foreground: '#e6e8ee', cursor: '#a28bff', selectionBackground: '#7c5cff55',
        black: '#1b1e26', brightBlack: '#5d6272' },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit); term.open(el);
    term.onData((d) => wsSend({ type: 'input', id, data: d }));
    t = { term, fit, el, attached: false };
    terms.set(id, t);
  }
  t.el.hidden = false;
  attach(id);
  requestAnimationFrame(() => { fitActive(); t.term.focus(); });
}
function attach(id) {
  const t = terms.get(id); if (!t || t.attached) return;
  t.attached = true; wsSend({ type: 'attach', id });
}
function fitActive() {
  const t = terms.get(S.activeId); if (!t || t.el.hidden) return;
  try { t.fit.fit(); } catch {}
  wsSend({ type: 'resize', id: S.activeId, cols: t.term.cols, rows: t.term.rows });
}
new ResizeObserver(() => fitActive()).observe($('#term-wrap'));

$('#btn-start').onclick = async () => {
  const c = con(S.activeId); const t = terms.get(c.id);
  try { await api('POST', `/api/consoles/${c.id}/start`, { mode: 'auto', cols: t?.term.cols, rows: t?.term.rows }); t?.term.focus(); }
  catch (e) { toast(e.message, true); }
};
$('#btn-stop').onclick = () => {
  if (confirm(T('¿Detener esta sesión? Podrás reanudarla después.'))) api('POST', `/api/consoles/${S.activeId}/stop`);
};
function renew() {
  const c = con(S.activeId);
  const running = c.runtime.status === 'running';
  const msg = running
    ? T('Claude va a escribir el traspaso completo en el md; al terminar se cierra esta sesión y se abre una nueva que retoma desde el archivo. ¿Continuar?')
    : T('La sesión está detenida: se abrirá una sesión nueva que retoma desde el md actual. ¿Continuar?');
  if (confirm(msg)) api('POST', `/api/consoles/${c.id}/renew`, {}).catch((e) => toast(e.message, true));
}
$('#btn-renew').onclick = renew;

// ------------------------------------------------------------ md
async function loadMd(fromWatch) {
  const id = S.activeId; if (!id) return;
  const j = await api('GET', `/api/consoles/${id}/md`).catch(() => null);
  if (!j || id !== S.activeId) return;
  $('#md-path').textContent = j.path.split('/').pop(); $('#md-path').title = short(j.path);
  $('#md-view').innerHTML = j.text.trim() ? marked.parse(j.text) : '<p class="dim">${T`El archivo está vacío.`}</p>';
  if (!S.mdDirty) $('#md-text').value = j.text;
  else if (fromWatch) toast(T('Claude actualizó el md mientras lo editabas: guarda o recarga.'), true);
  const c = con(id); if (c) { c.runtime.mdMtime = j.mtime; renderFresh(); }
}
$$('[data-mdtab]').forEach((b) => b.onclick = () => {
  S.mdTab = b.dataset.mdtab;
  $$('[data-mdtab]').forEach((x) => x.classList.toggle('on', x === b));
  $('#md-view').hidden = S.mdTab !== 'view'; $('#md-edit').hidden = S.mdTab !== 'edit';
});
$('#md-text').addEventListener('input', () => { S.mdDirty = true; });
$('#btn-md-save').onclick = async () => {
  await api('PUT', `/api/consoles/${S.activeId}/md`, { text: $('#md-text').value });
  S.mdDirty = false; toast(T('md guardado')); loadMd(false);
};
$('#btn-md-toggle').onclick = () => {
  const body = $('#cv-body'); body.classList.toggle('no-md');
  localSet('mdHidden', body.classList.contains('no-md') ? '1' : '');
  setTimeout(fitActive, 30);
};
if (localGet('mdHidden')) $('#cv-body').classList.add('no-md');
const mdW = localGet('mdW'); if (mdW) $('#cv-body').style.setProperty('--md-w', mdW);
(() => { // arrastrar el divisor
  const rz = $('#resizer'); let drag = false;
  rz.onmousedown = () => { drag = true; rz.classList.add('drag'); document.body.style.userSelect = 'none'; };
  addEventListener('mousemove', (e) => {
    if (!drag) return;
    const box = $('#cv-body').getBoundingClientRect();
    const w = Math.min(Math.max(box.right - e.clientX, 260), box.width - 360);
    $('#cv-body').style.setProperty('--md-w', w + 'px');
  });
  addEventListener('mouseup', () => {
    if (!drag) return; drag = false; rz.classList.remove('drag'); document.body.style.userSelect = '';
    localSet('mdW', $('#cv-body').style.getPropertyValue('--md-w')); fitActive();
  });
})();

// ------------------------------------------------------------ diálogos
function openDialog({ title, body, ok = T('Guardar'), danger, onDanger, onOk }) {
  const d = $('#dlg');
  $('#dlg-title').textContent = title; $('#dlg-body').innerHTML = body; $('#dlg-err').textContent = '';
  $('#dlg-ok').textContent = ok;
  const dz = $('#dlg-danger'); dz.hidden = !danger; dz.textContent = danger || '';
  dz.onclick = async () => { try { if (await onDanger()) d.close(); } catch (e) { $('#dlg-err').textContent = e.message; } };
  $('#dlg-cancel').onclick = () => d.close();
  $('#dlg-form').onsubmit = async (e) => {
    e.preventDefault();
    try { await onOk(new FormData($('#dlg-form'))); d.close(); } catch (err) { $('#dlg-err').textContent = err.message; }
  };
  d.showModal();
  $('#dlg-body input[type=text]')?.focus();
}
const colorPicker = (cur) => `<div class="colors">${COLORS.map((c) => `<label style="background:${c}"><input type="radio" name="color" value="${c}" ${c === cur ? 'checked' : ''}><i></i></label>`).join('')}</div>`;

async function groupDialog(g) {
  const { root, folders } = await api('GET', '/api/company-folders').catch(() => ({ root: '', folders: [] }));
  const R = short(root).replace(/\/$/, '');
  openDialog({
    title: g ? T('Editar grupo') : T('Nuevo grupo'),
    body: `
      <label class="field"><span>${T`Nombre`}</span><input type="text" name="name" value="${esc(g?.name)}" placeholder="${T`Ej.: Acme, Mi tienda, Blog…`}" required></label>
      <div class="field"><span>Color</span>${colorPicker(g?.color || COLORS[S.groups.length % COLORS.length])}</div>
      <label class="field"><span>${T`Carpeta de la empresa (obligatoria)`}</span>
        <input type="text" name="cwd" list="company-folders" value="${esc(g ? short(g.cwd) : '')}" placeholder="${esc(R)}/&lt;${T`empresa`}&gt;" required>
        <datalist id="company-folders">${folders.map((f) => `<option value="${esc(R + '/' + f)}">`).join('')}</datalist>
        <small>${T`Se llena sola con la carpeta raíz (${esc(R)}) y el nombre. Puedes elegir una carpeta que ya exista`}${folders.length ? ` (${folders.slice(0, 6).map(esc).join(', ')}${folders.length > 6 ? '…' : ''})` : ''}. ${T`Si no existe, se crea. Aquí arrancan sus consolas.`}</small></label>
      <div class="field"><span>${T`Estructura de la carpeta`}</span><pre class="tree-preview" id="tree-preview"></pre>
        <small>${T`Se crean las subcarpetas que falten; lo que ya exista no se toca. La estructura se cambia en Ajustes.`}</small></div>`,
    danger: g ? T('Eliminar grupo') : null,
    onDanger: async () => { if (!confirm(T`¿Eliminar el grupo «${g.name}»?`)) return false; await api('DELETE', `/api/groups/${g.id}`); return true; },
    onOk: async (f) => {
      const body = { name: f.get('name'), color: f.get('color') || COLORS[0], cwd: f.get('cwd').trim() };
      if (!body.cwd) throw new Error(T('Indica la carpeta de la empresa.'));
      if (g) await api('PUT', `/api/groups/${g.id}`, body); else await api('POST', '/api/groups', body);
    },
  });
  // Mientras no la toquen a mano, la carpeta sigue al nombre; elegir una existente pone el nombre.
  const name = $('#dlg-body [name=name]'); const cwd = $('#dlg-body [name=cwd]');
  let manual = !!g;
  const preview = () => {
    const base = (cwd.value.trim() || `${R}/<${T('empresa')}>`).replace(/\/$/, '');
    const subs = [...new Set([S.settings.contextFolder || 'contexto', ...(S.settings.companyFolders || [])])];
    $('#tree-preview').textContent = `${base}/\n` + subs.map((f, i) => `${i === subs.length - 1 ? '└─' : '├─'} ${f}/${f === (S.settings.contextFolder || 'contexto') ? T('   ← md de las consolas') : ''}`).join('\n');
  };
  name.addEventListener('input', () => { if (!manual && R) cwd.value = name.value.trim() ? `${R}/${name.value.trim()}` : ''; preview(); });
  cwd.addEventListener('input', () => {
    manual = true;
    const hit = folders.find((f) => cwd.value === `${R}/${f}`);
    if (hit && !name.value.trim()) name.value = hit;
    preview();
  });
  preview();
}

function consoleDialog(c, groupId) {
  if (!S.groups.length) { toast(T('Primero crea un grupo')); return groupDialog(null); }
  const gid = c?.groupId || groupId || S.groups[0].id;
  const sessions = (c?.sessions || []).slice().reverse().map((s) => `<div class="${s.id === c.currentSessionId ? 'cur' : ''}">
      <span class="mono">${s.id.slice(0, 8)}</span><span>${new Date(s.startedAt).toLocaleString(LOC, { dateStyle: 'short', timeStyle: 'short' })}${s.endedAt ? ' → ' + new Date(s.endedAt).toLocaleTimeString(LOC, { timeStyle: 'short' }) : ''}</span><span class="dim">${esc(T(s.reason))}</span></div>`).join('');
  const list = S.models?.length ? S.models : FALLBACK_MODELS;
  const cur = c?.model || '';
  if (cur && !list.some((m) => m.id === cur)) list.push({ id: cur, label: cur, group: T('Versión concreta') });
  const groups = [...new Set(list.map((m) => m.group || ''))];
  const models = groups.map((g) => {
    const opts = list.filter((m) => (m.group || '') === g).map((m) => `<option value="${esc(m.id)}" ${cur === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
    return g ? `<optgroup label="${esc(g)}">${opts}</optgroup>` : opts;
  }).join('');
  openDialog({
    title: c ? T('Configurar consola') : T('Nueva consola'),
    body: `
      <div class="row2">
        <label class="field"><span>${T`Nombre`}</span><input type="text" name="name" value="${esc(c?.name)}" placeholder="${T`Ej.: Página web`}" required></label>
        <label class="field"><span>${T`Grupo`}</span><select name="groupId">${S.groups.map((g) => `<option value="${g.id}" ${g.id === gid ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>${T`Modelo`}</span><select name="model">${models}</select>
        <small>${T`La ventana de contexto se ajusta sola al modelo (1M en los modelos actuales).`}${c?.runtime?.status === 'running' ? T(' El cambio aplica la próxima vez que se inicie o renueve.') : ''}</small></label>
      ${c ? '' : `<label class="field"><span>${T`Objetivo (opcional)`}</span><textarea name="objective" placeholder="${T`Queda escrito en el md para que Claude lo tenga presente.`}">${esc(c?.objective)}</textarea></label>`}
      <label class="check"><input type="checkbox" name="enforceMd" ${c?.enforceMd === false ? '' : 'checked'}>
        <span>${T`Exigir que Claude actualice el md en cada turno`}<small>${T`Si termina un turno sin tocarlo, el hook lo detiene y le pide actualizarlo.`}</small></span></label>
      <label class="check"><input type="checkbox" name="autoRenew" ${c?.autoRenew ? 'checked' : ''}>
        <span>${T`Renovar sola al pasar el ${S.settings.renewPct}% de contexto`}<small>${T`Al final de un turno, si se supera el umbral, hace el traspaso y abre la sesión nueva sin preguntar.`}</small></span></label>
      ${c ? `<label class="check"><input type="checkbox" name="archived" ${c.archived ? 'checked' : ''}><span>${T`Archivada`}<small>${T`Se oculta de la lista (activa «Ver archivadas» para verla).`}</small></span></label>
        <div class="field"><span>${T`Sesiones (${c.sessions.length})`}</span><div class="sessions">${sessions || '<div class="none">${T`Sin sesiones aún`}</div>'}</div></div>
        <details class="advanced"><summary>${T`Avanzado`}</summary>
          <label class="field"><span>${T`Carpeta de trabajo`}</span><input type="text" name="cwd" list="cwd-options" value="${esc(short(c.cwd))}">
            <datalist id="cwd-options"></datalist><small>${T`Por defecto la carpeta de la empresa; puede ser una subcarpeta como repo/.`}</small></label>
          <label class="field"><span>${T`Archivo md de contexto`}</span><input type="text" name="mdPath" value="${esc(short(c.mdPath))}"></label>
          <div class="row2">
            <label class="field"><span>${T`Argumentos extra de claude`}</span><input type="text" name="extraArgs" value="${esc(c.extraArgs)}" placeholder="--effort high"></label>
            <label class="field"><span>${T`Ventana de contexto (tokens)`}</span><input type="number" name="contextLimit" value="${c.contextLimit || ''}" placeholder="${T`automática: ${fmtK(c.runtime.limit)}`}"></label>
          </div>
        </details>` : ''}`,
    ok: c ? T('Guardar') : T('Crear consola'),
    danger: c ? T('Eliminar consola') : null,
    onDanger: async () => {
      if (!confirm(T`¿Eliminar la consola «${c.name}»? El md NO se borra (${short(c.mdPath)}).`)) return false;
      await api('DELETE', `/api/consoles/${c.id}`); if (S.activeId === c.id) select(null); return true;
    },
    onOk: async (f) => {
      const body = { name: f.get('name'), groupId: f.get('groupId'), model: f.get('model') || '',
        enforceMd: !!f.get('enforceMd'), autoRenew: !!f.get('autoRenew') };
      if (c) {
        body.archived = !!f.get('archived');
        const cwd = f.get('cwd').trim(); const md = f.get('mdPath').trim();
        if (cwd) body.cwd = cwd; if (md) body.mdPath = md;
        body.extraArgs = f.get('extraArgs').trim(); body.contextLimit = Number(f.get('contextLimit')) || 0;
        await api('PUT', `/api/consoles/${c.id}`, body);
      } else {
        body.objective = f.get('objective') || '';
        const nc = await api('POST', '/api/consoles', body);
        if (!con(nc.id)) S.consoles.push(nc); select(nc.id);
      }
    },
  });
  if (c) { // sugerir la carpeta de la empresa y sus subcarpetas
    api('GET', `/api/groups/${c.groupId}/subdirs`).then((j) => {
      const b = short(j.base).replace(/\/$/, '');
      $('#cwd-options').innerHTML = [b, ...j.subdirs.map((d) => `${b}/${d}`)].map((v) => `<option value="${esc(v)}">`).join('');
    }).catch(() => {});
  }
}

function settingsDialog() {
  const s = S.settings;
  openDialog({
    title: T('Ajustes generales'),
    body: `
      <label class="field"><span>${T('Idioma')}</span><select name="language"><option value="es" ${LANG === 'es' ? 'selected' : ''}>Español</option><option value="en" ${LANG === 'en' ? 'selected' : ''}>English</option></select></label>
      <label class="field"><span>${T`Carpeta raíz de empresas`}</span><input type="text" name="companiesRoot" value="${esc(s.companiesRoot)}" placeholder="${LANG === 'en' ? '~/Documents/projects' : '~/Documents/empresas'}">
        <small>${T`Cada grupo nuevo propone &lt;raíz&gt;/&lt;nombre del grupo&gt; como su carpeta.`}</small></label>
      <div class="row2">
        <label class="field"><span>${T`Subcarpetas de cada empresa`}</span><input type="text" name="companyFolders" value="${esc((s.companyFolders || []).join(', '))}" placeholder="${LANG === 'en' ? 'context, repo, docs' : 'contexto, repo, manuales, documentos'}">
          <small>${T`Separadas por coma. Se crean al crear o editar un grupo.`}</small></label>
        <label class="field"><span>${T`Subcarpeta de los md`}</span><input type="text" name="contextFolder" value="${esc(s.contextFolder || 'contexto')}" placeholder="${LANG === 'en' ? 'context' : 'contexto'}"></label>
      </div>
      <label class="field"><span>${T`Argumentos de claude para todas las consolas`}</span><input type="text" name="defaultArgs" value="${esc(s.defaultArgs)}" placeholder="--effort high">
        <small>${T`Se agregan a cada sesión (además de los argumentos propios de la consola).`}</small></label>
      <label class="check"><input type="checkbox" name="skipPermissions" ${s.skipPermissions ? 'checked' : ''}>
        <span>${T`Trabajar sin pedir permisos`}<small>${T`Abre Claude con <code>--dangerously-skip-permissions</code> y marca la carpeta como de confianza: ejecuta comandos y edita archivos sin preguntarte. Actívalo solo si confías en lo que hay en esas carpetas. Aplica la próxima vez que se abra cada consola.`}</small></span></label>
      <div class="row2">
        <label class="field"><span>${T`Aviso (amarillo) desde %`}</span><input type="number" name="warnPct" value="${s.warnPct}"></label>
        <label class="field"><span>${T`Renovar (rojo) desde %`}</span><input type="number" name="renewPct" value="${s.renewPct}"></label>
      </div>`,
    danger: T('Apagar plataforma'),
    onDanger: async () => {
      const running = S.consoles.filter((c) => c.runtime.status === 'running').length;
      if (!confirm(running ? T`Hay ${running} consola(s) corriendo: se cerrarán y luego podrás reanudarlas. ¿Apagar?` : T('¿Apagar la plataforma?'))) return false;
      S.off = true; await api('POST', '/api/shutdown');
      try { window.webkit?.messageHandlers?.consolas?.postMessage('shutdown'); } catch {}
      document.body.innerHTML = '<div style="display:grid;place-items:center;height:100vh;color:#8b90a0;font:15px -apple-system,sans-serif;text-align:center">' + T('Plataforma apagada.') + '<br><br>' + T('Ábrela de nuevo desde la app «Consolas de Claude» o con npm start.') + '</div>';
      return true;
    },
    onOk: async (f) => api('PUT', '/api/settings', { language: f.get('language'), companiesRoot: f.get('companiesRoot').trim() || s.companiesRoot,
      companyFolders: f.get('companyFolders'), contextFolder: f.get('contextFolder').trim().replace(/^\/+|\/+$/g, '') || 'contexto', defaultArgs: f.get('defaultArgs').trim(), skipPermissions: !!f.get('skipPermissions'),
      warnPct: Number(f.get('warnPct')) || 70, renewPct: Number(f.get('renewPct')) || 85 }),
  });
}

$('#btn-new-group').onclick = () => groupDialog(null);
$('#btn-empty-group').onclick = () => groupDialog(null);
$('#btn-empty-console').onclick = () => consoleDialog(null);
$('#btn-settings').onclick = settingsDialog;
async function rulesDialog() {
  const j = await api('GET', '/api/rules').catch((e) => { toast(e.message, true); return null; });
  if (!j) return;
  openDialog({
    title: T('Reglas generales'),
    body: `<p class="dim" style="margin:0 0 10px">${T('Claude las sigue <b>siempre</b>, en todas las consolas de todos los grupos, por encima del md de contexto y del repo. Se aplican al iniciar, reanudar o renovar cada consola.')}</p>
      <textarea name="rules" class="rules-text" spellcheck="false">${esc(j.text)}</textarea>
      <small class="dim">${T`Archivo: ${esc(short(j.path))}`}</small>`,
    onOk: async (f) => { await api('PUT', '/api/rules', { text: f.get('rules') }); toast(T('Reglas guardadas')); },
  });
  $('#dlg').classList.add('wide');
  $('#dlg').addEventListener('close', () => $('#dlg').classList.remove('wide'), { once: true });
}
$('#btn-rules').onclick = rulesDialog;
$('#btn-edit-console').onclick = $('#cv-model').onclick = () => consoleDialog(con(S.activeId));
$('#btn-folder').onclick = () => openPath('consoles', S.activeId, 'folder');
// Los números ⌘1…⌘9 aparecen al mantener ⌘.
addEventListener('keydown', (e) => { if (e.key === 'Meta') document.body.classList.add('cmd'); });
for (const ev of ['keyup', 'blur']) addEventListener(ev, (e) => { if (ev === 'blur' || e.key === 'Meta') document.body.classList.remove('cmd'); });

connect();
