import { type ChildProcess, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { parseUsage, type Usage } from './usage.ts';

export type FailureKind = 'missing' | 'login' | 'error';

export class KiroError extends Error {
  readonly kind: FailureKind;

  constructor(kind: FailureKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export type Spawn = (command: string, args: string[]) => ChildProcess;

export interface Options {
  /** Kiro CLI command or path; empty means auto-detect. */
  kiroPath?: string;
  /** WSL distro to use on Windows; empty means the default one. Setting it forces WSL. */
  wslDistro?: string;
  platform?: NodeJS.Platform;
  spawn?: Spawn;
  timeoutMs?: number;
}

interface Launcher {
  command: string;
  args: string[];
  viaWsl: boolean;
}

const ACP_ARGS = ['acp', '--agent-engine', 'v3'];
const LOGIN_HINT =
  /log(ged)?[ -]?in|sign(ed)?[ -]?in|auth|token|credential|unauthori[sz]ed|expired/i;

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const native = (command: string): Launcher => ({ command, args: ACP_ARGS, viaWsl: false });

/** `wsl.exe -e bash -lc 'exec kiro-cli acp ...'`: a login shell, so WSL's own PATH applies. */
export function wslLauncher(kiroCommand: string, distro: string): Launcher {
  const script = `exec ${shellQuote(kiroCommand)} ${ACP_ARGS.join(' ')}`;
  const target = distro.trim() ? ['-d', distro.trim()] : [];
  return { command: 'wsl.exe', args: [...target, '-e', 'bash', '-lc', script], viaWsl: true };
}

/** Where to look for kiro-cli, in order. */
export function launchers(options: Options = {}): Launcher[] {
  const platform = options.platform ?? process.platform;
  const kiroPath = options.kiroPath?.trim() ?? '';
  const distro = options.wslDistro?.trim() ?? '';

  if (platform !== 'win32') {
    return kiroPath
      ? [native(kiroPath)]
      : [native('kiro-cli'), native(join(homedir(), '.local', 'bin', 'kiro-cli'))];
  }
  // A distro setting means the person wants WSL. Otherwise try Windows first, then WSL.
  if (distro) return [wslLauncher(kiroPath || 'kiro-cli', distro)];
  return [native(kiroPath || 'kiro-cli'), wslLauncher(kiroPath || 'kiro-cli', '')];
}

/** Runs one ACP exchange with `command`: initialize, getUsage, then the process is closed. */
function query(launcher: Launcher, spawnFn: Spawn, timeoutMs: number): Promise<Usage> {
  return new Promise<Usage>((resolve, reject) => {
    const child = spawnFn(launcher.command, launcher.args);
    let buffer = '';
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
      () => finish(() => reject(new KiroError('error', 'kiro-cli did not answer in time'))),
      timeoutMs,
    );

    const handle = (message: Record<string, unknown>): void => {
      if (message.id !== 1 && message.id !== 2) return;
      if (message.error) {
        finish(() => reject(fail(message.error)));
      } else if (message.id === 1) {
        send(2, '_kiro/account/getUsage', {});
      } else {
        const result = message.result as { success?: boolean; message?: string } | undefined;
        const usage = result?.success === false ? null : parseUsage(result);
        if (usage) finish(() => resolve(usage));
        else finish(() => reject(fail(result?.message ?? 'no usage data in the reply')));
      }
    };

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
            ? new KiroError('missing', 'kiro-cli not found')
            : new KiroError('error', error.message),
        ),
      ),
    );
    child.on('exit', (code) =>
      finish(() =>
        reject(
          launcher.viaWsl
            ? new KiroError('missing', `kiro-cli did not start in WSL (wsl.exe exit code ${code})`)
            : new KiroError('error', `kiro-cli exited early (code ${code})`),
        ),
      ),
    );

    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  });
}

function fail(reason: unknown): KiroError {
  const text =
    typeof reason === 'string'
      ? reason
      : String((reason as { message?: unknown })?.message ?? JSON.stringify(reason));
  return new KiroError(LOGIN_HINT.test(text) ? 'login' : 'error', text);
}

export const NOT_FOUND =
  'kiro-cli not found. Install it, or set its path (and the WSL distro on Windows) in the plugin settings.';

export async function fetchUsage(options: Options = {}): Promise<Usage> {
  const platform = options.platform ?? process.platform;
  const spawnFn: Spawn =
    options.spawn ??
    ((command, args) =>
      spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));

  let lastError: KiroError | undefined;
  for (const launcher of launchers({ ...options, platform })) {
    try {
      return await query(launcher, spawnFn, options.timeoutMs ?? 30_000);
    } catch (error) {
      if (!(error instanceof KiroError) || error.kind !== 'missing') throw error;
      lastError = error;
    }
  }
  const where = platform === 'win32' ? 'on Windows or in WSL' : 'on this machine';
  throw new KiroError(
    'missing',
    `${NOT_FOUND}\nLooked ${where}. Last error: ${lastError?.message}`,
  );
}
