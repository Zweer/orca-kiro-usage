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

const ACP_ARGS = ['acp', '--agent-engine', 'v3'];
const LOGIN_HINT =
  /log(ged)?[ -]?in|sign(ed)?[ -]?in|auth|token|credential|unauthori[sz]ed|expired/i;

export function candidates(kiroPath: string): string[] {
  if (kiroPath.trim()) return [kiroPath.trim()];
  return ['kiro-cli', join(homedir(), '.local', 'bin', 'kiro-cli')];
}

/** Runs one ACP exchange with `command`: initialize, getUsage, then the process is closed. */
function query(command: string, spawnFn: Spawn, timeoutMs: number): Promise<Usage> {
  return new Promise<Usage>((resolve, reject) => {
    const child = spawnFn(command, ACP_ARGS);
    let buffer = '';
    let settled = false;

    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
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
      finish(() => reject(new KiroError('error', `kiro-cli exited early (code ${code})`))),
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

export async function fetchUsage(
  kiroPath = '',
  spawnFn: Spawn = (command, args) => spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] }),
  timeoutMs = 30_000,
): Promise<Usage> {
  let lastError: KiroError = new KiroError('missing', 'kiro-cli not found');
  for (const command of candidates(kiroPath)) {
    try {
      return await query(command, spawnFn, timeoutMs);
    } catch (error) {
      if (!(error instanceof KiroError)) throw error;
      if (error.kind !== 'missing') throw error;
      lastError = error;
    }
  }
  throw lastError;
}
