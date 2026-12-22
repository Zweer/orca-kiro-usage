# orca-kiro-usage

Orca plugin that shows how much of your monthly [Kiro](https://kiro.dev) credits you have used,
in Orca's status bar (left side, before the agent usage meters).

- Status bar: `👻 45%`. It turns yellow from 75% and red from 90%.
- Tooltip: plan, credits used / total, and the date the cycle resets.
- Click the item (or run **Kiro Usage: Refresh**) to refresh now.
- States: `👻 login` (not signed in: save an API key or run `kiro-cli login`), `👻 n/a` (kiro-cli not found),
  `👻 …` (could not read usage; the tooltip says why).

## How it works

Every 15 minutes (setting, 5-120) the worker starts `kiro-cli acp --agent-engine v3`, does the ACP
`initialize` handshake, calls `_kiro/account/getUsage`, and closes the process. It reuses your
`kiro-cli` login (IAM Identity Center or Builder ID); no token is read. Only the optional API key
below is stored.

## Kiro API key

If you sign in to kiro-cli with the `KIRO_API_KEY` environment variable, save the key in the plugin.
As observed, Orca does not pass every environment variable to plugin workers, so a variable set in
Windows can be missing for the plugin and kiro-cli answers "Authentication required. Not logged in".

1. Run **Kiro Usage: Set API key** from the command palette. It tells you to open the **Kiro API
   key** panel (the lightning icon in the right sidebar).
2. Paste the key, press **Save**. The panel says "Key saved" and the usage refreshes. The key is
   never shown again; paste a new one to replace it, or press **Remove** to delete it.

The key lives in Orca's encrypted plugin secrets (capability `secrets:own`; it needs the OS key
store). It is handed to kiro-cli as `KIRO_API_KEY` in that process's environment only. For WSL it is
also added to `WSLENV` (`KIRO_API_KEY/u`) so the Linux side sees it. It never appears on a command
line, in the log, in tooltips or in error text. Without a saved key nothing changes: kiro-cli gets
the worker's own environment.

Each refresh logs two booleans, for example
`refresh: KIRO_API_KEY in worker env: false, saved key used: true`, which tells you whether Orca
gave the worker the variable and whether the saved key was used.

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

`👻 login` with a Windows launcher, while kiro-cli works in your terminal: check the log line
`KIRO_API_KEY in worker env`. If it says `false`, save the key as described above. If a key is
saved and it still fails, the key may be wrong or expired: paste a new one.

"No secure storage" in the panel means Orca has no OS key store (for example a Linux session
without a keyring), so the key cannot be saved; run `kiro-cli login` instead.

After updating the plugin from an older version, Orca asks you to approve the new capability
(store and read secrets in the plugin's own encrypted file). Until you do, the key cannot be read
and the plugin behaves as without one.

## Install

Orca > Settings > Plugins, add this repository, and approve the access it asks for: a Node
worker on your machine (to run `kiro-cli`), its own settings and its own encrypted secrets (the API key).
It installs as `zweer.kiro-usage`.

## Development

```sh
npm ci
npm run lint
npm test
orca plugin validate .
```

`types/orca-worker.d.ts` is a minimal stand-in for the typings `orca plugin types` generates.
