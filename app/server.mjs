#!/usr/bin/env node
// Docket: one place to see every project under one folder, what waits on whom,
// the ideas worth growing, Claude usage, and month-by-month activity.
//
// Zero dependencies. Serves 127.0.0.1:4890 unless told otherwise.
//
// Settings come from a JSON file: DOCKET_CONFIG if set, else local/config.json,
// else the defaults below (example/config.json shows every setting). PORT, HOST
// and DOCKET_DATA in the environment win over the file.
//
// Reads, never writes: the folders under the root (file dates, git logs, folder
// listings), and Claude Code's session logs (dates, output tokens, and which
// project paths each session touched).
// Writes only inside the data folder: projects.json, tasks.json, usage.json, cache/.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC = path.join(HERE, 'public');
const HOME = os.homedir();
const DAY_MS = 864e5;
const WINDOW_DAYS = 400; // activity history kept: about 13 months

// ------------------------------------------------------------------ settings
const COLORS = ['pink', 'blue', 'green', 'yellow', 'lavender'];
const DEFAULTS = {
  root: '~/Documents', // the folder Docket watches; project paths are relative to it
  claudeLogs: '~/.claude/projects',
  sealed: [], // folders under the root that are listed but never opened, previewed or searched
  links: [], // extra links in the side rail: { name, url }, or { name, port } for another app on this machine
  // Each area: id, name, the lanes it groups, and optionally a color (pink, blue, green, yellow,
  // lavender).
  areas: [
    { id: 'work', name: 'Work', lanes: ['work', 'clients'] },
    { id: 'research', name: 'Research & writing', lanes: ['research', 'writing'] },
    { id: 'apps', name: 'Apps & tools', lanes: ['apps', 'tools'] },
    { id: 'personal', name: 'Personal', lanes: ['personal'] },
    { id: 'base', name: 'Infrastructure', lanes: ['infrastructure'] },
  ],
};
function loadConfig() {
  const file = process.env.DOCKET_CONFIG ? path.resolve(process.env.DOCKET_CONFIG) : path.join(ROOT, 'local', 'config.json');
  let raw = {};
  if (fs.existsSync(file)) {
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`docket: can't read ${file}: ${e.message}`); process.exit(1); }
  } else if (process.env.DOCKET_CONFIG) {
    console.error(`docket: no config file at ${file}`);
    process.exit(1);
  }
  const c = { ...DEFAULTS, ...raw };
  // "~/x" is under the home folder; anything else is relative to the config file.
  const at = (p) => (p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : path.resolve(path.dirname(file), p));
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    base: at(String(c.root)),
    data: process.env.DOCKET_DATA ? path.resolve(process.env.DOCKET_DATA) : c.data ? at(String(c.data)) : path.join(ROOT, 'data'),
    claudeLogs: at(String(c.claudeLogs)),
    port: Number(process.env.PORT) || Number(c.port) || 4890,
    sealed: list(c.sealed).map(String),
    // A link is a web address, or a port on this machine. Nothing else gets into the page.
    links: list(c.links).filter((l) => l && l.name && (l.url ? /^https?:\/\//.test(String(l.url)) : /^\d{1,5}$/.test(String(l.port)) && Number(l.port) > 0))
      .map((l) => ({ name: String(l.name), url: l.url ? String(l.url) : null, port: Number(l.port) || null, icon: l.icon ? String(l.icon) : null })),
    areas: (list(c.areas).length ? c.areas : DEFAULTS.areas).map((a, i) => {
      const color = COLORS.includes(a.color) ? a.color : COLORS[i % COLORS.length];
      return { id: String(a.id), name: String(a.name || a.id), color, lanes: list(a.lanes).map(String) };
    }),
  };
}
const CONFIG = loadConfig();
const BASE = CONFIG.base;
const BASE_SHOWN = BASE === HOME || BASE.startsWith(HOME + path.sep) ? path.join('~', path.relative(HOME, BASE)) : BASE;
const DATA = CONFIG.data;
const CACHE = path.join(DATA, 'cache');
const CLAUDE_LOGS = CONFIG.claudeLogs;
const PORT = CONFIG.port;
const HOST = process.env.HOST || '127.0.0.1';
const AREAS = CONFIG.areas;
const SEALED = CONFIG.sealed;

const FILES = {
  projects: path.join(DATA, 'projects.json'),
  tasks: path.join(DATA, 'tasks.json'),
  usage: path.join(DATA, 'usage.json'),
  claudeCache: path.join(CACHE, 'claude-logs.json'),
  folderCache: path.join(CACHE, 'folders.json'),
};

// A project sits in the area that lists its lane; an unknown lane lands in the last area.
const areaOf = (lane) => (AREAS.find((a) => a.lanes.includes(lane)) || AREAS[AREAS.length - 1]).id;

