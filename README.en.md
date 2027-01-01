# Consolas de Claude

[Español](README.md)

Organize your [Claude Code](https://code.claude.com/docs) sessions by **group** (company or project) and **console**, in one window. Each console keeps its context in a `.md` file that Claude maintains, so a fresh session can pick up where the last one stopped.

![Consolas de Claude with sample data](docs/screenshot-en.png)

> Independent community project. Not affiliated with or endorsed by Anthropic. The name is Spanish for “Claude consoles”.

## Features

- Real `claude` terminals that keep running when you close the window.
- A context file per console; a hook asks Claude to update it at the end of each turn (optional).
- **Renew**: Claude writes a handoff to the file, then a clean session resumes from it. Can be automatic.
- Context usage, current model, and alerts when a console finishes, needs permission or asks a question.
- Before Claude Code compacts a conversation, it is asked to keep whatever is missing from the context file, and to write it there right after.
- English and Spanish interface. It follows your browser and can be changed in Settings.

## Requirements

- macOS. Linux should work in the browser but is untested. Windows is not supported.
- Node.js 20+ and Claude Code, installed and signed in.
- On macOS, Apple's command line tools: `xcode-select --install`.

## Install

```bash
git clone https://github.com/Molchu/consolas-de-claude.git
cd consolas-de-claude
npm install
npm start
```

Open http://127.0.0.1:4600, create a group and a console, and press **Start**. The first time in each folder, Claude asks whether you trust it: press the down arrow to choose **Yes, I trust this folder**, then Enter.

For the optional native Mac app, run `npm run app`.

## Permissions and security

- Claude asks for permission by default. The **Work without asking for permission** setting turns on `--dangerously-skip-permissions`; enable it only for folders you trust.
- One exception: Claude can read and update each console's own context file without asking.
- The server listens on `127.0.0.1` only. Do not expose it: anyone who reaches it can run commands on your machine.
- No telemetry. Your data stays in `data/` and in your group folders.

Report security issues privately from the repository's **Security** tab.

## License

[MIT](LICENSE)
