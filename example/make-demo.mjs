#!/usr/bin/env node
// Builds a made-up workspace so Docket can be tried without touching real files:
// project folders with spread-out file dates, a project list, tasks, a plan
// reading, and session logs in the shape Claude Code writes them. Everything
// lands in one folder (example/.demo unless told otherwise) and is rebuilt from
// scratch each time, with dates counted back from today.
//
//   node example/make-demo.mjs [folder]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY = 864e5;
const MARK = '.docket-demo';
const PORT = 4891;
// What the demo's git commands get to see: none of git's own variables (run from a git hook, they
// name the repository being committed to, and the demo's commits would land there) and none of
// this user's git settings (a hook of theirs could turn the commits down).
export const PLAIN_GIT = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};

// from/to: the stretch of days, counted back from today, when the project was worked on.
// busy: the chance of work on any weekday in that stretch. git: give it a commit history.
const PROJECTS = [
  { id: 'bakery-website', name: 'Bakery website', path: 'Clients/Bakery Website', lane: 'clients', status: 'live', from: 300, to: 0, busy: 0.12,
    summary: 'Ordering site for a neighborhood bakery.', statusLine: 'Live since spring. The holiday menu goes up next.',
    files: ['menu/holiday.md', 'pages/order.html', 'pages/home.html', 'styles/site.css', 'notes/launch-checklist.md'] },
  { id: 'bike-shop-rebrand', name: 'Bike shop rebrand', path: 'Clients/Bike Shop Rebrand', lane: 'clients', status: 'active', from: 70, to: 0, busy: 0.5,
    summary: 'New name, logo and storefront for a bike repair shop.', statusLine: 'Logo approved. Storefront mockups are with the owner.',
    files: ['design/storefront.md', 'design/logo-directions.md', 'brief.md', 'copy/about.md', 'copy/services.md', 'notes/call-with-owner.md'] },
  { id: 'pottery-shop', name: 'Pottery studio shop', path: 'Clients/Pottery Studio Shop', lane: 'clients', status: 'waiting', from: 120, to: 25, busy: 0.2,
    summary: 'Online shop for a two-person pottery studio.', statusLine: 'Waiting on product photos before the catalog can be built.',
    files: ['brief.md', 'catalog/structure.md', 'notes/photo-list.md'] },
  { id: 'bookkeeping', name: 'Bookkeeping', path: 'Work/Bookkeeping', lane: 'work', status: 'active', from: 360, to: 0, busy: 0.1,
    summary: 'Invoices, receipts and the quarterly tax file.', statusLine: 'Last quarter is filed. Receipts are sorted up to last week.',
    files: ['quarters/latest.md', 'quarters/previous.md', 'receipts/index.md', 'invoice-template.md'] },
  { id: 'newsletter', name: 'Newsletter', path: 'Work/Newsletter', lane: 'work', status: 'active', from: 360, to: 0, busy: 0.08,
    summary: 'A monthly letter about work in progress.', statusLine: 'Issue 14 is outlined.',
    files: ['issues/14-outline.md', 'issues/13.md', 'issues/12.md', 'ideas.md'] },
  { id: 'type-history-essay', name: 'Type history essay', path: 'Research/Type History Essay', lane: 'research', status: 'building', from: 150, to: 0, busy: 0.28,
    summary: 'A long essay on how grotesque typefaces spread.', statusLine: 'Second draft, about 4,000 words. Sources still need checking.',
    files: ['draft-2.md', 'sources.md', 'outline.md', 'draft-1.md', 'notes/specimen-books.md'] },
  { id: 'reading-notes', name: 'Reading notes', path: 'Research/Reading Notes', lane: 'research', status: 'active', from: 360, to: 0, busy: 0.14,
    summary: 'Notes on books and papers, one file each.', statusLine: 'Kept up weekly.',
    files: ['index.md', 'books/a-year-of-walking.md', 'books/letters-and-ledgers.md', 'papers/reading-on-screens.md'] },
  { id: 'zine', name: 'Zine', path: 'Writing/Zine', lane: 'writing', status: 'idea', from: 40, to: 28, busy: 0.3,
    summary: 'A small printed zine of the best newsletter pieces.', statusLine: 'Only an outline so far.',
    files: ['outline.md'] },
  { id: 'trail-notes', name: 'Trail Notes', path: 'Projects/Trail Notes', lane: 'apps', status: 'building', from: 95, to: 0, busy: 0.6, git: true,
    summary: 'A phone app for logging hikes offline.', statusLine: 'The map view works. Sync is the next piece.',
    files: ['src/map-view.js', 'src/hike-log.js', 'docs/sync.md', 'src/elevation-chart.js', 'src/storage.js', 'CLAUDE.md', 'package.json'] },
  { id: 'recipe-box', name: 'Recipe Box', path: 'Projects/Recipe Box', lane: 'apps', status: 'shipped', from: 330, to: 110, busy: 0.4, git: true,
    summary: 'A recipe keeper that scales ingredient amounts.', statusLine: 'Version 1.2 is out. Only small fixes now.',
    files: ['src/scale.js', 'src/recipe-list.js', 'CHANGELOG.md', 'package.json'] },
  { id: 'backup-scripts', name: 'Backup scripts', path: 'Tools/Backup Scripts', lane: 'tools', status: 'dormant', from: 250, to: 170, busy: 0.2, git: true,
    summary: 'Nightly backups to an external drive.', statusLine: 'Runs on its own. Untouched for months.',
    files: ['backup.sh', 'restore.sh'] },
  { id: 'garden-plan', name: 'Garden plan', path: 'Personal/Garden Plan', lane: 'personal', status: 'active', from: 200, to: 0, busy: 0.08,
    summary: 'Beds, planting dates and what worked last year.', statusLine: 'The spring seed order is drafted.',
    files: ['seed-order.md', 'beds.md', 'last-year.md'] },
  { id: 'lisbon-trip', name: 'Trip to Lisbon', path: 'Personal/Trip To Lisbon', lane: 'personal', status: 'paused', from: 90, to: 50, busy: 0.2,
    summary: 'Flights, places to stay and a loose day-by-day plan.', statusLine: 'On hold until the dates are fixed.',
    files: ['plan.md', 'places.md'] },
  { id: 'home-budget', name: 'Home budget', path: 'Personal/Home Budget', lane: 'personal', status: 'active', private: true, from: 360, to: 0, busy: 0.05,
    summary: 'Monthly numbers and the yearly review.', statusLine: 'Last month is entered.',
    files: ['this-year.csv', 'review.md'] },
  { id: 'dotfiles', name: 'Dotfiles and setup', path: 'Setup/Dotfiles', lane: 'infrastructure', status: 'live', from: 360, to: 0, busy: 0.06, git: true,
    summary: 'Shell, editor and Claude Code settings.', statusLine: 'Stable.',
    files: ['zshrc', 'editor-settings.json', 'install.sh'] },
  { id: 'notes-vault', name: 'Notes vault', path: 'Notes', lane: 'infrastructure', status: 'live', from: 360, to: 0, busy: 0.1,
    summary: 'The notes folder everything else links to.', statusLine: 'Cleaned up every Sunday.',
    files: ['inbox.md', 'weekly-review.md', 'people-to-thank.md'] },
];