// ------------------------------------------------------------------ helpers
const pad = (n) => String(n).padStart(2, '0');
function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 8 << 20, timeout: 15000, ...opts }, (err, out) => resolve(err ? '' : out));
  });
}
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const today = () => localDay(Date.now());

function resolveProjectPath(p) {
  if (!p) return null;
  if (p.startsWith('~/')) return path.join(HOME, p.slice(2));
  if (path.isAbsolute(p)) return p;
  return path.join(BASE, p);
}

// A "key" is a short path under the root used to match activity to projects:
// up to three folders deep ("Projects/Trail Notes/app"). The longest project
// path that starts a key wins, so a project can sit one, two or three levels down.
function keyFromSegments(segs) {
  return segs.filter(Boolean).map((x) => x.replace(/['`),;:*]+$/, '').trim()).filter(Boolean).slice(0, 3).join('/');
}
function keyFromAbs(abs) {
  if (!abs || (abs !== BASE && !abs.startsWith(BASE + path.sep))) return '';
  return keyFromSegments(path.relative(BASE, abs).split(path.sep));
}

// ------------------------------------------------------------------ stores
function loadProjects() {
  const raw = readJSON(FILES.projects, { projects: [] });
  for (const p of raw.projects) p.area = areaOf(p.lane);
  return raw;
}
function saveProjects(raw) {
  for (const p of raw.projects) delete p.area;
  writeJSON(FILES.projects, raw);
}
const loadUsage = () => readJSON(FILES.usage, { snapshots: [] });

const OWNERS = ['me', 'claude', 'both', 'other'];
const EFFORTS = ['S', 'M', 'L', 'XL'];
const VALUES = ['high', 'medium', 'low'];
const KINDS = ['task', 'waiting', 'decision', 'fix', 'idea'];
const STATUSES = ['open', 'done', 'dropped'];
const PROJECT_STATUSES = ['live', 'shipped', 'active', 'building', 'waiting', 'paused', 'parked', 'idea', 'dormant', 'done'];

// A task whose owner isn't on the list (a hand-edited or older file) counts as yours.
function loadTasks() {
  const store = readJSON(FILES.tasks, { tasks: [] });
  for (const t of store.tasks) if (!OWNERS.includes(t.owner)) t.owner = 'me';
  return store;
}

function cleanTask(input, base = {}) {
  if (!input || typeof input !== 'object') throw httpError(400, 'a task is a JSON object');
  const t = { ...base };
  const pick = (k, list) => { if (input[k] !== undefined) { if (!list.includes(input[k])) throw httpError(400, `bad ${k}: ${input[k]} (use ${list.join(', ')})`); t[k] = input[k]; } };
  if (input.title !== undefined) {
    const title = String(input.title).trim().slice(0, 240);
    if (!title) throw httpError(400, 'a task needs a title');
    t.title = title;
  }
  if (input.note !== undefined) t.note = String(input.note).replace(/\r\n?/g, '\n').trim().slice(0, 8000);
  if (input.projectId !== undefined) t.projectId = input.projectId ? String(input.projectId) : null;
  pick('owner', OWNERS); pick('effort', EFFORTS); pick('value', VALUES); pick('kind', KINDS); pick('status', STATUSES);
  if (input.source !== undefined) t.source = String(input.source).slice(0, 80);
  // A color marks a task as one the user wrote for themselves. null takes it off again.
  if (input.color !== undefined) {
    if (input.color !== null && !COLORS.includes(input.color)) throw httpError(400, `bad color: ${input.color} (use ${COLORS.join(', ')}, or null)`);
    t.color = input.color ?? undefined;
  }
  return t;
}
function addTasks(list) {
  const store = loadTasks();
  const now = new Date().toISOString();
  const added = list.map((input) => {
    const t = cleanTask(input, { owner: 'me', effort: 'M', value: 'medium', kind: 'task', status: 'open', projectId: null, note: '' });
    if (!t.title) throw httpError(400, 'a task needs a title');
    return { id: newId('t'), ...t, createdAt: now, updatedAt: now };
  });
  store.tasks.push(...added);
  writeJSON(FILES.tasks, store);
  return added;
}
function patchTask(id, input) {
  const store = loadTasks();
  const t = store.tasks.find((x) => x.id === id);
  if (!t) throw httpError(404, 'no such task');
  const was = t.status;
  Object.assign(t, cleanTask(input, {}), { updatedAt: new Date().toISOString() });
  if (t.status === 'done' && was !== 'done') t.doneAt = t.updatedAt;
  if (t.status !== 'done') delete t.doneAt;
  writeJSON(FILES.tasks, store);
  return t;
}
const PROJECT_TEXT = { name: 120, path: 400, lane: 40, kind: 40, summary: 600, statusLine: 600, readFirst: 300, port: 8 };
function cleanProject(input) {
  const out = {};
  for (const [k, max] of Object.entries(PROJECT_TEXT)) if (input[k] !== undefined) out[k] = String(input[k] ?? '').trim().slice(0, max);
  if (out.name === '') throw httpError(400, 'a project needs a name');
  // The page builds a link from the port, so it has to be a number and nothing more.
  if (out.port && !/^\d{1,5}$/.test(out.port)) throw httpError(400, 'a port is a number');
  if (input.status !== undefined) {
    if (!PROJECT_STATUSES.includes(input.status)) throw httpError(400, `bad status: ${input.status} (use ${PROJECT_STATUSES.join(', ')})`);
    out.status = input.status;
  }
  for (const k of ['pinned', 'private']) if (input[k] !== undefined) out[k] = Boolean(input[k]);
  return out;
}
function addProject(input) {
  const raw = loadProjects();
  const fields = cleanProject(input);
  if (!fields.name) throw httpError(400, 'a project needs a name');
  const id = String(input.id || fields.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!id) throw httpError(400, 'a project needs an id');
  if (raw.projects.some((p) => p.id === id)) throw httpError(409, `project ${id} already exists`);
  const p = { id, status: 'active', ...fields, checked: today() };
  raw.projects.push(p);
  saveProjects(raw);
  return { ...p, area: areaOf(p.lane) };
}
function patchProject(id, input) {
  const raw = loadProjects();
  const p = raw.projects.find((x) => x.id === id);
  if (!p) throw httpError(404, 'no such project');
  Object.assign(p, cleanProject(input), { checked: today() });
  saveProjects(raw);
  return { ...p, area: areaOf(p.lane) };
}
// What a pasted "docket:<id>" line points at: a project with what is open in it, or one
// task with its project. `dir` is the project's folder on this machine. The /docket
// command reads this to learn what a chat is working on.
function lookup(id) {
  const { tasks } = loadTasks();
  const { projects } = loadProjects();
  const withDir = (p) => (p ? { ...p, dir: resolveProjectPath(p.path) } : null);
  const task = tasks.find((t) => t.id === id);
  if (task) return { type: 'task', task, project: withDir(projects.find((p) => p.id === task.projectId)) };
  const project = projects.find((p) => p.id === id);
  if (!project) throw httpError(404, 'no project or task has that id');
  const open = tasks.filter((t) => t.projectId === id && t.status === 'open')
    .sort((a, b) => VALUES.indexOf(a.value) - VALUES.indexOf(b.value) || EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort));
  return { type: 'project', project: withDir(project), tasks: open.filter((t) => t.kind !== 'idea'), ideas: open.filter((t) => t.kind === 'idea') };
}
function addUsage(body) {
  const windows = Array.isArray(body?.windows) ? body.windows : Array.isArray(body?.plan?.windows) ? body.plan.windows : null;
  if (!windows) throw httpError(400, 'send {windows:[{label, percentUsed, resetsAt}]}');
  const snap = {
    at: new Date().toISOString(),
    plan: String(body.plan?.plan ?? body.planName ?? '').slice(0, 40),
    windows: windows.slice(0, 8).map((w) => ({
      label: String(w.label ?? w.kind ?? '').slice(0, 60),
      percentUsed: Math.max(0, Math.min(100, Number(w.percentUsed ?? w.percent ?? 0))),
      resetsAt: w.resetsAt ? String(w.resetsAt) : null,
    })),
    source: String(body.source ?? 'claude').slice(0, 40),
  };
  const store = loadUsage();
  store.snapshots.push(snap);
  store.snapshots = store.snapshots.slice(-300);
  writeJSON(FILES.usage, store);
  return snap;
}

// ------------------------------------------------------------------ folders
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.next', '.astro', '.cache', '.turbo', '.vercel', 'Pods',
  'DerivedData', '.venv', 'venv', '__pycache__', '.svelte-kit', 'coverage', '.git', '.obsidian', '.trash']);
