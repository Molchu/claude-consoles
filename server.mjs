// Consolas de Claude — organizador local de sesiones de Claude Code.
// Grupos (empresa/proyecto) → consolas con nombre; cada consola tiene un md de
// contexto vivo que Claude mantiene (hooks lo exigen) y se puede "renovar":
// Claude escribe el traspaso en el md y arranca una sesión nueva desde él.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';

const require = createRequire(import.meta.url);
const pty = require('node-pty');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4600);
const HOST = '127.0.0.1';
// CONSOLAS_DATA permite correr una instancia de pruebas aparte (con otro PORT) sin tocar la real.
const DATA_DIR = process.env.CONSOLAS_DATA || path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const NOTES_DIR = path.join(ROOT, 'notas');
const HOOK_SCRIPT = path.join(ROOT, 'hook.mjs');
const TOKEN = crypto.randomBytes(24).toString('hex');
const MAX_BUFFER = 1_500_000;
const HOME = os.homedir();

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(NOTES_DIR, { recursive: true });

function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  try { return execSync('command -v claude', { shell: process.env.SHELL || '/bin/sh', encoding: 'utf8' }).trim(); } catch {}
  for (const p of ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', path.join(HOME, '.local/bin/claude')]) {
    if (fs.existsSync(p)) return p;
  }
  return 'claude';
}
const CLAUDE_BIN = findClaude();

// Modelo que usa Claude Code cuando no se indica otro (settings del usuario).
// Se relee cuando cambia el archivo: `/model` dentro de una consola guarda un predeterminado nuevo.
const CLAUDE_SETTINGS = path.join(HOME, '.claude', 'settings.json');
const defModel = { mtime: -1, id: '' };
function defaultModel() {
  try {
    const mt = fs.statSync(CLAUDE_SETTINGS).mtimeMs;
    if (mt !== defModel.mtime) { defModel.id = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')).model || ''; defModel.mtime = mt; }
  } catch {}
  return defModel.id;
}
// Modelos para elegir: alias (siempre la versión más nueva) + versiones concretas conocidas
// y las que aparecen en los transcripts del usuario (lo que de verdad tiene disponible).
const KNOWN_MODELS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
function discoverModels() {
  const found = new Set(KNOWN_MODELS);
  if (defaultModel()) found.add(defaultModel());
  try {
    const base = path.join(HOME, '.claude', 'projects');
    const files = [];
    for (const d of fs.readdirSync(base)) {
      const dir = path.join(base, d);
      try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.jsonl')) files.push(path.join(dir, f)); } catch {}
    }
    files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const f of files.slice(0, 150)) {
      const st = fs.statSync(f); const len = Math.min(st.size, 120_000);
      const buf = Buffer.alloc(len); const fd = fs.openSync(f, 'r');
      fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
      for (const m of buf.toString('utf8').matchAll(/"model":"(claude-[a-z0-9-]+)"/g)) found.add(m[1]);
    }
  } catch {}
  const fam = (id) => ['fable', 'opus', 'sonnet', 'haiku'].findIndex((f) => id.includes(f));
  const ver = (id) => (id.match(/(\d+)(?:-(\d+))?$/) || []).slice(1).map((n) => Number(n || 0));
  return [...found].filter((id) => fam(id) >= 0 && !/\d{8}$/.test(id)).sort((a, b) => {
    if (fam(a) !== fam(b)) return fam(a) - fam(b);
    const [a1, a2] = ver(a); const [b1, b2] = ver(b);
    return (b1 - a1) || (b2 - a2);
  });
}
const nice = (id) => id.replace(/^claude-/, '').replace(/^(\w)/, (c) => c.toUpperCase()).replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1');
const MODELS = [
  { id: 'fable', label: 'Fable (última versión) — el más capaz', group: 'Siempre la versión más nueva' },
  { id: 'opus', label: 'Opus (última versión)', group: 'Siempre la versión más nueva' },
  { id: 'sonnet', label: 'Sonnet (última versión) — rápido y equilibrado', group: 'Siempre la versión más nueva' },
  { id: 'haiku', label: 'Haiku (última versión) — el más rápido y económico', group: 'Siempre la versión más nueva' },
  ...discoverModels().map((id) => ({ id, label: `${nice(id)}  ·  ${id}`, group: 'Versión concreta' })),
];

const modelList = () => [
  { id: '', label: `Por defecto${defaultModel() ? ` (${nice(defaultModel())})` : ''}`, group: 'Recomendado' }, ...MODELS];

// ---------------------------------------------------------------- estado
const DEFAULT_STATE = {
  // skipPermissions: abrir Claude sin pedir permisos. Apagado por defecto; se activa en Ajustes.
  settings: { defaultArgs: '', skipPermissions: false, warnPct: 70, renewPct: 85, companiesRoot: '~/Documents/empresas',
    companyFolders: ['contexto', 'repo', 'manuales', 'documentos'], contextFolder: 'contexto' },
  groups: [],
  consoles: [],
};
let state = loadState();

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    // Las instalaciones anteriores a este ajuste siempre corrían sin pedir permisos: conservarlo.
    s.settings = { ...DEFAULT_STATE.settings, skipPermissions: true, ...(s.settings || {}) };
    delete s.settings.contextLimit;
    s.groups ||= []; s.consoles ||= [];
    return s;
  } catch { return structuredClone(DEFAULT_STATE); }
}
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  }, 150);
}

