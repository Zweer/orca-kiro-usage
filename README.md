# orca-kiro-usage

Orca plugin that shows how much of your monthly [Kiro](https://kiro.dev) credits you have used,
in Orca's status bar (left side, before the agent usage meters).

- Status bar: `👻 45%`. It turns yellow from 75% and red from 90%.
- Tooltip: plan, credits used / total, and the date the cycle resets.
- Click the item (or run **Kiro Usage: Refresh**) to refresh now.
- States: `👻 login` (not signed in, run `kiro-cli login`), `👻 n/a` (kiro-cli not found),
  `👻 …` (could not read usage; the tooltip says why).

## How it works

Every 15 minutes (setting, 5-120) the worker starts `kiro-cli acp --agent-engine v3`, does the ACP
`initialize` handshake, calls `_kiro/account/getUsage`, and closes the process. It reuses your
`kiro-cli` login (IAM Identity Center or Builder ID); nothing is stored and no token is read.

## Windows and WSL

Plugin workers run on the desktop machine, and their PATH can differ from your shell's. On Windows,
with the settings empty, the plugin tries in order:

1. `kiro-cli` on the worker's PATH;
2. `%LOCALAPPDATA%\Kiro-Cli\kiro-cli.exe` (the default install location), if the file exists;
3. WSL: `wsl.exe -e bash -lc 'exec kiro-cli acp --agent-engine v3'` (a login shell, so WSL's PATH
   applies).

Settings:

- **kiro-cli command**: a full path or command. On Windows it runs only that command, with no WSL
  fallback. Surrounding quotes are ignored, so pasting `"C:\...\kiro-cli.exe"` works.
- **WSL distro**: always use WSL and that distro (e.g. `Ubuntu`). The kiro-cli command, if set, is
  then a path inside WSL.

The tooltip ends with a `via ...` line saying which launcher answered (for example
`via Windows: C:\Users\you\AppData\Local\Kiro-Cli\kiro-cli.exe` or `via WSL (default distro)`).
Errors show the real error text, including the last lines of kiro-cli's stderr, and each refresh
writes one line to the plugin log.

### Troubleshooting

`👻 login` with `via WSL ...` means kiro-cli in WSL is not signed in, usually because the Windows
install was not found. Set **kiro-cli command** to the full path of `kiro-cli.exe`.

## Install

Orca > Settings > Plugins, add this repository, and approve the access it asks for: a Node
worker on your machine (to run `kiro-cli`) and its own settings.
It installs as `zweer.kiro-usage`.

## Development

```sh
npm ci
npm run lint
npm test
orca plugin validate .
```

`types/orca-worker.d.ts` is a minimal stand-in for the typings `orca plugin types` generates.