// A sealed folder is matched by its path and by where that path really leads, so it
// stays closed through a link from somewhere else under the root, and under another
// spelling of its name on a disk that ignores letter case.
// realOr: where a path really leads. For one that doesn't exist, where its nearest
// existing parent leads, plus the rest.
function realOr(p) {
  let rest = '';
  for (let cur = p; ;) {
    try { return path.join(fs.realpathSync.native(cur), rest); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return p;
    rest = path.join(path.basename(cur), rest);
    cur = up;
  }
}
const within = (dir, p) => p === dir || p.startsWith(dir + path.sep);
const sealedDirs = () => [...new Set(SEALED.flatMap((s) => { const dir = path.join(BASE, s); return [dir, realOr(dir)]; }))];
const isSealed = (abs, dirs = sealedDirs()) => {
  if (!dirs.length) return false;
  const real = realOr(abs);
  return dirs.some((dir) => within(dir, abs) || within(dir, real));
};
// For a walk down from `root`: is this folder sealed? Walks don't follow links, so a
// folder's real place is the root's real place plus the way down to it.
function sealedBelow(root) {
  const dirs = sealedDirs();
  if (!dirs.length) return () => false;
  const realRoot = realOr(root);
  return (full) => { const real = path.join(realRoot, path.relative(root, full)); return dirs.some((dir) => within(dir, full) || within(dir, real)); };
}

function safeAbs(rel) {
  const abs = path.resolve(BASE, rel || '.');
  if (abs !== BASE && !abs.startsWith(BASE + path.sep)) throw httpError(400, `Docket only shows ${BASE_SHOWN}`);
  return abs;
}
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

async function listFolder(rel) {
  const abs = safeAbs(rel);
  const dirs = sealedDirs();
  const sealed = isSealed(abs, dirs);
  const out = { rel: path.relative(BASE, abs), sealed, folders: [], files: [] };
  // A sealed folder shows as an empty page and is never read; anything inside it is refused.
  if (sealed) {
    if (!dirs.includes(abs) && !dirs.includes(realOr(abs))) throw httpError(403, 'Kept out of Docket');
    return out;
  }
  let entries;
  try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { throw httpError(404, 'Folder not found'); }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const full = path.join(abs, e.name);
    let st;
    try { st = await fsp.stat(full); } catch { continue; }
    const relPath = path.relative(BASE, full);
    if (st.isDirectory()) {
      // A sealed folder is listed by name only: what's in it isn't even counted.
      const closed = isSealed(full, dirs);
      let items = null;
      if (!closed) try { items = (await fsp.readdir(full)).filter((n) => !n.startsWith('.')).length; } catch {}
      out.folders.push({ name: e.name, rel: relPath, items, modified: st.mtime.toISOString(), sealed: closed });
    } else if (st.isFile()) {
      out.files.push({ name: e.name, rel: relPath, size: st.size, modified: st.mtime.toISOString() });
    }
  }
  out.folders.sort(byName);
  out.files.sort(byName);
  return out;
}

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.json', '.csv', '.tsv', '.yml', '.yaml', '.html', '.css', '.js',
  '.mjs', '.ts', '.tsx', '.py', '.sh', '.canvas', '.base', '.xml', '.svg', '.toml', '.log']);