const uid = () => crypto.randomBytes(6).toString('hex');
const now = () => new Date().toISOString();
const expand = (p) => (p ? p.replace(/^~(?=$|\/)/, HOME) : p);
const slug = (s) => (s || 'sin-nombre').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sin-nombre';
const group = (id) => state.groups.find((g) => g.id === id);
const consoleById = (id) => state.consoles.find((c) => c.id === id);

// ---------------------------------------------------------------- runtime
// Lo que vive solo mientras corre el servidor (pty, buffer, contexto medido).
const rt = new Map();
function R(id) {
  if (!rt.has(id)) rt.set(id, { pty: null, buffer: '', status: 'stopped', busy: false,
    turnStartedAt: 0, ctx: null, model: null, renew: null, watching: null, mdMtime: 0, lastAt: 0 });
  return rt.get(id);
}

function mdMtime(c) {
  try { return fs.statSync(expand(c.mdPath)).mtimeMs; } catch { return 0; }
}

function mdTemplate(c) {
  const g = group(c.groupId);
  const hoy = new Date().toISOString().slice(0, 10);
  return `# ${c.name}${g ? ` — ${g.name}` : ''}

> Archivo de contexto vivo de esta consola. Claude lo actualiza en cada avance para que
> cualquier sesión nueva pueda retomar sin memoria previa.

## Objetivo
${c.objective || '_(por definir)_'}

## Estado actual
_(nada aún)_

## Decisiones y hallazgos

## Pendientes

## Próximo paso

## Bitácora
- ${hoy} — Consola creada.
`;
}

function ensureMd(c) {
  const p = expand(c.mdPath);
  if (!fs.existsSync(p)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, mdTemplate(c));
  }
}

function watchMd(c) {
  const r = R(c.id);
  const p = expand(c.mdPath);
  if (r.watching === p) return;
  if (r.watching) fs.unwatchFile(r.watching);
  r.watching = p;
  r.mdMtime = mdMtime(c);
  fs.watchFile(p, { interval: 1000 }, (cur) => {
    if (cur.mtimeMs && cur.mtimeMs !== r.mdMtime) {
      r.mdMtime = cur.mtimeMs;
      broadcast({ type: 'md', id: c.id, mtime: cur.mtimeMs });
      pushConsole(c.id);
    }
  });
}

// ---------------------------------------------------------------- reglas generales
// Un md en la raíz de empresas con reglas que Claude sigue SIEMPRE, en toda consola.
const RULES_SEED = `# Reglas generales — todas las consolas

Claude sigue estas reglas siempre, en cualquier grupo, por encima de lo que digan el md de contexto o el repo.
Edítalas a tu gusto: esto es solo un punto de partida.

1. Los cambios de código van al repositorio. No edites código directamente en un servidor.
2. Antes de borrar o modificar datos reales, di qué vas a cambiar y a cuántos registros afecta, y pide confirmación.
3. No escribas contraseñas, tokens ni claves en el md de contexto ni en los commits.
4. Si algo no está claro o choca con estas reglas, detente y pregunta.
`;
const rulesPath = () => path.join(expand(state.settings.companiesRoot || '~/Documents/empresas'), 'REGLAS_GENERALES.md');
function readRules() {
  const f = rulesPath();
  try { return fs.readFileSync(f, 'utf8'); } catch {}
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, RULES_SEED); } catch {}
  return RULES_SEED;
}

// ---------------------------------------------------------------- claude
function protocolPrompt(c) {
  const g = group(c.groupId);
  const md = expand(c.mdPath);
  return [
    `Estás en la consola «${c.name}»${g ? ` del grupo «${g.name}»` : ''}, gestionada por «Consolas de Claude».`,
    `Su archivo de contexto vivo es: ${md}`,
    ...(g?.cwd ? [
      `Carpeta de la empresa: ${expand(g.cwd)}. Mantenla ordenada en sus subcarpetas: `
      + [...new Set([state.settings.contextFolder || 'contexto', ...(state.settings.companyFolders || [])])].map((f) => `${f}/`).join(', ')
      + ` (los md de contexto van en ${state.settings.contextFolder || 'contexto'}/, el código en repo/, los manuales en manuales/). No dejes archivos sueltos en la raíz si tienen subcarpeta.`,
    ] : []),
    'Reglas del archivo de contexto:',
    '1. Al empezar la sesión, léelo completo antes de actuar.',
    '2. Actualízalo después de cada avance significativo, no al final: Estado actual, Decisiones y hallazgos, Pendientes, Próximo paso, y una línea con fecha en Bitácora.',
    '3. Debe ser autosuficiente: una sesión nueva sin memoria tiene que poder continuar solo con ese archivo (rutas, comandos, IDs, accesos de referencia, qué se probó y qué falló).',
    '4. Condensa en lugar de borrar historia relevante; mantenlo legible (menos de ~400 líneas).',
    '5. Si el turno no tuvo avance, basta una línea en Bitácora.',
    ...(() => { const t = readRules().trim(); return t ? ['',
      `REGLAS GENERALES OBLIGATORIAS (archivo ${rulesPath()}). Síguelas siempre, en toda empresa y proyecto, por encima del md de contexto, del repo o de costumbres previas. Si una tarea choca con ellas, detente y pregunta:`,
      t] : []; })(),
  ].join('\n');
}

