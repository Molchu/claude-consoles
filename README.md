# Claude Consoles

[Español](README.es.md)

Organize your [Claude Code](https://code.claude.com/docs) sessions by **group** (company or project) and **console**, in one window. Each console keeps its context in a `.md` file that Claude maintains, so you can open a fresh session without explaining everything again.

![Claude Consoles with sample data](docs/screenshot.png)

> Independent community project. Not affiliated with or endorsed by Anthropic.

## Features

- **Real terminals:** each console is a full `claude` that keeps running when you close the window.
- **Context in a file:** Claude reads the `.md` when it starts, and a hook asks it to update the file at the end of each turn. You can turn this off per console.
- **Session renewal:** when the context fills up, Claude writes a handoff to the `.md` and a clean session picks up from there. This can be automatic.
- **Context usage and model** always visible, with warnings at 70% and 85% (adjustable).
- **Alerts** when a console finishes, needs permission or asks you a question.
- **Compaction safety:** before Claude Code compacts a conversation, it is asked to keep whatever is missing from the `.md`, and to write it there right after.
- **General rules** applied to every console.

The interface is available in English and Spanish. It follows your browser language, and you can change it in Settings.

## Requirements

- macOS. Linux should work from the browser but is untested. Windows is not supported.
- [Node.js](https://nodejs.org) 20 or later.
- [Claude Code](https://code.claude.com/docs), installed and signed in (`claude` must work in your terminal).
- On macOS, Apple's command line tools: `xcode-select --install`.

## Install

```bash
git clone https://github.com/Molchu/claude-consoles.git
cd claude-consoles
npm install
npm start
```

Open http://127.0.0.1:4600, create a group and a console, and press **Start**. The first time in each folder, Claude asks whether you trust it: press the down arrow to choose **Yes, I trust this folder**, then Enter.

### Mac app (optional)

```bash
npm run app
```

Builds **Claude Consoles** in `~/Applications` and adds a shortcut to your Desktop. It opens its own window and starts the server for you. If you move the project folder, run the command again.

Closing the window does not stop your consoles. To stop everything, go to Settings → **Shut down**.

### Update

```bash
git pull && npm install
```

Then shut down and open it again.

## Permissions and security

- **Claude asks for permission by default**, as usual. The **Work without asking for permission** setting turns on `--dangerously-skip-permissions`: Claude will run commands and edit files without asking. Use it only if you trust what is in those folders.
- One exception: Claude can read and update each console's own context file without asking.
- The server listens on `127.0.0.1` only and rejects requests from other websites. Do not expose it to the internet or your network: anyone who reaches it can run commands on your machine.
- No telemetry. Your data stays in `data/` and in your group folders.
- Do not keep passwords or keys in the context files.

Found a security issue? Report it privately from the repository's **Security** tab.

## Shortcuts

| Shortcut | Action |
|---|---|
| `⌘1` … `⌘9` | Go to console N |
| `⌘⇧]` / `⌘⇧[` | Next / previous console |
| `⌘J` | Next console waiting for you |
| `⌘K` | Search |

## Configuration

Almost everything is in Settings. These environment variables are also available:

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Server port | `4600` |
| `CLAUDE_BIN` | Path to `claude`, if it is not found automatically | detected |
| `CONSOLAS_DATA` | Data folder | `data/` |

Groups are created in `~/Documents/projects/<group>` (`~/Documents/empresas` if you start in Spanish). You can change the root folder in Settings.

## How it works

| File | Contents |
|---|---|
| `server.mjs` | HTTP and WebSocket server; opens terminals with `node-pty` |
| `hook.mjs` | Claude Code hooks; they only act on sessions opened from here |
| `public/` | Interface, with no framework or build step. Translations are in `i18n.js` |
| `mac/` | Native macOS app |

Ideas, bug reports and improvements are welcome in [Issues](https://github.com/Molchu/claude-consoles/issues). Code comments are in Spanish.

## License

[MIT](LICENSE)