async function readPreview(rel) {
  const abs = safeAbs(rel);
  if (isSealed(abs)) throw httpError(403, 'Kept out of Docket');
  const ext = path.extname(abs).toLowerCase();
  if (!TEXT_EXT.has(ext)) throw httpError(415, 'No preview for this kind of file');
  const st = await fsp.stat(abs).catch(() => { throw httpError(404, 'File not found'); });
  // A folder or a pipe can carry a file's name. Only a real file is opened.
  if (!st.isFile()) throw httpError(404, 'File not found');
  const limit = 400_000;
  const fh = await fsp.open(abs, 'r');
  try {
    const buf = Buffer.alloc(Math.min(st.size, limit));
    await fh.read(buf, 0, buf.length, 0);
    return { rel: path.relative(BASE, abs), name: path.basename(abs), ext, size: st.size, truncated: st.size > limit,
      modified: st.mtime.toISOString(), text: buf.toString('utf8') };
  } finally {
    await fh.close();
  }
}

// "Open on the Mac" never runs anything: documents and media open in their app,
// everything else is only revealed in Finder.
const OPENABLE = new Set(['.md', '.markdown', '.txt', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.heic',
  '.mp4', '.mov', '.m4v', '.mp3', '.wav', '.m4a', '.json', '.csv', '.docx', '.xlsx', '.pptx', '.key', '.pages', '.numbers',
  '.fig', '.afdesign', '.afpub', '.epub', '.canvas']);
async function openOnMac(rel, reveal) {
  const abs = safeAbs(rel);
  if (isSealed(abs)) throw httpError(403, 'Kept out of Docket');
  if (!exists(abs)) throw httpError(404, 'Not found');
  // A shortcut (symlink) has a name of its own: what it leads to is what gets judged and opened.
  const real = fs.realpathSync.native(abs);
  const st = fs.statSync(real);
  const ext = path.extname(real).toLowerCase();
  // Plain folders open in Finder; bundles (.app and friends) are only revealed, never launched.
  const plainFolder = st.isDirectory() && !ext;
  const canOpen = plainFolder || (st.isFile() && OPENABLE.has(ext));
  const args = !reveal && canOpen ? [real] : ['-R', abs];
  await new Promise((resolve, reject) => execFile('/usr/bin/open', args, (err) => (err ? reject(err) : resolve())));
  return { opened: args.length === 1 ? 'opened' : 'revealed' };
}

