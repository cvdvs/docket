#!/usr/bin/env node
// Puts the /docket command where Claude Code looks for it (~/.claude/commands/docket.md),
// filled in with this copy's address and folder.
//
//   node scripts/install-command.mjs                 install or update
//   node scripts/install-command.mjs --remove        take it out again
//   --port 4890          the port Docket runs on (default: the config file's, else 4890)
//   --restart "<text>"   what a Claude session should do when Docket doesn't answer
//   --to <file>          write somewhere else
//   --force              replace a docket.md this script didn't write

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARK = '<!-- docket-command:';
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);

const target = path.resolve(value('to') || path.join(os.homedir(), '.claude', 'commands', 'docket.md'));
const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
const ours = existing === null || existing.includes(MARK);

if (flag('remove')) {
  if (existing === null) console.log(`Nothing to remove at ${target}`);
  else if (!ours && !flag('force')) { console.error(`${target} wasn't written by this script, so it stays. Use --force to remove it anyway.`); process.exit(1); }
  else { fs.rmSync(target); console.log(`Removed ${target}`); }
  process.exit(0);
}
if (!ours && !flag('force')) {
  console.error(`${target} already exists and wasn't written by this script.\nMove it aside, or run again with --force to replace it.`);
  process.exit(1);
}

function configPort() {
  const file = process.env.DOCKET_CONFIG ? path.resolve(process.env.DOCKET_CONFIG) : path.join(ROOT, 'local', 'config.json');
  try { return Number(JSON.parse(fs.readFileSync(file, 'utf8')).port) || 0; } catch { return 0; }
}
const port = Number(value('port')) || Number(process.env.PORT) || configPort() || 4890;
const restart = value('restart') || `start it from \`${ROOT}\` with \`npm start\` in the background, or ask the user to.`;
const text = fs.readFileSync(path.join(ROOT, 'claude', 'docket.md'), 'utf8')
  .replaceAll('{{URL}}', `http://127.0.0.1:${port}`)
  .replaceAll('{{DIR}}', ROOT)
  .replaceAll('{{RESTART}}', restart);
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, text);
console.log(`Installed /docket at ${target} (Docket at http://127.0.0.1:${port})`);
