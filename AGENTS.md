# AGENTS.md — orca-kiro-usage

## Project identity

Orca plugin that shows the share of monthly Kiro credits used in Orca's status bar (left side), with
a tooltip for used/total credits and the reset date.

## Stack

- TypeScript (strict, ES modules), Node 22+, Biome, Vitest, lefthook, release-please.
- No bundle and no build step: Orca loads `src/worker.ts` as written (`orca-plugin.json`, `main`).
  Orca imports resolve only `orca/*` and relative files, so keep relative imports with `.ts`.
- `types/orca-worker.d.ts` is a minimal stand-in for `orca plugin types` output.

## How it works

`src/kiro.ts` runs `kiro-cli acp --agent-engine v3`, does `initialize`, calls
`_kiro/account/getUsage` and closes the process. `src/usage.ts` parses and formats the reply.
`src/worker.ts` polls (setting `pollMinutes`) and calls `statusBar.update`.

## Commands

- `npm run lint`, `npm test`, `npm run validate` (`orca plugin validate .`).
- Conventional commits (commitlint); releases by release-please (it also bumps `orca-plugin.json`).

## Conversation language

Italian in conversation; code, comments, commits and docs in English.
