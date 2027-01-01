# Consolas de Claude

[Español](README.md)

Organize your [Claude Code](https://code.claude.com/docs) sessions by **group** (company or project) and **console**, in one window. Each console keeps its context in a `.md` file that Claude maintains, so a fresh session can pick up where the last one stopped.

![Consolas de Claude with sample data](docs/captura.png)

> Independent community project. Not affiliated with or endorsed by Anthropic. **The interface is in Spanish.**

## Features

- Real `claude` terminals that keep running when you close the window.
- A context file per console; a hook asks Claude to update it at the end of each turn (optional).
- **Renovar** (renew): Claude writes a handoff to the file, then a clean session resumes from it. Can be automatic.
- Context usage, current model, and alerts when a console is waiting for you.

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

Open http://127.0.0.1:4600. For the optional native Mac app, run `npm run app`.

## Permissions and security

- Claude asks for permission by default. The **Trabajar sin pedir permisos** setting turns on `--dangerously-skip-permissions`; enable it only for folders you trust.
- The server listens on `127.0.0.1` only. Do not expose it: anyone who reaches it can run commands on your machine.
- No telemetry. Your data stays in `data/` and in your group folders.

Report security issues privately from the repository's **Security** tab.

## License

[MIT](LICENSE)