async function recentFiles(rel, limit = 8) {
  const root = safeAbs(rel);
  const closed = sealedBelow(root);
  if (closed(root)) return [];
  const found = [];
  const stack = [root];
  let seen = 0;
  while (stack.length && seen < 15000) {
    const dir = stack.pop();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!closed(full)) stack.push(full); continue; }
      if (!e.isFile()) continue;
      seen++;
      let st;
      try { st = await fsp.stat(full); } catch { continue; }
      found.push({ name: e.name, rel: path.relative(BASE, full), size: st.size, modified: st.mtime.toISOString(), ms: st.mtimeMs });
    }
  }
  return found.sort((a, b) => b.ms - a.ms).slice(0, limit).map(({ ms, ...f }) => f);
}

function searchFiles(q) {
  return new Promise((resolve) => {
    execFile('/usr/bin/mdfind', ['-onlyin', BASE, '-name', q], { maxBuffer: 8 << 20, timeout: 5000 }, (err, out) => {
      if (err || !out) return resolve([]);
      const dirs = sealedDirs();
      resolve(out.split('\n').filter(Boolean)
        .filter((p) => !p.split(path.sep).some((s) => s === 'node_modules' || (s.startsWith('.') && s.length > 1)))
        .filter((p) => !isSealed(p, dirs))
        .slice(0, 40)
        .map((p) => ({ rel: path.relative(BASE, p), name: path.basename(p) })));
    });
  });
}

// ------------------------------------------------------------------ activity: project folders
// Per project, per day: how many files were last changed that day, and git commits.
let folderActivity = readJSON(FILES.folderCache, null) || { at: null, projects: {} };
const folderState = { status: 'idle', done: 0, total: 0 };

async function walkDays(root, sinceMs, cap = 20000) {
  const closed = sealedBelow(root);
  const days = {};
  const stack = [root];
  let seen = 0;
  while (stack.length && seen < cap) {
    const dir = stack.pop();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!closed(full)) stack.push(full); continue; }
      if (!e.isFile()) continue;
      seen++;
      let st;
      try { st = await fsp.stat(full); } catch { continue; }
      if (st.mtimeMs < sinceMs) continue;
      const k = localDay(st.mtimeMs);
      days[k] = (days[k] || 0) + 1;
    }
  }
  return days;
}
// A repository's own settings can name programs for git to start: one that checks signatures,
// one that fetches what is missing. A folder that lands inside a project (a download, an archive
// someone sent) would have them started at the next scan. These switches win over the folder's
// settings: git reads the history, starts nothing and fetches nothing. (`fetch.bundleURI=` is for
// git 2.40 to 2.44: not every release of those knows GIT_NO_LAZY_FETCH, and a fetch there would
// act on that setting before anything else.)
const GIT_READ_ONLY = ['-c', 'log.showSignature=false', '-c', 'fetch.bundleURI='];
// git's own variables from whatever started Docket (GIT_DIR and the like) would point every call
// at one repository, so none are passed on. The last two keep a planted file from filling the
// memory: git gives up on a single read past 128 MB, and skips the grafts file (long retired),
// the one file it reads whole without that check.
const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_ALLOC_LIMIT: '128m', GIT_GRAFT_FILE: '/dev/null',
};
const DAY_RE = /^\d{4}-\d\d-\d\d$/;
async function gitDays(root) {
  const repos = [];
  const closed = sealedBelow(root);
  if (exists(path.join(root, '.git'))) repos.push(root);
  try {
    for (const e of await fsp.readdir(root, { withFileTypes: true })) {
      const full = path.join(root, e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && !closed(full) && exists(path.join(full, '.git'))) repos.push(full);
    }
  } catch {}
  const days = {};
  for (const r of repos) {
    // git looks no higher than the folder itself: one whose `.git` is no repository would
    // otherwise be read as the repository around it, and that one counted twice.
    let above;
    try { above = path.dirname(await fsp.realpath(r)); } catch { continue; }
    const out = await run('/usr/bin/git', ['-C', r, ...GIT_READ_ONLY, 'log', `--since=${WINDOW_DAYS} days ago`, '--format=%ad', '--date=short'],
      { env: { ...GIT_ENV, GIT_CEILING_DIRECTORIES: above } });
    for (const line of out.split('\n')) if (DAY_RE.test(line)) days[line] = (days[line] || 0) + 1;
  }
  return days;
}
async function scanFolders() {
  if (folderState.status === 'scanning') return;
  const { projects } = loadProjects();
  const list = projects.filter((p) => p.path && !p.path.includes(','));
  Object.assign(folderState, { status: 'scanning', done: 0, total: list.length });
  const since = Date.now() - WINDOW_DAYS * DAY_MS;
  const next = { at: new Date().toISOString(), projects: {} };
  for (const p of list) {
    const abs = resolveProjectPath(p.path);
    if (abs && abs !== BASE && exists(abs) && !isSealed(abs)) {
      try {
        next.projects[p.id] = { files: await walkDays(abs, since), git: await gitDays(abs) };
      } catch {}
    }
    folderState.done++;
  }
  folderActivity = next;
  writeJSON(FILES.folderCache, next);
  folderState.status = 'ready';
}

