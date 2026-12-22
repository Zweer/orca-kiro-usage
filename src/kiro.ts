import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { parseUsage, type Usage } from './usage.ts';

export type FailureKind = 'missing' | 'login' | 'error';

export class KiroError extends Error {
  readonly kind: FailureKind;
  /** Which launcher produced the error, e.g. "WSL (default distro)". */
  readonly via: string;

  constructor(kind: FailureKind, message: string, via = '') {
    super(message);
    this.kind = kind;
    this.via = via;
  }
}

export interface UsageResult {
  usage: Usage;
  /** Which launcher answered, e.g. "Windows: C:\\...\\kiro-cli.exe". */
  via: string;
}

/** `env` is only set when a saved API key must reach the process; otherwise spawn inherits. */
export type Spawn = (command: string, args: string[], env?: NodeJS.ProcessEnv) => ChildProcess;

export interface Options {
  /** Kiro CLI command or path; empty means auto-detect. */
  kiroPath?: string;
  /** WSL distro to use on Windows; empty means the default one. Setting it forces WSL. */
  wslDistro?: string;
  platform?: NodeJS.Platform;
  spawn?: Spawn;
  timeoutMs?: number;
  /** Environment used to find `%LOCALAPPDATA%` and as the base for kiro-cli's own; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Kiro API key saved in the plugin: handed to kiro-cli through its environment only. */
  apiKey?: string;
  /** File existence check, injectable for tests. */
  exists?: (path: string) => boolean;
}

interface Launcher {
  command: string;
  args: string[];
  viaWsl: boolean;
  /** Human-readable description of how kiro-cli is started. */
  label: string;
  /** When set, the launcher is skipped unless this file exists. */
  requiresFile?: string;
}

const ACP_ARGS = ['acp', '--agent-engine', 'v3'];
const STDERR_LIMIT = 4096;
export const ERROR_LIMIT = 300;

/** Only text that clearly says "not signed in"; words like "token" or "auth" alone do not count. */
export const LOGIN_HINT = new RegExp(
  [
    'not (?:currently )?(?:logged|signed)[ -]?in',
    'not authenticated',
    'unauthenticated',
    '(?:log|sign)[ -]?in (?:is )?required',
    'authentication (?:is )?required',
    'please (?:log|sign)[ -]?in',
    'run [`\'"]?kiro-cli (?:login|auth)',
    '(?:credentials?|token|session|login)s? (?:has |have |is |are )?(?:expired|invalid)',
    'expired (?:credentials?|token|session|login)',
  ].join('|'),
  'i',
);