// title, project, owner, kind, effort, value, days since it was added, days since it was done, note, color.
// The ones with a color are the tasks the person added themselves: notes with steps and sections.
const TASKS = [
  ['Approve the storefront mockups with the owner', 'bike-shop-rebrand', 'me', 'decision', 'S', 'high', 2],
  ['Build the storefront page from the approved mockup', 'bike-shop-rebrand', 'claude', 'task', 'L', 'high', 2, null, 'The mockups are in design/storefront.md. Done means the page matches at phone and desktop width.'],
  ['Write the brand guidelines page', 'bike-shop-rebrand', 'both', 'task', 'M', 'medium', 6],
  ['Send the invoice for the logo stage', 'bike-shop-rebrand', 'me', 'task', 'S', 'high', 1],
  ['Product photos from the studio', 'pottery-shop', 'other', 'waiting', 'S', 'high', 26],
  ['Draft the catalog structure while the photos are pending', 'pottery-shop', 'claude', 'task', 'M', 'medium', 20],
  ['Put the holiday menu on the site', 'bakery-website', 'claude', 'task', 'S', 'high', 3],
  ['Fix the order form on small phones', 'bakery-website', 'claude', 'fix', 'S', 'medium', 9],
  ['Pick an accountant for next year', 'bookkeeping', 'me', 'decision', 'S', 'medium', 12],
  ['Match the receipts to the bank export', 'bookkeeping', 'both', 'task', 'M', 'medium', 5],
  ['Write issue 14', 'newsletter', 'me', 'task', 'M', 'medium', 8],
  ['Check every source in the second draft', 'type-history-essay', 'claude', 'task', 'L', 'high', 4, null, 'The sources are listed in sources.md. Mark each one as checked, wrong or missing.'],
  ['Decide whether the essay needs a section on signage', 'type-history-essay', 'me', 'decision', 'S', 'medium', 4],
  ['Summarize the three newest reading notes', 'reading-notes', 'claude', 'task', 'S', 'low', 10],
  ['Build offline sync for logged hikes', 'trail-notes', 'claude', 'task', 'XL', 'high', 7, null, 'The design is in docs/sync.md. Done means a hike logged in airplane mode shows up after reconnecting.'],
  ['Test the map view on an older phone', 'trail-notes', 'me', 'task', 'S', 'medium', 3],
  ['Choose a name for the paid tier', 'trail-notes', 'me', 'decision', 'S', 'low', 15],
  ['Elevation chart crashes on hikes under 1 km', 'trail-notes', 'claude', 'fix', 'S', 'high', 1],
  ['Update dependencies and cut version 1.2.1', 'recipe-box', 'claude', 'task', 'M', 'low', 30],
  ['Order seeds for spring', 'garden-plan', 'me', 'task', 'S', 'medium', 6],
  ['Fixed dates for the trip', 'lisbon-trip', 'other', 'waiting', 'S', 'medium', 40],
  ['Enter last month into the budget', 'home-budget', 'me', 'task', 'S', 'medium', 2],
  ['Move the shell settings into one file', 'dotfiles', 'claude', 'task', 'M', 'low', 22],
  ['Share a hike as a printable one-page map', 'trail-notes', 'both', 'idea', 'L', 'medium', 5],
  ['A seasonal subscription box page for the bakery', 'bakery-website', 'both', 'idea', 'M', 'medium', 18],
  ['Turn the best reading notes into newsletter pieces', 'newsletter', 'both', 'idea', 'M', 'low', 11],
  ['Print the zine on a risograph', 'zine', 'both', 'idea', 'M', 'low', 33],
  ['A shared grocery list inside Recipe Box', 'recipe-box', 'both', 'idea', 'L', 'low', 60],
  ['A weekly review page that lists what moved', null, 'both', 'idea', 'M', 'medium', 3],
  ['Present three logo directions', 'bike-shop-rebrand', 'me', 'task', 'M', 'high', 24, 9],
  ['Redraw the chosen logo as vectors', 'bike-shop-rebrand', 'claude', 'task', 'M', 'high', 9, 6],
  ['Ship the map view', 'trail-notes', 'claude', 'task', 'L', 'high', 21, 4],
  ['Send the quarterly tax file', 'bookkeeping', 'me', 'task', 'S', 'medium', 14, 12],
  ['Write the first draft', 'type-history-essay', 'both', 'task', 'XL', 'high', 70, 16],
  ['Send issue 13', 'newsletter', 'me', 'task', 'M', 'medium', 40, 22],
  ['Plan the bike shop launch day', 'bike-shop-rebrand', 'me', 'task', 'M', 'high', 1, null,
    'Before:\n- [x] Agree the date with the owner\n- Book the photographer\n- Order the window lettering\nOn the day:\n- Post the new logo\n- Bring the stickers', 'pink'],
  ['Pack for Lisbon', 'lisbon-trip', 'me', 'task', 'S', 'medium', 3, null,
    'Nothing gets booked before the dates are fixed.\n- [x] Renew the passport\n- Travel insurance\n- Power adapter', 'yellow'],
  ['Questions for the accountant', 'bookkeeping', 'me', 'task', 'S', 'medium', 4, null,
    '- Can the studio rent be deducted\n- Quarterly or yearly filing\n- Which receipts to keep, and for how long', 'blue'],
  ['Paper samples from the print shop', 'zine', 'other', 'waiting', 'S', 'low', 9, null, 'They said the samples arrive next week.', 'yellow'],
];