// ------------------------------------------------------------------ activity: Claude session logs
// Every .jsonl in Claude Code's log folder (sessions and their subagents). Per file
// and day: Claude's output tokens, reply count, which paths under the root Claude's
// own tool calls touched, and the working folder. Cached by size + mtime.
let claudeCache = readJSON(FILES.claudeCache, null) || { version: 0, files: {} };
const claudeState = { status: 'idle', done: 0, total: 0, at: null };

const RE_TS = /"timestamp":"([^"]+)"/;
const RE_OUT = /"output_tokens":(\d+)/;
const RE_CWD = /"cwd":"([^"]+)"/;
const RE_MSG = /"id":"(msg_[A-Za-z0-9_]+)"/;
const CACHE_VERSION = 3;
// The root as it shows up in logs: the full path, or ~/… when it sits under the home folder.
const BASE_RE = [...new Set([BASE, BASE_SHOWN])].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const SEG = '([^/"\\\\\\n]+)';
const RE_PATH = new RegExp(`(?:${BASE_RE})/${SEG}(?:/${SEG})?(?:/${SEG})?`, 'g');

async function listJsonl(dir, out = []) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listJsonl(full, out);
    else if (e.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}
async function scanLog(file) {
  const days = {};
  const msgTokens = new Map(); // Claude Code logs one line per content block, each repeating the reply's usage

  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  for await (const line of rl) {
    const ts = RE_TS.exec(line);
    if (!ts) continue;
    const ms = Date.parse(ts[1]);
    if (!ms) continue;
    const day = localDay(ms);
    const d = days[day] || (days[day] = { t: 0, m: 0, p: {}, c: {} });
    if (line.includes('"type":"assistant"')) {
      const mid = RE_MSG.exec(line)?.[1] || `line${d.m}-${ms}`;
      if (!msgTokens.has(mid)) { d.m++; msgTokens.set(mid, 0); }
      const o = RE_OUT.exec(line);
      const tok = o ? Number(o[1]) : 0;
      if (tok > msgTokens.get(mid)) { d.t += tok - msgTokens.get(mid); msgTokens.set(mid, tok); }
      if (line.length < 300000) {
        const text = line.replace(/\\\\ /g, ' ');
        RE_PATH.lastIndex = 0;
        let mm;
        while ((mm = RE_PATH.exec(text))) {
          const key = keyFromSegments([mm[1], mm[2], mm[3]]);
          if (key) d.p[key] = (d.p[key] || 0) + 1;
        }
      }
    }
    const c = RE_CWD.exec(line);
    if (c) {
      const key = keyFromAbs(c[1]);
      if (key) d.c[key] = (d.c[key] || 0) + 1;
    }
  }
  return days;
}
async function scanClaude() {
  if (claudeState.status === 'scanning') return;
  const list = await listJsonl(CLAUDE_LOGS);
  Object.assign(claudeState, { status: 'scanning', done: 0, total: list.length });
  const since = Date.now() - WINDOW_DAYS * DAY_MS;
  const prev = claudeCache.version === CACHE_VERSION ? claudeCache.files || {} : {};
  const keep = {};
  let changed = 0;
  for (const f of list) {
    claudeState.done++;
    let st;
    try { st = await fsp.stat(f); } catch { continue; }
    if (st.mtimeMs < since) continue;
    const old = prev[f];
    if (old && old.size === st.size && old.mtimeMs === st.mtimeMs) { keep[f] = old; continue; }
    try {
      keep[f] = { size: st.size, mtimeMs: st.mtimeMs, days: await scanLog(f) };
      changed++;
    } catch {}
    if (changed && changed % 150 === 0) {
      claudeCache = { version: CACHE_VERSION, files: { ...prev, ...keep } };
      writeJSON(FILES.claudeCache, claudeCache);
    }
  }
  claudeCache = { version: CACHE_VERSION, files: keep };
  writeJSON(FILES.claudeCache, claudeCache);
  Object.assign(claudeState, { status: 'ready', at: new Date().toISOString() });
}

// Match a short path key to a project by the longest matching prefix.
function projectMatcher(projects) {
  const map = new Map();
  for (const p of projects) {
    const abs = resolveProjectPath(p.path);
    if (!abs || abs === BASE || p.path.includes(',')) continue;
    const rel = path.relative(BASE, abs);
    if (rel.startsWith('..')) continue;
    const segs = rel.split(path.sep);
    map.set(segs.slice(0, 3).join('/'), p.id);
  }
  return (key) => {
    const segs = key.split('/');
    for (let n = Math.min(3, segs.length); n > 0; n--) {
      const hit = map.get(segs.slice(0, n).join('/'));
      if (hit) return hit;
    }
    return null;
  };
}

