# Docket

A project desk that runs on your own computer. It shows every project under one folder, whose move each task is, the ideas you haven't acted on yet, what moved each month, and where your Claude Code work went.

![Docket's Today view on the demo workspace](docs/today.png)

Docket is one Node file and a plain HTML page. It has no dependencies, no build step, no account and no database: your projects and tasks sit in three JSON files next to the code. Nothing is sent anywhere.

## Try it

You need Node 18 or newer. Clone the repository, then:

```bash
npm run demo
```

Open http://localhost:4891. The demo builds a made-up workspace (16 projects, a few months of invented activity) in `example/.demo/` and serves it, so you can click through everything without pointing Docket at your own files. It is rebuilt from scratch each time you start it.

## What's in it

- **Today:** the tasks you wrote for yourself, what else waits on you, what Claude can run on its own, and which projects moved this month. A bar shows how much of this week's Claude plan is left, split by area.
- **Projects:** each project as a card with its status and its last 12 months of activity. Open one for its status line, open tasks, ideas, recent work and recently changed files.
- **Tasks:** a board with four columns: your move, Claude can run, together, waiting on others. Every task carries an effort (S, M, L, XL) and a value (high, medium, low), and the board sorts by them.
- **Ideas:** catch an idea in one line. Make it a task when it's ready, or drop it.
- **Activity:** month by month, what moved: Claude sessions, commits and changed files per project, on a calendar.
- **Usage:** where Claude's output went this week, this month or over the last 30 days, and your plan limits when a Claude session has posted them.
- **Folders:** browse the folder Docket watches. Text files open in a preview.

Search at the top finds projects, tasks, ideas and file names (⌘K or `/`). Below 860 px wide the side rail becomes a bottom bar, so it works on a phone.

Docket comes in light and dark. It follows your system until you pick one, with the button at the foot of the side rail (on a phone, under More).

![The Today view in dark](docs/today-dark.png)

| Tasks, by whose move it is | Projects, grouped into areas |
|---|---|
| ![The task board](docs/tasks.png) | ![Projects grouped into areas](docs/projects.png) |
| **One project** | **Activity, month by month** |
| ![A project page](docs/project.png) | ![The activity calendar](docs/activity.png) |

<img src="docs/phone.png" width="260" alt="Docket at phone width">

### Tasks of your own

Tasks come from two places: Claude adds them as it works, and you add them with the + button. To tell the two apart, a task you add gets a color: yellow, pink, blue, green or lavender. It shows as a filled card with its whole note open, under "Yours" on Today and in its column on the board, and tabs let you look at one color at a time. Tasks without a color stay plain. Pick None in the form when you want one of your own plain too.

A note is plain text. Two kinds of lines get special treatment:

```
Before:
- Book the photographer
- Order the window lettering
On the day:
- Post the new logo
```

A line that starts with `- ` is a step. Click it to cross it off (the line becomes `- [x] Book the photographer`), and the task shows how many are done, like 1/4. A short line that ends in `:`, or a line that starts with `#`, is a section heading.

## Use it on your own folders

```bash
npm start
```

Open http://localhost:4890. With no settings, Docket watches `~/Documents` and starts empty. To change what it watches, copy `example/config.json` to `local/config.json` and edit it. The `local/` and `data/` folders are ignored by git, so your settings, projects and tasks never end up in a commit.

| Setting | What it does | Default |
|---|---|---|
| `root` | The folder Docket watches. Project paths are relative to it. | `~/Documents` |
| `data` | Where `projects.json`, `tasks.json` and `usage.json` live. | `data/` in this folder |
| `claudeLogs` | Claude Code's session logs. | `~/.claude/projects` |
| `port` | The port to serve on. | `4890` |
| `sealed` | Folders under the root that Docket lists but never opens, previews or searches. | none |
| `links` | Extra links at the foot of the side rail: `{ "name", "url" }` with a web address (`http://` or `https://`), or `{ "name", "port" }` for another app on the same machine. | none |
| `areas` | The groups your projects fall into. Each has an `id`, a `name`, the `lanes` it collects, and optionally a `color` (pink, blue, green, yellow, lavender). | five areas, see `example/config.json` |

Paths starting with `~/` are under your home folder. Any other path is relative to the settings file. The environment variables `DOCKET_CONFIG` (another settings file), `DOCKET_DATA`, `PORT` and `HOST` win over the file.

### Adding projects

A project is a name, a folder under the root, a lane and a status. There are two ways to add them:

- **Ask Claude.** With the `/docket` command installed (next section), run `/docket setup` in a Claude Code session. It reads your folders, proposes a project list, and adds it once you agree.
- **Write the file.** Put them in `data/projects.json`:

```json
{
  "projects": [
    {
      "id": "trail-notes",
      "name": "Trail Notes",
      "path": "Projects/Trail Notes",
      "lane": "apps",
      "status": "building",
      "summary": "A phone app for logging hikes offline.",
      "statusLine": "The map view works. Sync is the next piece."
    }
  ]
}
```

`status` is one of live, shipped, active, building, waiting, paused, parked, idea, dormant, done. A `lane` that no area lists lands in the last area. Tasks and ideas are added in the page itself, with the + button.

## Working with Claude Code

```bash
node scripts/install-command.mjs
```

This installs a `/docket` command for every Claude Code session (`~/.claude/commands/docket.md`). In any session:

- `/docket` reports what needs you, what Claude can run, and what waits on others.
- You rarely have to type the command. "Save this idea" or "add a task for that" is normally enough for a session to reach for it.
- `/docket add "send the invoice" for the bike shop` adds a task. Any plain request works: add, finish, drop, update a project's status.
- At the end of a work session, `/docket` closes the tasks that session finished and adds the follow-ups.

On a task Claude can run, **Copy brief** in the page copies a ready prompt for a new session: the task, the project folder, your note, and a reminder to mark it done.

### One line that tells a chat what it's working on

When several chats run at once, each on a different project, **Copy for Claude** keeps them apart. It copies one line:

```
docket:trail-notes — "Trail Notes" (Docket project)
```

Paste it into any Claude Code chat on this machine. The chat looks the project up in Docket, reads where it stands and what is open, works in its folder, and files the tasks and ideas that come up under that project. The button is on every project's page, and in the mini window next to each project that moved today. A task has one too (open the task): its line hands that one task, with your note and its steps, to a chat.

If you have rules of your own (how to title tasks, what must stay out of notes, who "someone else" usually is), write them in `local/rules.md`. The command reads that file first.

## Keeping it running on a Mac

```bash
scripts/install-mac.sh
```

This starts Docket now and at every login (a LaunchAgent named `local.docket`), and installs the `/docket` command. If the folder you watch is in Documents, Desktop or Downloads, macOS may ask once whether `node` may read it. `scripts/install-mac.sh --uninstall` takes it out again and leaves your data alone.

Docket checks itself once a minute. If its file reads stop answering, which has happened now and then on one Mac for a reason not found yet, it ends and the LaunchAgent starts it again. Started by hand with `npm start`, it stops with a line that says so: start it again.

For a window of its own instead of a browser tab, `mac/build.sh` builds a small Docket.app and puts it in Applications. It needs only the Xcode Command Line Tools.

Docket.app also has a mini window: a small panel that floats above your other apps with what is left of your plan, the projects that moved today (each with its Copy for Claude button), your own tasks with their next steps, and what else waits on you. Show or hide it with the button beside the + at the top, or with Window → Mini Window (⇧⌘M). Drag it by its top edge. It remembers where you left it, and comes back at the next launch if it was open. A click in it never takes the keyboard away from the app you're typing in, and a click on a project or a task title brings up the main window on that page. You can close the main window and keep only the mini one.

<img src="docs/mini.png" width="300" alt="The mini window">

Without the app, `http://localhost:4890/#/mini` shows the same view as a page, for a small browser window.

## How the numbers are made

- **Tokens** are what Claude wrote (output, thinking included), read from Claude Code's session logs and counted once per reply. Each day's tokens are split across projects by the paths under your root that Claude's own tool calls mention. A session that mentions none goes to the project it was started in, and failing that to "Unsorted".
- **Activity** also counts files changed per day (by modified date) and git commits per day in each project folder. Dependency and build folders are skipped.
- **Plan limits** can only be read by Claude itself, and only in the Claude desktop app. `/docket` reads them there and posts them to Docket. Once a reading exists, "this week" follows your plan's weekly reset.

Docket rescans every 20 minutes. It reads your folders and logs and never writes to them.

## Privacy and safety

- It listens on `127.0.0.1` only, and answers only requests addressed to localhost. Another page open in your browser can't read your files or add tasks through it, whether it belongs to a website or to another app running on your machine. It also refuses any connection that does not come from this computer, so setting `HOST` to listen wider does not open it to your network.
- Only the root folder is reachable. Folders you list under `sealed` show up by name and stay closed: never opened, previewed, searched, counted or scanned, also when reached through a link or under another letter case of the name. Other links inside the root are followed, so a link to a folder elsewhere makes that folder reachable. A hard link is a second name for the same file, and Docket can't tell the two apart: one that sits outside a sealed folder and names a file inside it opens like any other file.
- "Open" hands documents and media to their own app and reveals everything else in Finder. It never runs a file, and a shortcut (symlink) is judged by the file it leads to.
- To count commits, Docket runs `git log` in a project folder that is a git repository, and in the folders directly inside it that are. It tells git to start no other program and to fetch nothing, whatever that folder's own git settings say.
- Nothing is deleted. A dropped task stays in the file, marked as dropped.
- There is no login. Docket also accepts requests addressed to a `*.ts.net` name, so you can reach it from your phone over your own Tailscale network. Everyone on that network can then read and change it, so never put it on the public internet.

## Limits

- Token tracking reads Claude Code's logs. Work done in other tools isn't counted.
- Your plan limits show only once a session in the Claude desktop app has run `/docket`. Until then, Docket shows the tokens Claude wrote in the last seven days.
- File-name search (Spotlight), "Open" and "Show in Finder" work on macOS only. The rest is plain Node. It was written and tested on macOS with Node 24.
- Projects are added through Claude or by editing the file. The page has no form for it yet.
- One person, one machine. There are no accounts and no sync.

## Where things live

```
app/server.mjs        the server and the scans
app/public/           the page: index.html, app.css, app.js, note.js, md.js
claude/docket.md      the /docket command, before your address is filled in
example/              sample settings and the demo builder
scripts/              the installers
mac/                  the optional Mac app
test/                 npm test
data/                 your projects, tasks and plan readings (not in git)
local/                your settings and rules (not in git)
```

`npm test` boots Docket on a made-up workspace in a temp folder and checks the token counting, the sealed folders, the local-only guard, the way git is run and how notes and file previews are read.

## License

MIT, see `LICENSE`. The typeface is [Sora](https://github.com/sora-xor/sora-font), under the SIL Open Font License (`app/public/fonts/sora-LICENSE.txt`).
