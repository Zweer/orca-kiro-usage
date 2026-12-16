# orca-kiro-usage

Orca plugin that shows how much of your monthly [Kiro](https://kiro.dev) credits you have used,
in Orca's status bar (left side, before the agent usage meters).

- Status bar: `Kiro 45%`. It turns yellow from 75% and red from 90%.
- Tooltip: plan, credits used / total, and the date the cycle resets.
- Click the item (or run **Kiro Usage: Refresh**) to refresh now.
- States: `Kiro login` (not signed in, run `kiro-cli login`), `Kiro n/a` (kiro-cli not found),
  `Kiro ?` (could not read usage; the tooltip says why).

## How it works

Every 15 minutes (setting, 5-120) the worker starts `kiro-cli acp --agent-engine v3`, does the ACP
`initialize` handshake, calls `_kiro/account/getUsage`, and closes the process. It reuses your
`kiro-cli` login (IAM Identity Center or Builder ID); nothing is stored and no token is read.

## Install

Orca > Settings > Plugins, add this repository, and approve the access it asks for: a Node
worker on your machine (to run `kiro-cli`) and its own settings.

## Development

```sh
npm ci
npm run check      # biome, tsc, vitest
orca plugin validate .
```

`types/orca-worker.d.ts` is a minimal stand-in for the typings `orca plugin types` generates.