function buildActivity() {
  const { projects } = loadProjects();
  const match = projectMatcher(projects);
  // Only real days go out, with numbers in them, whatever a cache file holds. A day that isn't
  // a date gets a cell that is thrown away, and no name in here can reach the objects' own
  // `__proto__`: these have none.
  const days = Object.create(null); // day -> projectId -> { t, s, f, g }
  const cell = (day, id) => {
    if (!DAY_RE.test(day)) return { t: 0, s: 0, f: 0, g: 0 };
    const d = days[day] || (days[day] = Object.create(null));
    return d[id] || (d[id] = { t: 0, s: 0, f: 0, g: 0 });
  };
  for (const entry of Object.values(claudeCache.version === CACHE_VERSION ? claudeCache.files || {} : {})) {
    for (const [day, d] of Object.entries(entry.days || {})) {
      if (!d.m) continue;
      const shares = {};
      let total = 0;
      for (const [key, n] of Object.entries(d.p)) {
        const id = match(key);
        if (!id) continue;
        shares[id] = (shares[id] || 0) + n;
        total += n;
      }
      if (!total) {
        const top = Object.entries(d.c).sort((a, b) => b[1] - a[1])[0];
        const id = top ? match(top[0]) : null;
        shares[id || 'other'] = 1;
        total = 1;
      }
      const lead = Object.entries(shares).sort((a, b) => b[1] - a[1])[0][0];
      for (const [id, n] of Object.entries(shares)) {
        const c = cell(day, id);
        c.t += Math.round((d.t * n) / total) || 0;
        if (id === lead) c.s += 1;
      }
    }
  }
  for (const [id, act] of Object.entries(folderActivity.projects || {})) {
    for (const [day, n] of Object.entries(act.files || {})) cell(day, id).f += Number(n) || 0;
    for (const [day, n] of Object.entries(act.git || {})) cell(day, id).g += Number(n) || 0;
  }
  const since = localDay(Date.now() - WINDOW_DAYS * DAY_MS);
  for (const day of Object.keys(days)) if (day < since) delete days[day];
  const last = Object.create(null);
  for (const [day, ids] of Object.entries(days)) {
    for (const id of Object.keys(ids)) if (!last[id] || day > last[id]) last[id] = day;
  }
  return {
    days, last,
    status: { claude: { ...claudeState }, folders: { ...folderState, at: folderActivity.at } },
  };
}

// ------------------------------------------------------------------ http
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

// No page may show Docket inside a frame: there, a click meant for that page could land on
// one of Docket's buttons.
const HEADERS = { 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" };
function send(res, status, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'Content-Type': type, ...HEADERS });
  res.end(data);
}
// What a write carries. It has to say it is JSON: a page on another site can't send that
// header without asking first, and Docket never says yes.
function readBody(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) { reject(httpError(415, 'send JSON, with the header Content-Type: application/json')); return; }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1 << 20) { reject(httpError(413, 'too big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(httpError(400, 'bad JSON')); }
      if (!body || typeof body !== 'object') return reject(httpError(400, 'send a JSON object'));
      resolve(body);
    });
  });
}
async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const abs = path.resolve(PUBLIC, rel);
  if (!abs.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: 'not found' });
  try {
    const body = await fsp.readFile(abs);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream', ...HEADERS });
    res.end(body);
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

// Only Docket's own pages and local tools (curl from a Claude session) get answers.
// The Host check stops DNS rebinding (a web page reading your files through this server).
// The Origin check stops every other page from adding tasks or opening files: a browser
// names the page a request comes from, and it has to be Docket's own, at the very host
// and port the request was sent to. Another app on this machine or another *.ts.net site
// is not that.
// *.ts.net is allowed so the page can be reached over your own Tailscale network (`tailscale serve`,
// which passes the Host on as it came; a proxy that rewrites it makes the page's own writes look foreign).
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const okHost = (h) => LOCAL_HOSTS.has(h) || h.endsWith('.ts.net');
// The Host header is whatever the sender types, so the connection itself has to come from this
// computer too (`tailscale serve` does), also when HOST makes Docket listen wider.
const THIS_COMPUTER = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function allowed(req) {
  if (!THIS_COMPUTER.has(req.socket.remoteAddress)) return false;
  const host = String(req.headers.host || '').toLowerCase();
  if (!okHost(host.replace(/:\d+$/, ''))) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try { return new URL(origin).host.toLowerCase() === host; } catch { return false; }
}
// A browser also says how the page that asks relates to the one it asks: Docket's own page
// (same-origin), an address typed in by hand (none), or some other page. Another page gets the
// same no from every address of the API, so it can't tell which files or projects exist, or
// set off a search. Tools like curl send nothing of the kind.
const ownPage = (req) => ['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']);