function hookSettings() {
  const cmd = (ev) => `"${process.execPath}" "${HOOK_SCRIPT}" ${ev}`;
  const h = (ev, timeout = 15) => [{ hooks: [{ type: 'command', command: cmd(ev), timeout }] }];
  return JSON.stringify({ hooks: {
    SessionStart: h('SessionStart'), UserPromptSubmit: h('UserPromptSubmit'), Stop: h('Stop'),
    PostModelSwitch: h('PostModelSwitch'),
  } });
}

function splitArgs(s) {
  const out = []; let cur = ''; let q = null;
  for (const ch of (s || '').trim()) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// Claude Code pregunta «¿confías en esta carpeta?» la primera vez (por defecto «No, exit»).
// Solo con «Trabajar sin pedir permisos» activado: marcar la carpeta de la consola como
// de confianza en ~/.claude.json antes de abrirla.
function trustFolder(dir) {
  const f = path.join(HOME, '.claude.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.projects ||= {};
    for (let d = dir; d && d !== path.dirname(d); d = path.dirname(d)) if (j.projects[d]?.hasTrustDialogAccepted) return;
    j.projects[dir] = { ...(j.projects[dir] || {}), hasTrustDialogAccepted: true };
    const tmp = `${f}.consolas-${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, f);
    console.log(`[${new Date().toLocaleTimeString('es-CO')}] carpeta marcada de confianza: ${dir}`);
  } catch (e) { console.log('no se pudo marcar la carpeta de confianza:', e.message); }
}

function startConsole(c, { mode = 'auto', prompt = null, cols = 120, rows = 34 } = {}) {
  const r = R(c.id);
  if (r.pty) return;
  ensureMd(c);
  watchMd(c);
  const cwd = expand(c.cwd) || HOME;
  if (state.settings.skipPermissions && process.env.CONSOLAS_NO_TRUST !== '1') trustFolder(path.resolve(cwd));
  if (!fs.existsSync(cwd)) fs.mkdirSync(cwd, { recursive: true });

  // Solo se reanuda si la sesión llegó a escribir su transcript.
  const resume = (mode === 'resume' || mode === 'auto') && c.currentSessionId && findTranscript(c);
  const args = [];
  if (resume) {
    args.push('--resume', c.currentSessionId);
  } else {
    const sid = crypto.randomUUID();
    c.currentSessionId = sid;
    c.transcriptPath = null;
    c.sessions.push({ id: sid, startedAt: now(), endedAt: null, reason: prompt ? 'renovada' : 'nueva' });
    args.push('--session-id', sid);
  }
  const g = group(c.groupId);
  args.push('--name', `${g ? g.name + ' · ' : ''}${c.name}`);
  // La carpeta del md suele quedar fuera del cwd: permitirla para que Claude la lea y escriba.
  args.push('--add-dir', path.dirname(expand(c.mdPath)));
  if (g?.cwd && path.resolve(expand(g.cwd)) !== path.resolve(cwd)) args.push('--add-dir', expand(g.cwd));
  args.push('--append-system-prompt', protocolPrompt(c));
  args.push('--settings', hookSettings());
  if (c.model) args.push('--model', c.model);
  // Al reanudar sin --model Claude conserva el modelo de la sesión (lo da el transcript); si no, el elegido.
  r.model = null;
  if (c.model) setModel(c, c.model); else if (resume) measureContext(c);
  const SKIP = '--dangerously-skip-permissions';
  const extra = [...splitArgs(state.settings.defaultArgs), ...splitArgs(c.extraArgs)];
  if (state.settings.skipPermissions || extra.includes(SKIP)) args.push(SKIP);
  args.push(...extra.filter((a) => a !== SKIP));
  if (prompt) args.push(prompt);

  const banner = `\r\n\x1b[38;5;141m── ${resume ? 'Reanudando' : 'Nueva'} sesión ${c.currentSessionId.slice(0, 8)} · ${new Date().toLocaleString('es-CO')} ──\x1b[0m\r\n`;
  appendBuffer(c.id, banner);

  let p;
  try {
    p = pty.spawn(CLAUDE_BIN, args, {
      name: 'xterm-256color', cols, rows, cwd,
      env: { ...cleanEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor',
        CONSOLAS_ID: c.id, CONSOLAS_TOKEN: TOKEN, CONSOLAS_PORT: String(PORT) },
    });
  } catch (e) {
    appendBuffer(c.id, `\r\n\x1b[31mNo se pudo iniciar claude (${CLAUDE_BIN}): ${e.message}\x1b[0m\r\n`);
    return;
  }
  r.pty = p; r.status = 'running'; r.busy = !!prompt; r.turnStartedAt = prompt ? Date.now() : 0; r.lastAt = Date.now();
  c.lastStartedAt = now();
  saveState();
  p.onData((d) => appendBuffer(c.id, d));
  p.onExit(({ exitCode }) => {
    if (r.pty !== p) return;
    r.pty = null; r.status = 'stopped'; r.busy = false; r.lastAt = Date.now();
    const s = c.sessions.find((x) => x.id === c.currentSessionId);
    if (s && !s.endedAt) s.endedAt = now();
    r.model = null; measureContext(c); // al reanudar, Claude vuelve al modelo del último mensaje
    appendBuffer(c.id, `\r\n\x1b[38;5;244m── claude terminó (código ${exitCode}) ──\x1b[0m\r\n`);
    saveState();
    pushConsole(c.id);
    if (r.renew?.phase === 'restarting') finishRenew(c);
  });
  pushConsole(c.id);
}

// Si la plataforma se arrancó desde dentro de otra sesión de Claude Code, sus
// variables marcan a las consolas como "sesión hija" (sin transcript): quitarlas.
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'AI_AGENT' || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_EFFORT') delete env[k];
  }
  return env;
}

function stopConsole(c) {
  const r = R(c.id);
  if (r.pty) { try { r.pty.kill(); } catch {} }
}

function appendBuffer(id, data) {
  const r = R(id);
  r.buffer += data;
  if (r.buffer.length > MAX_BUFFER) r.buffer = r.buffer.slice(r.buffer.length - MAX_BUFFER);
  for (const ws of clients) if (ws.subs?.has(id)) send(ws, { type: 'data', id, data });
}

// ---------------------------------------------------------------- renovación
const HANDOFF = (md) => `[Consolas] Vamos a renovar esta sesión porque el contexto está muy lleno. `
  + `Actualiza AHORA ${md} como traspaso completo: estado exacto, decisiones, pendientes, `
  + `comandos/rutas/IDs necesarios y el próximo paso concreto. No hagas nada más; cuando termines responde solo "Traspaso listo".`;
const RESUME_PROMPT = (c) => `Sesión renovada de la consola «${c.name}». Lee completo ${expand(c.mdPath)} `
  + `y retoma desde «Próximo paso». Resume en 3 líneas dónde quedamos antes de seguir.`;

function requestRenew(c, { force = false } = {}) {
  const r = R(c.id);
  if (!r.pty || force) {
    r.renew = { phase: 'restarting', requestedAt: Date.now() };
    if (r.pty) stopConsole(c); else finishRenew(c);
    pushConsole(c.id);
    return;
  }
  r.renew = { phase: 'handoff', requestedAt: Date.now() };
  r.busy = true; r.turnStartedAt = Date.now();
  typeInto(r.pty, HANDOFF(expand(c.mdPath)));
  pushConsole(c.id);
}

function typeInto(p, text) {
  p.write(text);
  setTimeout(() => { try { p.write('\r'); } catch {} }, 400);
}

function finishRenew(c) {
  const r = R(c.id);
  r.renew = null;
  c.renewals = (c.renewals || 0) + 1;
  r.ctx = null;
  startConsole(c, { mode: 'new', prompt: RESUME_PROMPT(c) });
  pushConsole(c.id);
}

// ---------------------------------------------------------------- hooks
function handleHook(ev, consoleId, payload) {
  const c = consoleById(consoleId);
  if (!c) return {};
  const r = R(c.id);
  if (payload?.transcript_path) c.transcriptPath = payload.transcript_path;
  if (ev === 'PostModelSwitch') { setModel(c, payload?.to_model); pushConsole(c.id); return {}; }
  // SessionStart (sesión nueva) y Stop traen el modelo en uso.
  if (payload?.model) setModel(c, payload.model);

  if (ev === 'SessionStart') {
    // /clear o compactación pueden cambiar el id de sesión: seguirlo.
    if (payload?.session_id && payload.session_id !== c.currentSessionId) {
      const prev = c.sessions.find((x) => x.id === c.currentSessionId);
      if (prev && !prev.endedAt) prev.endedAt = now();
      c.currentSessionId = payload.session_id;
      r.ctx = null;
      if (!c.sessions.find((x) => x.id === payload.session_id))
        c.sessions.push({ id: payload.session_id, startedAt: now(), endedAt: null, reason: payload.source || 'nueva' });
    }
    saveState(); pushConsole(c.id);
    return {};
  }
  if (ev === 'UserPromptSubmit') {
    r.busy = true; r.turnStartedAt = Date.now(); r.lastAt = Date.now();
    pushConsole(c.id);
    return {};
  }
  if (ev === 'Stop') {
    const mt = mdMtime(c);
    const stale = r.turnStartedAt && mt < r.turnStartedAt;
    if (c.enforceMd !== false && stale && !payload?.stop_hook_active) {
      console.log(`[${new Date().toLocaleTimeString('es-CO')}] «${c.name}»: turno sin actualizar el md → se le pide actualizarlo`);
      return { decision: 'block', reason:
        `Antes de terminar, actualiza el archivo de contexto ${expand(c.mdPath)} con lo avanzado en este turno `
        + '(Estado actual / Pendientes / Próximo paso y una línea en Bitácora). Si no hubo avance, agrega solo la línea de Bitácora.' };
    }
    r.busy = false; r.lastAt = Date.now();
    measureContext(c);
    if (r.renew?.phase === 'handoff' && mt >= r.renew.requestedAt) {
      r.renew.phase = 'restarting';
      setTimeout(() => stopConsole(c), 800);
    } else if (!r.renew && c.autoRenew && r.ctx && pct(c) >= (state.settings.renewPct || 85)) {
      setTimeout(() => requestRenew(c), 1500);
    }
    pushConsole(c.id);
    return {};
  }
  return {};
}

// ---------------------------------------------------------------- modelo en uso
// Gana el dato más reciente: aviso de Claude (hooks) o último mensaje respondido (transcript).
function setModel(c, m, at = Date.now()) {
  const id = String((typeof m === 'object' ? m?.id : m) || '').replace(/\[.*\]$/, '');
  if (!id || id.startsWith('<')) return false; // «<synthetic>»: mensajes de error, no un modelo
  const r = R(c.id);
  if (r.model && (r.model.at > at || r.model.id === id)) return false;
  r.model = { id, at };
  return true;
}
// live = en uso ahora · last = el de la última sesión · next = con el que arrancará
function modelOf(c) {
  const r = R(c.id);
  if (r.pty && r.model) return { id: r.model.id, kind: 'live' };
  if (!r.pty && !c.model && r.model) return { id: r.model.id, kind: 'last' };
  return { id: c.model || defaultModel(), kind: 'next' };
}

// ---------------------------------------------------------------- contexto
function findTranscript(c) {
  if (c.transcriptPath && fs.existsSync(c.transcriptPath)) return c.transcriptPath;
  if (!c.currentSessionId) return null;
  const base = path.join(HOME, '.claude', 'projects');
  try {
    for (const d of fs.readdirSync(base)) {
      const f = path.join(base, d, c.currentSessionId + '.jsonl');
      if (fs.existsSync(f)) { c.transcriptPath = f; return f; }
    }
  } catch {}
  return null;
}

function measureContext(c) {
  const f = findTranscript(c);
  if (!f) return;
  let fd;
  try {
    const st = fs.statSync(f);
    const len = Math.min(st.size, 600_000);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(f, 'r');
    fs.readSync(fd, buf, 0, len, st.size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
      try {
        const j = JSON.parse(l);
        const u = j.message?.usage;
        if (!u || j.isSidechain || j.message.model === '<synthetic>') continue;
        const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        const r = R(c.id);
        const changed = setModel(c, j.message?.model, Date.parse(j.timestamp) || 0) || !r.ctx || r.ctx.tokens !== tokens;
        r.ctx = { tokens, model: j.message?.model || '', at: j.timestamp || now() };
        if (changed) pushConsole(c.id);
        return;
      } catch {}
    }
  } catch {} finally { if (fd) fs.closeSync(fd); }
}
// Ventana según el modelo: 1M, salvo los Haiku anteriores al 5.5 (200k).
const modelWindow = (m) => (/haiku-(?:[0-4]\b|5-[0-4]\b)/i.test(m || '') ? 200000 : 1000000);
const limitOf = (c) => Number(c.contextLimit) || modelWindow(modelOf(c).id);
const pct = (c) => { const r = R(c.id); return r.ctx ? Math.round((r.ctx.tokens / limitOf(c)) * 100) : 0; };

let lastDefault = defaultModel();
setInterval(() => {
  if (defaultModel() !== lastDefault) { lastDefault = defaultModel(); for (const c of state.consoles) pushConsole(c.id); }
  for (const c of state.consoles) if (R(c.id).pty) measureContext(c);
}, 5000);

// ---------------------------------------------------------------- vistas
function view(c) {
  const r = R(c.id);
  return { ...c, mdPathAbs: expand(c.mdPath), runtime: {
    status: r.status, busy: r.busy, ctx: r.ctx, model: modelOf(c), limit: limitOf(c), pct: pct(c),
    renew: r.renew ? r.renew.phase : null, mdMtime: r.mdMtime || mdMtime(c),
    turnStartedAt: r.turnStartedAt, lastAt: r.lastAt,
  } };
}
const snapshot = () => ({ type: 'state', settings: state.settings, groups: state.groups, models: modelList(), defaultModel: defaultModel(),
  consoles: state.consoles.map(view), home: HOME, notesDir: NOTES_DIR });
function pushConsole(id) {
  const c = consoleById(id);
  if (c) broadcast({ type: 'console', console: view(c) });
}

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const STATIC = {
  '/vendor/xterm.js': 'node_modules/@xterm/xterm/lib/xterm.js',
  '/vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  '/vendor/addon-fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
  '/vendor/marked.js': 'node_modules/marked/marked.min.js',
};
const ALLOWED_ORIGINS = new Set([`http://${HOST}:${PORT}`, `http://localhost:${PORT}`]);
// Un dominio ajeno que apunte a 127.0.0.1 (DNS rebinding) llega con otro Host: se rechaza.
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
// El md se muestra como HTML: la CSP impide que algo escrito en él ejecute código o llame a otros sitios.
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
  `connect-src 'self' ws://${HOST}:${PORT} ws://localhost:${PORT}`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((ok, ko) => {
    let b = ''; req.on('data', (d) => { b += d; if (b.length > 5e6) req.destroy(); });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { ko(e); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  try {
    if (!ALLOWED_HOSTS.has(req.headers.host)) return json(res, 403, { error: 'host no permitido' });
    // Hooks de Claude: sin Origin, autenticados con el token del proceso.
    if (p === '/api/hook' && req.method === 'POST') {
      if (req.headers['x-consolas-token'] !== TOKEN) return json(res, 403, {});
      const b = await readBody(req);
      return json(res, 200, handleHook(b.event, b.consoleId, b.payload || {}));
    }
    if (p.startsWith('/api/')) {
      // Evita que una página web cualquiera maneje las consolas locales.
      const origin = req.headers.origin;
      if (req.method !== 'GET' && (!origin || !ALLOWED_ORIGINS.has(origin))) return json(res, 403, { error: 'origen no permitido' });
      return api(req, res, url);
    }
    const PUBLIC = path.join(ROOT, 'public');
    const file = STATIC[p] ? path.join(ROOT, STATIC[p]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!STATIC[p] && !file.startsWith(PUBLIC + path.sep)) return json(res, 404, {});
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('no encontrado'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache',
        'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
      res.end(data);
    });
  } catch (e) { json(res, 500, { error: e.message }); }
});

async function api(req, res, url) {
  const p = url.pathname; const m = req.method;
  const seg = p.split('/').filter(Boolean); // api, recurso, id, acción
  if (p === '/api/state' && m === 'GET') return json(res, 200, snapshot());
  if (seg[1] === 'groups' && seg[3] === 'subdirs' && m === 'GET') {
    const g = group(seg[2]); if (!g) return json(res, 404, {});
    return json(res, 200, { base: expand(g.cwd), subdirs: companySubdirs(g.cwd) });
  }
  if (seg[1] === 'groups' && seg[3] === 'scaffold' && m === 'POST') {
    const g = group(seg[2]); if (!g) return json(res, 404, {});
    scaffoldCompany(g.cwd); return json(res, 200, { subdirs: companySubdirs(g.cwd) });
  }
  // Carpetas que ya existen en la raíz de empresas (para sugerirlas al crear un grupo).
  if (p === '/api/company-folders' && m === 'GET') {
    const root = expand(state.settings.companiesRoot || '~/Documents/empresas');
    let folders = [];
    try { folders = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort(); } catch {}
    return json(res, 200, { root, folders });
  }

  // Reordenar arrastrando: { group, beforeId } o { console, beforeId } (dentro de su grupo).
  if (p === '/api/order' && m === 'POST') {
    const b = await readBody(req);
    const move = (arr, id, beforeId) => {
      const i = arr.findIndex((x) => x.id === id); if (i < 0) return;
      const [it] = arr.splice(i, 1);
      const j = beforeId ? arr.findIndex((x) => x.id === beforeId) : -1;
      arr.splice(j < 0 ? arr.length : j, 0, it);
    };
    if (b.group) move(state.groups, b.group, b.beforeId);
    if (b.console) {
      const c = consoleById(b.console); const before = b.beforeId && consoleById(b.beforeId);
      if (c && (!before || before.groupId === c.groupId)) {
        if (before) move(state.consoles, c.id, before.id);
        else { // al final de su grupo
          state.consoles.splice(state.consoles.indexOf(c), 1);
          let k = -1; state.consoles.forEach((x, i) => { if (x.groupId === c.groupId) k = i; });
          state.consoles.splice(k + 1, 0, c);
        }
      }
    }
    saveState(); broadcast(snapshot()); return json(res, 200, {});
  }
  // Abrir la carpeta o el md en el Finder / app por defecto (solo rutas de grupos y consolas).
  if (seg[3] === 'open' && m === 'POST' && (seg[1] === 'groups' || seg[1] === 'consoles')) {
    const b = await readBody(req);
    const it = seg[1] === 'groups' ? group(seg[2]) : consoleById(seg[2]);
    if (!it) return json(res, 404, {});
    const target = seg[1] === 'groups' ? expand(it.cwd) : (b.what === 'md' ? expand(it.mdPath) : expand(it.cwd));
    if (!target || !fs.existsSync(target)) return json(res, 404, { error: 'No existe: ' + target });
    const opener = spawn(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [target], { detached: true, stdio: 'ignore' });
    opener.on('error', (e) => console.log('no se pudo abrir la carpeta:', e.message));
    opener.unref();
    return json(res, 200, {});
  }
  if (p === '/api/rules' && m === 'GET') return json(res, 200, { path: rulesPath(), text: readRules() });
  if (p === '/api/rules' && m === 'PUT') {
    const b = await readBody(req);
    fs.writeFileSync(rulesPath(), String(b.text ?? ''));
    return json(res, 200, { path: rulesPath() });
  }
  if (p === '/api/shutdown' && m === 'POST') {
    json(res, 200, { ok: true });
    setTimeout(shutdown, 300);
    return;
  }
  if (p === '/api/settings' && m === 'PUT') {
    const b = await readBody(req);
    if (typeof b.companyFolders === 'string') b.companyFolders = b.companyFolders.split(',').map((x) => x.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
    state.settings = { ...state.settings, ...pick(b, ['defaultArgs', 'skipPermissions', 'warnPct', 'renewPct', 'companiesRoot', 'companyFolders', 'contextFolder']) };
    saveState(); broadcast(snapshot()); return json(res, 200, state.settings);
  }

  if (seg[1] === 'groups') {
    if (m === 'POST' && seg.length === 2) {
      const b = await readBody(req);
      if (!b.name?.trim()) return json(res, 400, { error: 'El grupo necesita nombre' });
      if (!b.cwd?.trim()) return json(res, 400, { error: 'El grupo necesita su carpeta de empresa' });
      b.cwd = companyDir(b.cwd);
      scaffoldCompany(b.cwd);
      const g = { id: uid(), name: b.name.trim(), color: b.color || '#8b5cf6', cwd: b.cwd.trim(),
        notesDir: b.notesDir || '', collapsed: false, createdAt: now() };
      state.groups.push(g); saveState(); broadcast(snapshot()); return json(res, 200, g);
    }
    const g = group(seg[2]);
    if (!g) return json(res, 404, { error: 'grupo no existe' });
    if (m === 'PUT') {
      const b = pick(await readBody(req), ['name', 'color', 'cwd', 'notesDir', 'collapsed']);
      if ('cwd' in b && !b.cwd?.trim()) return json(res, 400, { error: 'El grupo necesita su carpeta de empresa' });
      if (b.cwd) { b.cwd = companyDir(b.cwd); scaffoldCompany(b.cwd); }
      Object.assign(g, b);
      saveState(); broadcast(snapshot()); return json(res, 200, g);
    }
    if (m === 'DELETE') {
      if (state.consoles.some((c) => c.groupId === g.id && !c.archived))
        return json(res, 400, { error: 'El grupo tiene consolas: muévelas o archívalas primero' });
      state.groups = state.groups.filter((x) => x.id !== g.id);
      saveState(); broadcast(snapshot()); return json(res, 200, {});
    }
  }

  if (seg[1] === 'consoles') {
    if (m === 'POST' && seg.length === 2) {
      const b = await readBody(req);
      const g = group(b.groupId);
      if (!g) return json(res, 400, { error: 'Elige un grupo' });
      if (!b.name?.trim()) return json(res, 400, { error: 'La consola necesita nombre' });
      const name = b.name.trim();
      const notesDir = expand(g.notesDir) || (g.cwd ? path.join(expand(g.cwd), state.settings.contextFolder || 'contexto') : path.join(NOTES_DIR, slug(g.name)));
      const mdPath = b.mdPath?.trim() || uniqueMdPath(notesDir, name);
      const c = { id: uid(), groupId: g.id, name, objective: b.objective || '',
        cwd: b.cwd?.trim() || g.cwd || HOME, mdPath, extraArgs: b.extraArgs || '', model: b.model || '',
        enforceMd: b.enforceMd !== false, autoRenew: !!b.autoRenew, contextLimit: Number(b.contextLimit) || 0,
        sessions: [], currentSessionId: null, transcriptPath: null, renewals: 0,
        archived: false, createdAt: now() };
      state.consoles.push(c);
      ensureMd(c); watchMd(c); saveState(); broadcast(snapshot());
      return json(res, 200, view(c));
    }
    const c = consoleById(seg[2]);
    if (!c) return json(res, 404, { error: 'consola no existe' });
    const action = seg[3];
    if (!action && m === 'PUT') {
      const b = pick(await readBody(req), ['name', 'groupId', 'cwd', 'mdPath', 'extraArgs', 'model', 'enforceMd', 'autoRenew', 'contextLimit', 'archived', 'objective']);
      if (b.groupId && !group(b.groupId)) return json(res, 400, { error: 'grupo no existe' });
      // Si cambia el nombre y el md es el automático (se llama como la consola), renombrarlo.
      if (b.name && b.name.trim() !== c.name && !b.mdPath) {
        const cur = expand(c.mdPath);
        if (path.basename(cur) === mdFileName(c.name)) {
          const next = uniqueMdPath(path.dirname(cur), b.name.trim(), c.id);
          try { if (fs.existsSync(cur)) fs.renameSync(cur, next); b.mdPath = next; } catch {}
        }
      }
      if (b.name) b.name = b.name.trim();
      Object.assign(c, b);
      ensureMd(c); watchMd(c); saveState(); broadcast(snapshot());
      return json(res, 200, view(c));
    }
    if (!action && m === 'DELETE') {
      stopConsole(c);
      state.consoles = state.consoles.filter((x) => x.id !== c.id);
      const r = rt.get(c.id); if (r?.watching) fs.unwatchFile(r.watching);
      rt.delete(c.id); saveState(); broadcast(snapshot()); return json(res, 200, {});
    }
    if (action === 'start' && m === 'POST') {
      const b = await readBody(req);
      startConsole(c, { mode: b.mode || 'auto', cols: b.cols, rows: b.rows }); return json(res, 200, view(c));
    }
    if (action === 'stop' && m === 'POST') { stopConsole(c); return json(res, 200, {}); }
    if (action === 'renew' && m === 'POST') {
      const b = await readBody(req);
      requestRenew(c, { force: !!b.force }); return json(res, 200, view(c));
    }
    if (action === 'renew-cancel' && m === 'POST') { R(c.id).renew = null; pushConsole(c.id); return json(res, 200, {}); }
    if (action === 'md') {
      const f = expand(c.mdPath);
      if (m === 'GET') {
        let text = ''; try { text = fs.readFileSync(f, 'utf8'); } catch {}
        return json(res, 200, { path: f, text, mtime: mdMtime(c) });
      }
      if (m === 'PUT') {
        const b = await readBody(req);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, b.text ?? '');
        return json(res, 200, { mtime: mdMtime(c) });
      }
    }
  }
  return json(res, 404, { error: 'ruta no existe' });
}
// Un nombre suelto («Acme») es una carpeta dentro de la raíz de empresas.
function companyDir(input) {
  const v = input.trim().replace(/\/+$/, '');
  if (v.startsWith('/') || v.startsWith('~')) return v;
  const root = (state.settings.companiesRoot || '~/Documents/empresas').replace(/\/+$/, '');
  return `${root}/${v}`;
}
// Crea la carpeta de la empresa y sus subcarpetas estándar (solo las que falten).
function scaffoldCompany(dir) {
  const base = expand(dir);
  fs.mkdirSync(base, { recursive: true });
  const subs = new Set([...(state.settings.companyFolders || []), state.settings.contextFolder || 'contexto']);
  for (const f of subs) if (f && !f.includes('..')) fs.mkdirSync(path.join(base, f), { recursive: true });
}
// Carpetas de primer nivel de una empresa (para elegir dónde arranca una consola).
function companySubdirs(dir) {
  try { return fs.readdirSync(expand(dir), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort(); }
  catch { return []; }
}
// El md de cada consola se llama como la consola («Nómina noviembre.md») y es solo suyo.
const mdFileName = (name) => `${name.trim().replace(/[\/:*?"<>|]+/g, '-').replace(/^\.+/, '')}.md`;
function uniqueMdPath(dir, name, selfId = null) {
  const base = mdFileName(name).replace(/\.md$/, '');
  const taken = (p) => fs.existsSync(p)
    || state.consoles.some((x) => x.id !== selfId && path.resolve(expand(x.mdPath)) === path.resolve(p));
  let p = path.join(dir, `${base}.md`);
  for (let i = 2; taken(p); i++) p = path.join(dir, `${base} (${i}).md`);
  return p;
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// ---------------------------------------------------------------- WebSocket
const clients = new Set();
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, sock, head) => {
  if (!ALLOWED_HOSTS.has(req.headers.host) || !ALLOWED_ORIGINS.has(req.headers.origin)) { sock.destroy(); return; }
  wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws));
});
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
function broadcast(msg) { for (const ws of clients) send(ws, msg); }

wss.on('connection', (ws) => {
  ws.subs = new Set();
  clients.add(ws);
  send(ws, snapshot());
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const r = msg.id ? R(msg.id) : null;
    if (msg.type === 'attach' && consoleById(msg.id)) {
      if (!ws.subs.has(msg.id)) { ws.subs.add(msg.id); send(ws, { type: 'replay', id: msg.id, data: r.buffer }); }
    } else if (msg.type === 'input' && r?.pty) {
      r.pty.write(msg.data);
    } else if (msg.type === 'resize' && r?.pty && msg.cols > 10 && msg.rows > 5) {
      try { r.pty.resize(msg.cols, msg.rows); } catch {}
    } else if (msg.type === 'redraw' && r?.pty) {
      // Forzar a la TUI a repintar (útil tras recargar la página).
      const { cols, rows } = r.pty;
      try { r.pty.resize(cols, Math.max(rows - 1, 6)); setTimeout(() => { try { r.pty.resize(cols, rows); } catch {} }, 80); } catch {}
    }
  });
  ws.on('close', () => clients.delete(ws));
});

// ---------------------------------------------------------------- arranque
// Recuperar lo que mostraba cada terminal antes de cerrar el servidor.
const BUF_DIR = path.join(DATA_DIR, 'buffers');
for (const c of state.consoles) {
  try {
    watchMd(c); measureContext(c);
    const f = path.join(BUF_DIR, c.id + '.log');
    if (fs.existsSync(f)) {
      R(c.id).buffer = fs.readFileSync(f, 'utf8')
        + '\r\n\x1b[38;5;244m── plataforma reiniciada: pulsa Reanudar para seguir con esta sesión ──\x1b[0m\r\n';
      fs.unlinkSync(f);
    }
  } catch {}
}
server.listen(PORT, HOST, () => {
  console.log(`Consolas de Claude → http://${HOST}:${PORT}`);
  console.log(`claude: ${CLAUDE_BIN}`);
});
function shutdown() {
  fs.mkdirSync(BUF_DIR, { recursive: true });
  for (const [id, r] of rt) {
    if (r.pty) { try { r.pty.kill(); } catch {} }
    if (r.buffer) { try { fs.writeFileSync(path.join(BUF_DIR, id + '.log'), r.buffer); } catch {} }
  }
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2)); fs.renameSync(tmp, STATE_FILE);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
