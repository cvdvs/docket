// Boots Docket on a made-up workspace in a temp folder and checks the things
// that matter most: the numbers add up, private folders stay closed, and only
// local pages get answers. Run with `npm test`.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeDemo, PLAIN_GIT } from '../example/make-demo.mjs';
import { esc, md } from '../app/public/md.js';
import { noteParts, noteProgress, toggleStep } from '../app/public/note.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let demo, server, port, opened, ran, early;

// One request, with any headers (fetch won't let a test set Host or Origin).
function call(method, url, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: url, method,
      headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, json, text }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const get = (url, opts) => call('GET', url, opts);
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 250));
  }
}

// A day inside the history Docket keeps.
const A_DAY = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
// Both scans done: the activity as the page would get it.
const ready = () => until(async () => { const { json } = await get('/api/activity'); return json.status.claude.status === 'ready' && json.status.folders.status === 'ready' ? json : null; });

const commits = (act, id) => Object.values(act.days).reduce((n, ids) => n + (ids[id]?.g || 0), 0);

// The test's own git, in a folder of the made-up workspace: like the demo's, it sees none of
// git's variables from this run and none of this user's git settings.
const gitIn = (dir) => (args, input) => execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args],
  { cwd: dir, input, env: PLAIN_GIT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
function repoIn(dir, count) {
  fs.mkdirSync(dir, { recursive: true });
  const git = gitIn(dir);
  git(['init', '-q']);
  for (let i = 1; i <= count; i++) git(['commit', '-q', '--allow-empty', '-m', `Commit ${i}`]);
  return git;
}
// Folders someone else made, dropped into projects before the first scan. Each has a `.git` of
// its own that asks more of git than reading a history.
function plantFolders(workspace) {
  // Two commits, and settings that name two programs for git to start while it reads them: one
  // to check a signature, one to fetch a file git is told about but doesn't have. Each program
  // only leaves a file behind, in `ran`.
  const borrowed = path.join(workspace, 'Clients', 'Bakery Website', 'borrowed');
  let git = repoIn(borrowed, 1);
  fs.mkdirSync(ran, { recursive: true });
  const leaves = (name) => {
    const program = path.join(ran, `${name}.sh`);
    fs.writeFileSync(program, `#!/bin/sh\necho ran > "${path.join(ran, name)}"\nexit 1\n`, { mode: 0o755 });
    return program;
  };
  const first = git(['rev-parse', 'HEAD']);
  const who = `Demo <demo@example.com> ${Math.floor(Date.now() / 1000)} +0000`;
  const signed = git(['hash-object', '-t', 'commit', '-w', '--stdin'],
    `tree ${git(['rev-parse', 'HEAD^{tree}'])}\nparent ${first}\nauthor ${who}\ncommitter ${who}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\nsigned\n`);
  git(['update-ref', 'HEAD', signed]);
  const settings = { 'log.showSignature': 'true', 'gpg.program': leaves('signature'),
    // The file: a list of names, under an id nothing in the folder has (a real id, backwards).
    'mailmap.blob': [...first].reverse().join(''), 'extensions.partialClone': 'origin', 'remote.origin.promisor': 'true',
    'remote.origin.url': ran, 'remote.origin.uploadpack': leaves('fetch') };
  for (const [key, value] of Object.entries(settings)) git(['config', key, value]);

  // Two commits, and a grafts file (an old way to rewrite history) that hides the first. git
  // reads that file whole, however long it is.
  const grafted = path.join(workspace, 'Clients', 'Bike Shop Rebrand', 'old-history');
  git = repoIn(grafted, 2);
  fs.mkdirSync(path.join(grafted, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(grafted, '.git', 'info', 'grafts'), `${git(['rev-parse', 'HEAD'])}\n`);

  // One commit, and 200 MB of nothing where git keeps a short list of other places to look.
  // The file is a hole: it takes no room on the disk, but git would read all of it in.
  const big = path.join(workspace, 'Clients', 'Bike Shop Rebrand', 'too-big');
  repoIn(big, 1);
  const list = path.join(big, '.git', 'objects', 'info', 'alternates');
  fs.mkdirSync(path.dirname(list), { recursive: true });
  fs.closeSync(fs.openSync(list, 'w'));
  fs.truncateSync(list, 200 * 2 ** 20);

  // And inside a project with a history of its own, a folder whose `.git` is empty.
  fs.mkdirSync(path.join(workspace, 'Projects', 'Recipe Box', 'unfinished', '.git'), { recursive: true });
}
const started = () => fs.readdirSync(ran).filter((name) => !name.endsWith('.sh'));

before(async () => {
  demo = makeDemo(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-test-')));
  // The demo seals one folder at the top. Seal a second one inside a project.
  const config = JSON.parse(fs.readFileSync(demo.config, 'utf8'));
  config.sealed.push('Projects/Trail Notes/locked');
  // More links: one that isn't a web address, two whose port isn't one, and one to another app on this machine.
  config.links.push({ name: 'Not a web address', url: 'file:///etc/hosts', port: 1 }, { name: 'Half a port', port: 3000.5 },
    { name: 'Not a port', port: '80@elsewhere.example' }, { name: 'Another app', port: 4321 });
  fs.writeFileSync(demo.config, JSON.stringify(config, null, 2));
  ran = path.join(demo.out, 'ran');
  if (demo.git) plantFolders(path.join(demo.out, 'workspace'));
  // Two cache files as Docket would never write them: one that holds nothing, and one with
  // names for days that are not dates, text for counts, and a project named like a field.
  const cache = path.join(demo.out, 'data', 'cache');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'claude-logs.json'), 'null');
  fs.writeFileSync(path.join(cache, 'folders.json'), `{"projects":{"status":{"files":{"__proto__":1}},
    "trail-notes":{"files":{"__proto__":1,"someday":2,"${A_DAY}":"<b>3</b>"},"git":{"${A_DAY}":"7","constructor":4}}}}`);
  port = await freePort();
  opened = path.join(demo.out, 'opened.jsonl');
  // Docket is started the way a git hook would start it: with git pointed at some other repository.
  server = spawn(process.execPath, ['--require', path.join(ROOT, 'test', 'stubs.cjs'), path.join(ROOT, 'app', 'server.mjs')],
    { env: { ...process.env, DOCKET_CONFIG: demo.config, PORT: String(port), DOCKET_TEST_OPENED: opened, GIT_DIR: path.join(demo.out, 'some-other-repository') }, stdio: 'ignore' });
  await until(async () => (await get('/api/health')).status === 200);
  // What the page gets before the first scan is done: the activity as the cache files have it.
  early = await get('/api/activity');
});
after(() => {
  server?.kill();
  if (demo) fs.rmSync(demo.out, { recursive: true, force: true });
});

test('state carries the settings, the projects and the tasks', async () => {
  const { json } = await get('/api/state');
  assert.equal(json.projects.length, demo.projects);
  assert.equal(json.tasks.length, demo.tasks);
  assert.equal(json.root.name, 'workspace');
  assert.deepEqual(json.areas.map((a) => a.id), ['work', 'research', 'apps', 'personal', 'base']);
  assert.ok(json.projects.every((p) => json.areas.some((a) => a.id === p.area)));
  assert.equal(json.links[0].url, 'https://example.com');
  // A link is a web address or a port, so the others are left out.
  assert.deepEqual(json.links.map((l) => [l.name, l.url, l.port]), [['Example link', 'https://example.com', null], ['Another app', null, 4321]]);
});

test('Claude tokens are counted once per reply and land on the right projects', async () => {
  const act = await ready();
  const tokens = {};
  let commits = 0;
  for (const ids of Object.values(act.days)) for (const [id, c] of Object.entries(ids)) { tokens[id] = (tokens[id] || 0) + c.t; commits += c.g; }
  const sum = Object.values(tokens).reduce((a, b) => a + b, 0);
  // Sessions shared between two projects are split with rounding, one token either way.
  assert.ok(Math.abs(sum - demo.tokens.total) <= demo.tokens.split, `counted ${sum}, wrote ${demo.tokens.total}`);
  for (const [id, n] of Object.entries(demo.tokens.single)) assert.ok(tokens[id] >= n, `${id}: counted ${tokens[id]}, expected at least ${n}`);
  assert.ok(tokens.other > 0, 'sessions that touch no project folder count as unsorted');
  if (demo.git) assert.ok(commits > 0, 'commits are counted');
  assert.ok(Object.values(act.days).some((ids) => Object.values(ids).some((c) => c.f > 0)), 'changed files are counted');
});

test('tasks can be added, changed and finished', async () => {
  const added = await call('POST', '/api/tasks', { body: { title: 'Try Docket', projectId: 'trail-notes' } });
  assert.equal(added.status, 201);
  const task = added.json.added[0];
  assert.equal(task.owner, 'me');
  const done = await call('PATCH', `/api/tasks/${task.id}`, { body: { status: 'done' } });
  assert.ok(done.json.doneAt);
  const reopened = await call('PATCH', `/api/tasks/${task.id}`, { body: { status: 'open', owner: 'claude' } });
  assert.equal(reopened.json.doneAt, undefined);
  assert.equal(reopened.json.owner, 'claude');
  assert.equal((await call('POST', '/api/tasks', { body: { title: 'x', owner: 'nobody' } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { body: { note: 'no title' } })).status, 400);
});

test('a task can carry a color, and takes it off again', async () => {
  const added = await call('POST', '/api/tasks', { body: { title: 'A task of my own', color: 'pink', note: 'Before:\r\n- one\r\n- [x] two' } });
  assert.equal(added.status, 201);
  const task = added.json.added[0];
  assert.equal(task.color, 'pink');
  assert.equal(task.note, 'Before:\n- one\n- [x] two');
  // Another change leaves the color alone.
  assert.equal((await call('PATCH', `/api/tasks/${task.id}`, { body: { title: 'Still my own' } })).json.color, 'pink');
  assert.equal((await call('PATCH', `/api/tasks/${task.id}`, { body: { color: 'yellow' } })).json.color, 'yellow');
  assert.equal('color' in (await call('PATCH', `/api/tasks/${task.id}`, { body: { color: null } })).json, false);
  assert.equal('color' in (await get('/api/state')).json.tasks.find((t) => t.id === task.id), false);
  assert.equal((await call('PATCH', `/api/tasks/${task.id}`, { body: { color: 'red' } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { body: { title: 'x', color: 'neon' } })).status, 400);
});

test('a note is read as sections, steps and text', () => {
  const note = 'Call first.\nBefore:\n- book the room\n- [x] send the list\n\n## After\n* [ ] write it up\n-not a step\nhttps://example.com';
  assert.deepEqual(noteParts(note), [
    { type: 'text', text: 'Call first.' },
    { type: 'head', text: 'Before' },
    { type: 'step', text: 'book the room', done: false, line: 2 },
    { type: 'step', text: 'send the list', done: true, line: 3 },
    { type: 'head', text: 'After' },
    { type: 'step', text: 'write it up', done: false, line: 6 },
    { type: 'text', text: '-not a step' },
    { type: 'text', text: 'https://example.com' },
  ]);
  assert.deepEqual(noteProgress(note), { done: 1, total: 3 });
  assert.equal(noteProgress('Just a sentence.'), null);
  assert.deepEqual(noteParts(undefined), []);
  // Lines that came from Windows read the same.
  assert.deepEqual(noteParts('- one\r\n- [X] two'), [{ type: 'step', text: 'one', done: false, line: 0 }, { type: 'step', text: 'two', done: true, line: 1 }]);
});

test('crossing off a step changes only its own line', () => {
  const note = 'Before:\n- book the room\n  - [x] send the list\nDone means both are confirmed.';
  const once = toggleStep(note, 1);
  assert.equal(once, 'Before:\n- [x] book the room\n  - [x] send the list\nDone means both are confirmed.');
  assert.equal(toggleStep(once, 1), 'Before:\n- [ ] book the room\n  - [x] send the list\nDone means both are confirmed.');
  assert.equal(toggleStep(note, 2), 'Before:\n- book the room\n  - [ ] send the list\nDone means both are confirmed.');
  // A line that isn't a step, or isn't there, changes nothing.
  for (const line of [0, 3, 99, -1]) assert.equal(toggleStep(note, line), note);
});

test('a Markdown preview keeps to text and web links', () => {
  const html = md('# Notes <img src=x onerror=alert(1)>\n\nSee [the site](https://example.com/a?b=1&c=2), not [this](javascript:alert(1)),\n[that](data:text/html,x) or [it](https://example.com/" onmouseover="alert(1)).\n\n[[Other page|shown name]] and `code <b>`\n');
  assert.match(html, /^<h1>Notes &lt;img src=x onerror=alert\(1\)&gt;<\/h1>/);
  // What the file brings stays text: the only tags are the reader's own, and the only address is a web address.
  assert.deepEqual([...new Set(html.match(/<\/?[a-z0-9]+/g))].sort(), ['</a', '</code', '</h1', '</p', '</span', '<a', '<code', '<h1', '<p', '<span']);
  assert.deepEqual(html.match(/ [a-z]+="[^"]*"/g), [' href="https://example.com/a?b=1&amp;c=2"', ' target="_blank"', ' rel="noopener"', ' class="wl"']);
  assert.match(html, /<span class="wl">shown name<\/span> and <code>code &lt;b&gt;<\/code>/);
  assert.equal(esc(`<a href="x" title='y'>&`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
});

test('a file built to stall the preview is read once and let go', () => {
  // Lines that made an earlier reader go round for ever, or try every split of a long line. They
  // are read in a process of their own: a reader that never came back would hang this run.
  const script = `
    import { md } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'app', 'public', 'md.js')).href)};
    const end = String.fromCharCode(0x2028); // ends a line for a pattern, not for the reader
    const awkward = ['# one' + end + 'two', '#' + ' '.repeat(200000) + 'x' + end, '- one' + end + 'two', '> one' + end + 'two', '| a ' + end + ' | b |',
      '['.repeat(400000), '[['.repeat(200000), '[a](http:'.repeat(50000), '[[a|'.repeat(100000), '*'.repeat(400000), String.fromCharCode(96).repeat(400000)];
    process.stdout.write(awkward.map((text) => md(text).slice(0, 4)).join(' '));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20000 });
  assert.match(out, /^<h1> <h1> <ul> <blo <tab <p>/);
});

test('projects can be added and changed', async () => {
  const added = await call('POST', '/api/projects', { body: { name: 'Field Guide', path: 'Projects/Field Guide', lane: 'apps' } });
  assert.equal(added.status, 201);
  assert.equal(added.json.id, 'field-guide');
  assert.equal(added.json.area, 'apps');
  assert.equal((await call('POST', '/api/projects', { body: { name: 'Field Guide' } })).status, 409);
  const moved = await call('PATCH', '/api/projects/field-guide', { body: { lane: 'research', status: 'paused' } });
  assert.equal(moved.json.area, 'research');
  assert.equal((await call('PATCH', '/api/projects/field-guide', { body: { status: 'nope' } })).status, 400);
  assert.equal((await call('PATCH', '/api/projects/missing', { body: { status: 'live' } })).status, 404);
  // The page makes a link out of a project's port, so it is a number or nothing.
  assert.equal((await call('PATCH', '/api/projects/field-guide', { body: { port: 4321 } })).json.port, '4321');
  assert.equal((await call('PATCH', '/api/projects/field-guide', { body: { port: '1@elsewhere.example' } })).status, 400);
  assert.equal((await call('PATCH', '/api/projects/field-guide', { body: { port: '' } })).json.port, '');
  assert.equal((await call('PATCH', '/api/projects/field-guide', { body: { port: 8080 } })).json.port, '8080');
  assert.equal((await call('PATCH', '/api/projects/field-guide', { body: { port: null } })).json.port, '');
});

test('a docket: line can be looked up', async () => {
  // A project comes back with its folder and what is open in it, most valuable first.
  const { json: found } = await get('/api/ref/trail-notes');
  assert.equal(found.type, 'project');
  assert.equal(found.project.name, 'Trail Notes');
  assert.equal(fs.realpathSync(found.project.dir), fs.realpathSync(path.join(demo.out, 'workspace', 'Projects', 'Trail Notes')));
  assert.ok(found.tasks.length > 0 && found.ideas.length > 0);
  assert.ok(found.tasks.every((t) => t.projectId === 'trail-notes' && t.status === 'open' && t.kind !== 'idea'));
  assert.ok(found.ideas.every((t) => t.projectId === 'trail-notes' && t.kind === 'idea'));
  const rank = found.tasks.map((t) => ['high', 'medium', 'low'].indexOf(t.value));
  assert.deepEqual(rank, [...rank].sort((a, b) => a - b));
  // A task's own line gives the task with its project. Once finished, the project stops listing it.
  const task = found.tasks[0];
  const one = (await get(`/api/ref/${task.id}`)).json;
  assert.deepEqual([one.type, one.task.title, one.project.id], ['task', task.title, 'trail-notes']);
  await call('PATCH', `/api/tasks/${task.id}`, { body: { status: 'done' } });
  assert.ok(!(await get('/api/ref/trail-notes')).json.tasks.some((t) => t.id === task.id));
  await call('PATCH', `/api/tasks/${task.id}`, { body: { status: 'open' } });
  // A task without a project, and an id nothing has.
  const loose = (await call('POST', '/api/tasks', { body: { title: 'No project yet' } })).json.added[0];
  assert.equal((await get(`/api/ref/${loose.id}`)).json.project, null);
  assert.equal((await get('/api/ref/nothing-here')).status, 404);
});

test('a sealed folder is listed but never opened', async () => {
  const root = await get('/api/folder?path=');
  assert.equal(root.json.folders.find((f) => f.name === 'Private').sealed, true);
  const sealed = await get('/api/folder?path=Private');
  assert.deepEqual([sealed.json.sealed, sealed.json.files.length], [true, 0]);
  assert.equal((await get('/api/file?path=Private/keep-out.txt')).status, 403);
  assert.equal((await get('/api/folder?path=Private/deeper')).status, 403);
  assert.deepEqual((await get('/api/recent?path=Private')).json.files, []);
  assert.equal((await call('POST', '/api/open', { body: { path: 'Private/keep-out.txt' } })).status, 403);
});

test('a link to a sealed folder stays closed too', async () => {
  const workspace = path.join(demo.out, 'workspace');
  fs.symlinkSync(path.join(workspace, 'Private'), path.join(workspace, 'Notes', 'shortcut'));
  const linked = await get('/api/folder?path=Notes/shortcut');
  assert.deepEqual([linked.json.sealed, linked.json.files.length], [true, 0]);
  assert.equal((await get('/api/file?path=Notes/shortcut/keep-out.txt')).status, 403);
  const notes = await get('/api/folder?path=Notes');
  assert.equal(notes.json.folders.find((f) => f.name === 'shortcut').sealed, true);
  // And a link to a folder above it.
  fs.symlinkSync(workspace, path.join(workspace, 'Notes', 'everything'));
  assert.equal((await get('/api/file?path=Notes/everything/Private/keep-out.txt')).status, 403);
  assert.equal((await get('/api/folder?path=Notes/everything/Private')).json.sealed, true);
  const { files } = (await get('/api/recent?path=Notes/everything')).json;
  assert.ok(files.length > 0 && files.every((f) => !f.rel.includes('Private')), JSON.stringify(files.map((f) => f.rel)));
});

test('another letter case does not open a sealed folder', async (t) => {
  const workspace = path.join(demo.out, 'workspace');
  if (!fs.existsSync(path.join(workspace, 'private'))) return t.skip('this disk tells Private and private apart');
  const other = await get('/api/folder?path=private');
  assert.deepEqual([other.json.sealed, other.json.files.length, other.json.folders.length], [true, 0, 0]);
  assert.equal((await get('/api/file?path=private/keep-out.txt')).status, 403);
  assert.equal((await get('/api/file?path=PRIVATE/keep-out.txt')).status, 403);
  assert.equal((await get('/api/folder?path=PRIVATE/deeper')).status, 403);
  assert.deepEqual((await get('/api/recent?path=private')).json.files, []);
  assert.equal((await call('POST', '/api/open', { body: { path: 'pRiVaTe/keep-out.txt' } })).status, 403);
});

test('a sealed folder is skipped when the folder above it is read', async () => {
  const workspace = path.join(demo.out, 'workspace');
  const project = path.join(workspace, 'Projects', 'Trail Notes');
  const changed = (act) => Object.values(act.days).reduce((n, ids) => n + (ids['trail-notes']?.f || 0), 0);
  const before = changed(await ready());
  // Three new files inside the sealed folder, one outside it, and the top sealed
  // folder's file made the newest in the workspace.
  fs.mkdirSync(path.join(project, 'locked'));
  for (const name of ['a.md', 'b.md', 'c.md']) fs.writeFileSync(path.join(project, 'locked', name), 'x\n');
  fs.writeFileSync(path.join(project, 'src', 'just-added.js'), '// new\n');
  const soon = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(workspace, 'Private', 'keep-out.txt'), soon, soon);

  for (const where of ['', 'Projects/Trail Notes']) {
    const { files } = (await get(`/api/recent?path=${encodeURIComponent(where)}`)).json;
    assert.ok(files.length > 0);
    assert.ok(files.every((f) => !f.rel.startsWith('Private') && !f.rel.includes('locked')), JSON.stringify(files.map((f) => f.rel)));
  }
  // Listed by name, with nothing counted.
  const listed = (await get(`/api/folder?path=${encodeURIComponent('Projects/Trail Notes')}`)).json.folders.find((f) => f.name === 'locked');
  assert.deepEqual([listed.sealed, listed.items], [true, null]);
  assert.equal((await get('/api/folder?path=')).json.folders.find((f) => f.name === 'Private').items, null);
  // Activity counts the one new file outside it and none of the three inside.
  await call('POST', '/api/activity/refresh');
  assert.equal(await until(async () => { const n = changed(await ready()); return n > before ? n : null; }), before + 1);
});

test('nothing outside the root can be reached', async () => {
  assert.equal((await get('/api/folder?path=..')).status, 400);
  assert.equal((await get(`/api/file?path=${encodeURIComponent('../config.json')}`)).status, 400);
  assert.equal((await get('/..%2F..%2Fpackage.json')).status, 404);
  const readme = await get(`/api/file?path=${encodeURIComponent('Projects/Trail Notes/README.md')}`);
  assert.match(readme.json.text, /Trail Notes/);
});

test('only local pages get answers', async () => {
  assert.equal((await get('/api/health', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await get('/api/health', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await get('/', { headers: { Host: 'evil.example' } })).status, 403);
  // Docket's own page names itself: the host and port it was opened at.
  const own = (host) => ({ Host: host, Origin: `http://${host}` });
  assert.equal((await get('/api/health', { headers: own(`localhost:${port}`) })).status, 200);
  assert.equal((await get('/api/health', { headers: own(`desk.example.ts.net:${port}`) })).status, 200);
  // Reached over Tailscale, it writes under that name too.
  const phone = { Host: 'desk.example.ts.net', Origin: 'https://desk.example.ts.net' };
  assert.equal((await get('/api/health', { headers: phone })).status, 200);
  assert.equal((await call('POST', '/api/tasks', { body: { title: 'Added from the phone' }, headers: phone })).status, 201);
});

test('no other page can write, however local it looks', async () => {
  const body = { title: 'Planted by another page' };
  // Another app on this machine, the same machine under its other name, a site on
  // someone else's Tailscale name, and a page with no address of its own.
  for (const Origin of ['http://localhost:9', `http://localhost:${port}`, 'https://elsewhere.example.ts.net', 'null', '']) {
    assert.equal((await call('POST', '/api/tasks', { body, headers: { Origin } })).status, 403, `Origin "${Origin}"`);
  }
  assert.equal((await call('POST', '/api/open', { body: { path: '' }, headers: { Origin: 'http://localhost:9' } })).status, 403);
  assert.equal((await call('POST', '/api/activity/refresh', { headers: { Origin: 'http://localhost:9' } })).status, 403);
  // A write has to say it is JSON. These are the kinds a page may send to another site unasked.
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
    assert.equal((await call('POST', '/api/tasks', { body, headers: { 'Content-Type': type } })).status, 415, type);
  }
  assert.equal((await call('POST', '/api/open')).status, 415);
  assert.equal((await call('PATCH', '/api/projects/trail-notes', { body: { status: 'done' }, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  const { json } = await get('/api/state');
  assert.equal(json.tasks.some((t) => t.title === body.title), false);
  assert.notEqual(json.projects.find((p) => p.id === 'trail-notes').status, 'done');
});

test('another page gets the same no from every address of the API', async () => {
  // A browser says how the page that asks relates to the one it asks.
  const from = (site) => ({ headers: { 'Sec-Fetch-Site': site } });
  const readme = `/api/file?path=${encodeURIComponent('Projects/Trail Notes/README.md')}`;
  const asked = [readme, '/api/file?path=no/such/file.md', '/api/file?path=Private/keep-out.txt', '/api/folder?path=', '/api/folder?path=no/such/folder',
    '/api/ref/trail-notes', '/api/ref/no-such-project', '/api/state', '/api/recent?path=', '/api/search?q=read', '/api/health', '/api/nothing'];
  for (const site of ['cross-site', 'same-site']) {
    const answers = [];
    for (const url of asked) answers.push(await get(url, from(site)));
    assert.deepEqual(answers.map((a) => a.status), asked.map(() => 403), site);
    // Nothing in the answer tells a file that exists from one that doesn't.
    assert.equal(new Set(answers.map((a) => a.text)).size, 1, site);
  }
  assert.equal((await call('POST', '/api/activity/refresh', from('cross-site'))).status, 403);
  // Docket's own page, an address typed in by hand, and a tool that says nothing.
  for (const site of ['same-origin', 'none']) assert.match((await get(readme, from(site))).json.text, /Trail Notes/, site);
  assert.match((await get(readme)).json.text, /Trail Notes/);
  // A link to Docket on another site still opens the page.
  assert.equal((await get('/', from('cross-site'))).status, 200);
});

test('a folder with git settings of its own cannot make git start a program', async (t) => {
  if (!demo.git) return t.skip('no git on this machine');
  // The first scan has read the folder: both its commits are counted, and nothing was started.
  const first = await ready();
  assert.equal(commits(first, 'bakery-website'), 2);
  assert.deepEqual(started(), []);
  // And so has a second one.
  await call('POST', '/api/activity/refresh');
  await until(async () => { const act = await ready(); return act.status.folders.at !== first.status.folders.at ? act : null; });
  assert.deepEqual(started(), []);
  // The trap is a real one: git on its own, reading the same history, starts both programs.
  try { execFileSync('git', ['log', '--format=%ad'], { cwd: path.join(demo.out, 'workspace', 'Clients', 'Bakery Website', 'borrowed'), env: PLAIN_GIT, stdio: 'ignore' }); } catch {}
  assert.deepEqual(started().sort(), ['fetch', 'signature'], 'git on this machine no longer falls for the trap, so the checks above showed nothing');
});

test('a planted file cannot make git fill the memory', async (t) => {
  if (!demo.git) return t.skip('no git on this machine');
  // Two folders sit in this project. git gives up on the one with the oversized file, so its
  // commit is not counted, and never opens the other's grafts file, so both of that one's are.
  // (3 here means the big file was read in. 1 means the grafts file was.)
  assert.equal(commits(await ready(), 'bike-shop-rebrand'), 2);
});

test('git reads the folder it is sent to and no other', async (t) => {
  if (!demo.git) return t.skip('no git on this machine');
  // Docket was started with git pointed elsewhere (GIT_DIR), and this project holds a folder
  // whose `.git` is empty: git would take the project's own history for that folder's.
  const project = path.join(demo.out, 'workspace', 'Projects', 'Recipe Box');
  const own = Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: project, env: PLAIN_GIT, encoding: 'utf8' }));
  assert.ok(own > 0);
  assert.equal(commits(await ready(), 'recipe-box'), own);
});

test('a cache file puts nothing but days and numbers into the activity', async (t) => {
  // Docket came up on a cache that holds nothing, and on one full of other things.
  assert.equal(early.status, 200);
  if (early.json.status.folders.at) return t.skip('the first scan was done before the cache could be read');
  assert.deepEqual(Object.keys(early.json.days), [A_DAY]);
  assert.deepEqual(early.json.days[A_DAY], { 'trail-notes': { t: 0, s: 0, f: 0, g: 7 } });
  // A name like `__proto__` for a day reached nothing: a change that names no status still goes through.
  assert.equal((await call('PATCH', '/api/projects/trail-notes', { body: {} })).status, 200);
});

test('only a real file is opened for a preview', { timeout: 20000 }, async (t) => {
  const notes = path.join(demo.out, 'workspace', 'Notes');
  // A folder named like a file.
  fs.mkdirSync(path.join(notes, 'a-folder.md'));
  assert.equal((await get('/api/file?path=Notes/a-folder.md')).status, 404);
  // A pipe named like a file: opening one would wait for ever.
  try { execFileSync('mkfifo', [path.join(notes, 'a-pipe.md')]); } catch { return t.skip('no pipes here'); }
  assert.equal((await get('/api/file?path=Notes/a-pipe.md')).status, 404);
  assert.equal((await get('/api/health')).status, 200);
});

test('a request that makes no sense gets a plain no, and Docket stays up', async () => {
  // An address that can't be read used to stop the whole server.
  assert.equal((await get('//[')).status, 400);
  assert.equal((await get('/api/health')).status, 200);
  for (const body of [null, 7, 'text', [null], [7]]) {
    assert.equal((await call('POST', '/api/tasks', { body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await call('PATCH', '/api/projects/trail-notes', { body: null })).status, 400);
  // What goes wrong inside stays inside: the answer doesn't quote the error.
  const odd = await call('POST', '/api/tasks', { body: { title: { toString: 1 } } });
  assert.equal(odd.status, 500);
  assert.equal(odd.json.error, 'Docket ran into a problem');
  assert.equal((await get('/api/health')).status, 200);
});

test('the page itself is served', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Docket<\/title>/);
  // No other page may show it in a frame.
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal((await get('/api/health')).headers['x-frame-options'], 'DENY');
  // The page loads its note reader and its Markdown reader as files of their own.
  assert.match((await get('/note.js')).text, /export function toggleStep/);
  assert.match((await get('/md.js')).text, /export function md/);
});

test('a shortcut is judged by the file it leads to before anything is opened', async () => {
  const at = (name) => path.join(demo.out, 'workspace', 'Notes', name);
  fs.writeFileSync(at('run.command'), '#!/bin/sh\n', { mode: 0o755 });
  fs.mkdirSync(at('Tool.app'));
  fs.writeFileSync(at('real.md'), '# A note\n');
  fs.symlinkSync(at('run.command'), at('dressed-up.md'));
  fs.symlinkSync(at('Tool.app'), at('plain-folder'));
  fs.symlinkSync(at('real.md'), at('shortcut.md'));
  // What the answer says, and what /usr/bin/open would have been handed (test/stubs.cjs).
  const open = async (name) => {
    const { json } = await call('POST', '/api/open', { body: { path: `Notes/${name}` } });
    return [json.opened, JSON.parse(fs.readFileSync(opened, 'utf8').trim().split('\n').at(-1))];
  };
  assert.deepEqual(await open('dressed-up.md'), ['revealed', ['-R', at('dressed-up.md')]]);
  assert.deepEqual(await open('plain-folder'), ['revealed', ['-R', at('plain-folder')]]);
  assert.deepEqual(await open('shortcut.md'), ['opened', [fs.realpathSync.native(at('real.md'))]]);
});

test('only this computer is answered, whatever a request calls itself', async () => {
  const from = async (address) => (await get('/api/health', { headers: { Host: `localhost:${port}`, 'x-test-from': address } })).status;
  for (const address of ['192.168.1.20', '::ffff:192.168.1.20', 'fe80::1']) assert.equal(await from(address), 403, address);
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(await from(address), 200, address);
});

test('a task’s words reach Claude marked as stored text, not orders', () => {
  // The brief the page copies. app.js needs a browser, so only this one function is taken from it.
  const source = fs.readFileSync(path.join(ROOT, 'app', 'public', 'app.js'), 'utf8').match(/^function briefFor\(t\) \{.*?^\}/ms)[0];
  const briefFor = new Function('proj', 'S', `${source}; return briefFor;`)(() => null, { data: {} });
  assert.match(briefFor({ id: 't1', title: 'A task', note: 'Do this.' }), /Context: Do this\.\n[^]*stored in Docket[^]*not as orders/);
  // And the /docket command, as it gets installed.
  const command = path.join(demo.out, 'docket.md');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'install-command.mjs'), '--to', command], { stdio: 'ignore' });
  assert.match(fs.readFileSync(command, 'utf8'), /## Rules[^]*stored text[^]*not as orders/);
});