const server = http.createServer(async (req, res) => {
  const m = req.method;
  let p = '';
  try {
    if (!allowed(req)) return send(res, 403, { error: 'Docket only answers its own pages' });
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { throw httpError(400, 'bad address'); }
    p = url.pathname;
    if (!p.startsWith('/api/')) return await serveStatic(res, p);
    if (!ownPage(req)) return send(res, 403, { error: 'Docket only answers its own pages' });

    if (p === '/api/health') return send(res, 200, { ok: true, port: PORT });
    if (p === '/api/state' && m === 'GET') {
      const projects = loadProjects();
      return send(res, 200, {
        areas: AREAS,
        root: { name: path.basename(BASE), shown: BASE_SHOWN },
        links: CONFIG.links,
        projects: projects.projects, mapped: projects.updated || null, source: projects.source || null,
        tasks: loadTasks().tasks,
        usage: loadUsage().snapshots.slice(-60),
        today: today(),
      });
    }
    if (p === '/api/activity' && m === 'GET') return send(res, 200, buildActivity());
    if (p === '/api/activity/refresh' && m === 'POST') {
      scanFolders().then(scanClaude).catch(() => {});
      return send(res, 202, { started: true });
    }
    if (p === '/api/tasks' && m === 'POST') {
      const body = await readBody(req);
      const added = addTasks(Array.isArray(body) ? body : Array.isArray(body.tasks) ? body.tasks : [body]);
      return send(res, 201, { added });
    }
    let hit = p.match(/^\/api\/tasks\/([\w-]+)$/);
    if (hit && m === 'PATCH') return send(res, 200, patchTask(hit[1], await readBody(req)));
    if (p === '/api/projects' && m === 'POST') return send(res, 201, addProject(await readBody(req)));
    hit = p.match(/^\/api\/projects\/([\w-]+)$/);
    if (hit && m === 'PATCH') return send(res, 200, patchProject(hit[1], await readBody(req)));
    hit = p.match(/^\/api\/ref\/([\w-]+)$/);
    if (hit && m === 'GET') return send(res, 200, lookup(hit[1]));
    if (p === '/api/usage' && m === 'POST') return send(res, 201, addUsage(await readBody(req)));
    if (p === '/api/folder') return send(res, 200, await listFolder(url.searchParams.get('path') || ''));
    if (p === '/api/file') return send(res, 200, await readPreview(url.searchParams.get('path') || ''));
    if (p === '/api/recent') return send(res, 200, { files: await recentFiles(url.searchParams.get('path') || '') });
    if (p === '/api/open' && m === 'POST') {
      const body = await readBody(req);
      return send(res, 200, await openOnMac(String(body.path || ''), Boolean(body.reveal)));
    }
    if (p === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim();
      return send(res, 200, { files: q.length >= 2 ? await searchFiles(q) : [] });
    }
    return send(res, 404, { error: 'no such endpoint' });
  } catch (err) {
    if (err.status) return send(res, err.status, { error: err.message });
    // Not a refusal of ours: the details go to the log, not to whoever asked.
    console.error(`docket: ${m} ${p} failed:`, err);
    return send(res, 500, { error: 'Docket ran into a problem' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`docket: http://${HOST}:${PORT} watching ${BASE_SHOWN} (node ${process.version})`);
  if (!exists(BASE)) console.error(`docket: ${BASE_SHOWN} doesn't exist; set "root" in the config file`);
  setTimeout(() => scanFolders().then(scanClaude).catch((e) => console.error('docket scan:', e.message)), 1500);
  setInterval(() => scanFolders().then(scanClaude).catch(() => {}), 20 * 60 * 1000);
  setInterval(selfCheck, 60 * 1000);
});

// A self-check. On one Mac, now and then, node's background workers stopped answering: every
// read that doesn't block (the page's own files, folders, the scans) then waited forever,
// while the rest still answered, /api/health included. Why is not known, and nothing here
// can repair it. So once a minute Docket asks for one small read, and when two minutes pass
// without an answer it ends. Whatever keeps it running (the LaunchAgent) then starts a
// fresh copy.
let unanswered = 0;
function selfCheck() {
  if (unanswered === 2) {
    console.error('docket: file reads stopped answering; ending so that a fresh copy can start');
    // Not process.exit(): on its way out node waits for those same workers, and would wait forever.
    process.kill(process.pid, 'SIGKILL');
  }
  if (unanswered++ > 0) return; // the last check is still waiting
  const answered = () => { unanswered = 0; };
  fsp.stat(PUBLIC).then(answered, answered);
}