/** Trims text to a sane length for the tooltip and the log. */
export function clip(text: string, limit = ERROR_LIMIT): string {
  const flat = text.trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/** Removes the whitespace and quotes people paste around a path, e.g. "C:\\...\\kiro-cli.exe". */
export function cleanPath(value: string | undefined): string {
  return (value ?? '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

export const API_KEY_VAR = 'KIRO_API_KEY';
export const REDACTED = '[redacted]';

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Environment for one kiro-cli process: `base` plus the saved key. `WSLENV` lists it with the
 * `/u` flag, so wsl.exe hands it to the Linux side without it ever appearing on a command line.
 */
export function envWithApiKey(base: NodeJS.ProcessEnv, apiKey: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  let wslenv = '';
  for (const [name, value] of Object.entries(base)) {
    if (sameName(name, API_KEY_VAR)) continue;
    if (sameName(name, 'WSLENV')) wslenv = value ?? '';
    else env[name] = value;
  }
  const entries = wslenv
    .split(':')
    .filter((entry) => entry && !sameName(entry.split('/')[0], API_KEY_VAR));
  env[API_KEY_VAR] = apiKey;
  env.WSLENV = [...entries, `${API_KEY_VAR}/u`].join(':');
  return env;
}

/** Replaces every occurrence of a secret in `text`. */
export function redact(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.replaceAll(secret, REDACTED);
  }
  return out;
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const native = (
  command: string,
  label = `Windows: ${command}`,
  requiresFile?: string,
): Launcher => ({
  command,
  args: ACP_ARGS,
  viaWsl: false,
  label,
  requiresFile,
});

/** `wsl.exe -e bash -lc 'exec kiro-cli acp ...'`: a login shell, so WSL's own PATH applies. */
export function wslLauncher(kiroCommand: string, distro: string): Launcher {
  const script = `exec ${shellQuote(kiroCommand)} ${ACP_ARGS.join(' ')}`;
  const target = distro.trim() ? ['-d', distro.trim()] : [];
  const label = distro.trim() ? `WSL (${distro.trim()})` : 'WSL (default distro)';
  return {
    command: 'wsl.exe',
    args: [...target, '-e', 'bash', '-lc', script],
    viaWsl: true,
    label,
  };
}

/** Where to look for kiro-cli, in order. */
export function launchers(options: Options = {}): Launcher[] {
  const platform = options.platform ?? process.platform;
  const kiroPath = cleanPath(options.kiroPath);
  const distro = options.wslDistro?.trim() ?? '';

  if (platform !== 'win32') {
    return kiroPath
      ? [native(kiroPath, kiroPath)]
      : [
          native('kiro-cli', 'kiro-cli (PATH)'),
          native(join(homedir(), '.local', 'bin', 'kiro-cli'), '~/.local/bin/kiro-cli'),
        ];
  }
  // A distro setting means the person wants WSL (kiroPath, if any, is a path inside WSL).
  if (distro) return [wslLauncher(kiroPath || 'kiro-cli', distro)];
  // An explicit command means Windows only: no silent fallback to another install.
  if (kiroPath) return [native(kiroPath)];

  const localAppData =
    (options.env ?? process.env).LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const installed = join(localAppData, 'Kiro-Cli', 'kiro-cli.exe');
  return [
    native('kiro-cli', 'Windows: kiro-cli (PATH)'),
    native(installed, `Windows: ${installed}`, installed),
    wslLauncher('kiro-cli', ''),
  ];
}

/** Runs one ACP exchange with `command`: initialize, getUsage, then the process is closed. */
function query(
  launcher: Launcher,
  spawnFn: Spawn,
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<UsageResult> {
  return new Promise<UsageResult>((resolve, reject) => {
    const child = spawnFn(launcher.command, launcher.args, env);
    const via = launcher.label;
    let buffer = '';
    let stderr = '';
    let settled = false;

    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Closing stdin lets kiro-cli (and, through wsl.exe, the Linux side) exit by itself.
      child.stdin?.end();
      child.kill();
      action();
    };
    const send = (id: number, method: string, params: object): void => {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    };

    const timer = setTimeout(
      () =>
        finish(() =>
          reject(new KiroError('error', withStderr('kiro-cli did not answer in time'), via)),
        ),
      timeoutMs,
    );

    const withStderr = (text: string): string => {
      const tail = stderr.trim();
      return tail ? `${text}\nstderr: ${tail}` : text;
    };
    const failure = (reason: unknown): KiroError => {
      const error = fail(reason, via);
      return error.kind === 'login'
        ? error
        : new KiroError(error.kind, withStderr(error.message), via);
    };

    const handle = (message: Record<string, unknown>): void => {
      if (message.id !== 1 && message.id !== 2) return;
      if (message.error) {
        finish(() => reject(failure(message.error)));
      } else if (message.id === 1) {
        send(2, '_kiro/account/getUsage', {});
      } else {
        const result = message.result as { success?: boolean; message?: string } | undefined;
        const usage = result?.success === false ? null : parseUsage(result);
        if (usage) finish(() => resolve({ usage, via }));
        else finish(() => reject(failure(result?.message ?? 'no usage data in the reply')));
      }
    };

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_LIMIT);
    });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        try {
          handle(JSON.parse(line));
        } catch {
          // Not JSON: ignore the line.
        }
      }
    });
    child.on('error', (error: NodeJS.ErrnoException) =>
      finish(() =>
        reject(
          error.code === 'ENOENT'
            ? new KiroError('missing', `${via}: kiro-cli not found`, via)
            : new KiroError('error', withStderr(error.message), via),
        ),
      ),
    );
    child.on('exit', (code) =>
      finish(() => {
        const text = launcher.viaWsl
          ? `kiro-cli did not start in WSL (wsl.exe exit code ${code})`
          : `kiro-cli exited early (code ${code})`;
        if (LOGIN_HINT.test(stderr)) reject(new KiroError('login', withStderr(text), via));
        else reject(new KiroError(launcher.viaWsl ? 'missing' : 'error', withStderr(text), via));
      }),
    );

    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  });
}

function fail(reason: unknown, via: string): KiroError {
  const text =
    typeof reason === 'string'
      ? reason
      : String((reason as { message?: unknown })?.message ?? JSON.stringify(reason));
  return new KiroError(LOGIN_HINT.test(text) ? 'login' : 'error', text, via);
}

export const NOT_FOUND =
  'kiro-cli not found. Install it, or set its full path (and the WSL distro on Windows) in the plugin settings.';

export async function fetchUsage(options: Options = {}): Promise<UsageResult> {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const spawnFn: Spawn =
    options.spawn ??
    ((command, args, env) =>
      spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env }));
  const apiKey = options.apiKey?.trim() || undefined;
  const env = apiKey ? envWithApiKey(options.env ?? process.env, apiKey) : undefined;
  // Also hide a key that came from the worker's own environment, in case kiro-cli echoes it.
  const secrets = [apiKey, (options.env ?? process.env)[API_KEY_VAR]];

  try {
    return await search(options, platform, exists, spawnFn, env);
  } catch (error) {
    if (!(error instanceof KiroError)) throw error;
    // Errors carry kiro-cli's own words (stderr, replies): keep the key out of them.
    throw new KiroError(error.kind, redact(error.message, secrets), redact(error.via, secrets));
  }
}

async function search(
  options: Options,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
  spawnFn: Spawn,
  env: NodeJS.ProcessEnv | undefined,
): Promise<UsageResult> {
  const tried: string[] = [];
  let lastError: KiroError | undefined;
  for (const launcher of launchers({ ...options, platform })) {
    if (launcher.requiresFile && !exists(launcher.requiresFile)) {
      tried.push(`${launcher.label} (not there)`);
      continue;
    }
    try {
      return await query(launcher, spawnFn, options.timeoutMs ?? 30_000, env);
    } catch (error) {
      if (!(error instanceof KiroError) || error.kind !== 'missing') throw error;
      tried.push(launcher.label);
      lastError = error;
    }
  }
  const where = platform === 'win32' ? 'on Windows or in WSL' : 'on this machine';
  throw new KiroError(
    'missing',
    `${NOT_FOUND}\nLooked ${where}. Tried: ${tried.join(', ')}.${lastError ? ` Last error: ${lastError.message}` : ''}`,
    tried.join(', '),
  );
}