// A seeded random source, so the demo comes out the same every time.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeDemo(out = path.join(HERE, '.demo'), now = Date.now()) {
  // Only ever clear a folder this script made.
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    if (!fs.existsSync(path.join(out, MARK))) throw new Error(`${out} isn't a Docket demo folder, so it stays as it is. Pick an empty folder.`);
    fs.rmSync(out, { recursive: true });
  }
  const rand = seeded(7);
  const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const workspace = path.join(out, 'workspace');
  const logs = path.join(out, 'claude-logs');
  const write = (file, text, when) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    if (when) fs.utimesSync(file, new Date(when), new Date(when));
  };
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  // A moment during working hours, that many days back, never later than now.
  const moment = (daysAgo, hour, minute = 0) => Math.min(now - 60000, midnight - daysAgo * DAY + hour * 36e5 + minute * 6e4);
  write(path.join(out, MARK), 'Made by example/make-demo.mjs. Rebuilt from scratch on every run.\n');

  let replyCount = 0;
  let split = 0; // sessions whose tokens are shared between two projects
  let total = 0;
  const single = {}; // tokens from sessions that touched one project only
  let git = true;
  for (const p of PROJECTS) {
    const dir = path.join(workspace, p.path);
    const days = [];
    for (let d = p.to; d <= p.from; d++) {
      const weekend = [0, 6].includes(new Date(midnight - d * DAY).getDay());
      if (rand() < p.busy * (weekend ? 0.3 : 1)) days.push(d);
    }
    if (!days.length) days.push(p.to);

    // Files: the named ones carry the latest working days, the rest become dated log entries.
    write(path.join(dir, 'README.md'), `# ${p.name}\n\n${p.summary}\n\n${p.statusLine}\n`, moment(days[0], 17));
    p.files.forEach((name, i) => write(path.join(dir, name), `${p.name}: ${name}\n`, moment(days[Math.min(i, days.length - 1)], 11 + (i % 6))));
    for (const d of days.slice(p.files.length, p.files.length + 30)) {
      const date = new Date(moment(d, 15)).toISOString().slice(0, 10);
      write(path.join(dir, 'log', `${date}.md`), `# ${date}\n\nNotes from the day's work on ${p.name}.\n`, moment(d, 15));
    }

    // One Claude session per working day. Claude Code logs a reply once per content
    // block, each line repeating the reply's token count, so every reply is two lines here.
    for (const d of days) {
      const roll = rand();
      const other = PROJECTS[between(0, PROJECTS.length - 1)];
      const mixed = roll < 0.08 && other !== p; // run from the workspace root, touching two projects
      const loose = roll > 0.97; // run from the root and touching no project folder
      const cwd = mixed || loose ? workspace : dir;
      const start = moment(d, between(9, 16), between(0, 59));
      const lines = [JSON.stringify({ type: 'user', timestamp: new Date(start).toISOString(), cwd, message: { role: 'user', content: 'Carry on from the notes.' } })];
      let tokens = 0;
      const replies = between(3, 12);
      for (let i = 0; i < replies; i++) {
        const used = between(2, 45) * 200;
        const about = mixed && i % 2 ? other : p;
        const file = path.join(workspace, about.path, i % 3 ? about.files[i % about.files.length] : 'README.md');
        const reply = {
          type: 'assistant', timestamp: new Date(Math.min(now - 30000, start + (i + 1) * 4 * 6e4)).toISOString(), cwd,
          message: { id: `msg_demo${String(++replyCount).padStart(6, '0')}`, role: 'assistant', usage: { output_tokens: used } },
        };
        const blocks = loose
          ? [{ type: 'text', text: 'Thinking it through.' }, { type: 'text', text: 'Here is the answer.' }]
          : [{ type: 'text', text: 'Reading the file first.' }, { type: 'tool_use', name: 'Read', input: { file_path: file } }];
        for (const block of blocks) lines.push(JSON.stringify({ ...reply, message: { ...reply.message, content: [block] } }));
        tokens += used;
      }
      write(path.join(logs, p.id, `session-${String(d).padStart(3, '0')}.jsonl`), `${lines.join('\n')}\n`);
      total += tokens;
      if (mixed) split++;
      else if (!loose) single[p.id] = (single[p.id] || 0) + tokens;
    }

    // A commit history for the projects that have one, dated like the work.
    if (p.git && git) {
      try {
        const run = (args, when) => execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args], {
          cwd: dir, stdio: 'ignore', env: when ? { ...PLAIN_GIT, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : PLAIN_GIT,
        });
        run(['init', '-q']);
        for (const d of days.slice(0, 20).reverse()) run(['commit', '-q', '--allow-empty', '-m', `Work on ${p.name}`], new Date(moment(d, 16)).toISOString());
      } catch { git = false; } // no git on this machine: the demo just shows no commits
    }
  }
  // A folder Docket lists but never opens.
  write(path.join(workspace, 'Private', 'keep-out.txt'), 'A stand-in for files you would not want shown. Docket never reads this folder.\n');

  const iso = (daysAgo, hour = 10) => new Date(moment(daysAgo, hour)).toISOString();
  const data = path.join(out, 'data');
  write(path.join(data, 'projects.json'), `${JSON.stringify({
    updated: iso(0).slice(0, 10), source: 'demo',
    projects: PROJECTS.map(({ from, to, busy, git: _git, files, ...p }) => ({ ...p, checked: iso(0).slice(0, 10) })),
  }, null, 2)}\n`);
  write(path.join(data, 'tasks.json'), `${JSON.stringify({
    tasks: TASKS.map(([title, projectId, owner, kind, effort, value, age, done, note, color], i) => ({
      id: `t_demo${String(i + 1).padStart(2, '0')}`, title, note: note || '', projectId, owner, kind, effort, value,
      status: done == null ? 'open' : 'done', source: color ? 'docket' : 'demo', createdAt: iso(age), updatedAt: iso(done ?? age, 14),
      ...(done == null ? {} : { doneAt: iso(done, 14) }), ...(color ? { color } : {}),
    })),
  }, null, 2)}\n`);
  write(path.join(data, 'usage.json'), `${JSON.stringify({
    snapshots: [{
      at: new Date(now - 2 * 36e5).toISOString(), plan: 'Pro', source: 'demo',
      windows: [
        { label: '5-hour limit', percentUsed: 22, resetsAt: new Date(now + 3.2 * 36e5).toISOString() },
        { label: 'Weekly · all models', percentUsed: 38, resetsAt: new Date(now + 4.2 * DAY).toISOString() },
      ],
    }],
  }, null, 2)}\n`);

  // Paths in the settings file are relative to the file itself.
  const config = path.join(out, 'config.json');
  write(config, `${JSON.stringify({
    root: 'workspace', data: 'data', claudeLogs: 'claude-logs', port: PORT,
    sealed: ['Private'], links: [{ name: 'Example link', url: 'https://example.com' }],
  }, null, 2)}\n`);
  return { out, config, port: PORT, projects: PROJECTS.length, tasks: TASKS.length, tokens: { total, single, split }, git };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const made = makeDemo(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
  console.log(`Demo workspace built in ${made.out}: ${made.projects} projects, ${made.tasks} tasks.`);
}
