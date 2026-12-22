import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { cleanPath, clip, fetchUsage, KiroError, LOGIN_HINT, type Spawn } from '../src/kiro.ts';

const usageResult = {
  success: true,
  data: {
    planName: 'KIRO POWER',
    billingCycleReset: '2027-01-01',
    usageBreakdowns: [{ resourceType: 'CREDIT', used: 50, limit: 100 }],
  },
};

function fakeAcp(getUsage: object, eol = '\n', calls: string[][] = []): Spawn {
  return (command, args) => {
    calls.push([command, ...args]);
    const child = new EventEmitter() as ChildProcess;
    const stdout = new PassThrough();
    child.stdout = stdout;
    child.stdin = new PassThrough();
    child.kill = () => true;
    (child.stdin as PassThrough).on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        const { id, method } = JSON.parse(line);
        if (method === 'initialize') stdout.write(`${JSON.stringify({ id, result: {} })}${eol}`);
        else stdout.write(`${JSON.stringify({ id, ...getUsage })}${eol}`);
      }
    });
    return child;
  };
}

const missing: Spawn = () => {
  const child = new EventEmitter() as ChildProcess;
  child.kill = () => true;
  setImmediate(() => child.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' })));
  return child;
};

describe('fetchUsage', () => {
  it('reads usage over ACP', async () => {
    const usage = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      spawn: fakeAcp({ result: usageResult }),
    });
    expect(usage.usage.percent).toBe(50);
  });

  it('reports a login problem', async () => {
    const error = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      spawn: fakeAcp({ error: { message: 'Not logged in' } }),
    }).catch((e) => e);
    expect(error).toBeInstanceOf(KiroError);
    expect(error.kind).toBe('login');
  });

  it('reports a generic failure', async () => {
    const error = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      spawn: fakeAcp({ error: { message: 'boom' } }),
    }).catch((e) => e);
    expect(error.kind).toBe('error');
  });

  it('reports a missing kiro-cli', async () => {
    const error = await fetchUsage({ platform: 'linux', spawn: missing }).catch((e) => e);
    expect(error.kind).toBe('missing');
  });

  it('reports a missing kiro-cli with where it looked', async () => {
    const error = await fetchUsage({ platform: 'linux', spawn: missing }).catch((e) => e);
    expect(error.message).toContain('kiro-cli not found');
    expect(error.message).toContain('on this machine');
  });
});

const noInstall = { env: { LOCALAPPDATA: 'C:\\L' }, exists: () => false };
const withInstall = { env: { LOCALAPPDATA: 'C:\\L' }, exists: () => true };
const exe = join('C:\\L', 'Kiro-Cli', 'kiro-cli.exe');

describe('Windows', () => {
  const nativeMissing = (calls: string[][], wsl: Spawn): Spawn => {
    return (command, args) => {
      if (command === 'wsl.exe') return wsl(command, args);
      calls.push([command, ...args]);
      return missing(command, args);
    };
  };

  it('falls back to a WSL login shell when kiro-cli is not on Windows', async () => {
    const wslCalls: string[][] = [];
    const spawnFn = nativeMissing([], fakeAcp({ result: usageResult }, '\r\n', wslCalls));
    const usage = await fetchUsage({ platform: 'win32', spawn: spawnFn, ...noInstall });
    expect(usage.usage.percent).toBe(50);
    expect(wslCalls).toEqual([
      ['wsl.exe', '-e', 'bash', '-lc', "exec 'kiro-cli' acp --agent-engine v3"],
    ]);
  });

  it('uses Windows kiro-cli when present, without starting WSL', async () => {
    const calls: string[][] = [];
    const usage = await fetchUsage({
      platform: 'win32',
      ...noInstall,
      spawn: fakeAcp({ result: usageResult }, '\r\n', calls),
    });
    expect(usage.usage.percent).toBe(50);
    expect(calls).toEqual([['kiro-cli', 'acp', '--agent-engine', 'v3']]);
  });

  it('forces WSL and the distro when one is set', async () => {
    const calls: string[][] = [];
    await fetchUsage({
      platform: 'win32',
      wslDistro: 'Ubuntu',
      kiroPath: "/home/nic/.local/bin/it's",
      spawn: fakeAcp({ result: usageResult }, '\n', calls),
    });
    expect(calls).toEqual([
      [
        'wsl.exe',
        '-d',
        'Ubuntu',
        '-e',
        'bash',
        '-lc',
        "exec '/home/nic/.local/bin/it'\\''s' acp --agent-engine v3",
      ],
    ]);
  });

  it('says it looked on Windows and in WSL when neither has kiro-cli', async () => {
    const error = await fetchUsage({ platform: 'win32', spawn: missing, ...noInstall }).catch(
      (e) => e,
    );
    expect(error.kind).toBe('missing');
    expect(error.message).toContain('on Windows or in WSL');
    expect(error.message).toContain('WSL (default distro)');
  });

  it('treats wsl.exe exiting before a reply as not found', async () => {
    const exits: Spawn = (command) => {
      const child = new EventEmitter() as ChildProcess;
      child.kill = () => true;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      setImmediate(() => child.emit('exit', command === 'wsl.exe' ? 127 : 1));
      return child;
    };
    const error = await fetchUsage({ platform: 'win32', wslDistro: 'Ubuntu', spawn: exits }).catch(
      (e) => e,
    );
    expect(error.kind).toBe('missing');
    expect(error.message).toContain('exit code 127');
  });

  it('keeps a login problem inside WSL as a login problem', async () => {
    const error = await fetchUsage({
      platform: 'win32',
      wslDistro: 'Ubuntu',
      spawn: fakeAcp({ error: { message: 'Not logged in' } }),
    }).catch((e) => e);
    expect(error.kind).toBe('login');
  });
});

describe('Windows launcher order', () => {
  const byCommand = (calls: string[][], working: string[]): Spawn => {
    const ok = fakeAcp({ result: usageResult }, '\r\n', calls);
    return (command, args) =>
      working.includes(command) ? ok(command, args) : missing(command, args);
  };

  it('tries PATH, then the LOCALAPPDATA exe, then WSL', async () => {
    const calls: string[][] = [];
    const result = await fetchUsage({
      platform: 'win32',
      ...withInstall,
      spawn: byCommand(calls, ['wsl.exe']),
    });
    expect(calls.map(([command]) => command)).toEqual(['wsl.exe']);
    expect(result.via).toBe('WSL (default distro)');
  });

  it('spawns the LOCALAPPDATA exe when PATH lacks kiro-cli', async () => {
    const seen: string[] = [];
    const inner = byCommand([], [exe]);
    const result = await fetchUsage({
      platform: 'win32',
      ...withInstall,
      spawn: (command, args) => {
        seen.push(command);
        return inner(command, args);
      },
    });
    expect(seen).toEqual(['kiro-cli', exe]);
    expect(result.via).toBe(`Windows: ${exe}`);
  });

  it('does not spawn the LOCALAPPDATA exe when it does not exist', async () => {
    const seen: string[] = [];
    const inner = byCommand([], ['wsl.exe']);
    await fetchUsage({
      platform: 'win32',
      ...noInstall,
      spawn: (command, args) => {
        seen.push(command);
        return inner(command, args);
      },
    });
    expect(seen).toEqual(['kiro-cli', 'wsl.exe']);
  });

  it('falls back to AppData/Local under the home directory without LOCALAPPDATA', async () => {
    const checked: string[] = [];
    await fetchUsage({
      platform: 'win32',
      env: {},
      exists: (path) => {
        checked.push(path);
        return false;
      },
      spawn: byCommand([], ['wsl.exe']),
    });
    expect(checked[0]).toMatch(/AppData.Local.Kiro-Cli.kiro-cli\.exe$/);
  });

  it('runs only the native command when kiroPath is set: no WSL', async () => {
    const seen: string[] = [];
    const error = await fetchUsage({
      platform: 'win32',
      kiroPath: 'C:\\tools\\kiro-cli.exe',
      ...withInstall,
      spawn: (command, args) => {
        seen.push(command);
        return missing(command, args);
      },
    }).catch((e) => e);
    expect(seen).toEqual(['C:\\tools\\kiro-cli.exe']);
    expect(error.kind).toBe('missing');
    expect(error.via).toBe('Windows: C:\\tools\\kiro-cli.exe');
    expect(error.message).not.toContain('WSL (');
  });

  it('strips quotes and whitespace around kiroPath', async () => {
    const calls: string[][] = [];
    const result = await fetchUsage({
      platform: 'win32',
      kiroPath: '  "C:\\Program Files\\kiro-cli.exe" ',
      spawn: fakeAcp({ result: usageResult }, '\r\n', calls),
    });
    expect(calls[0][0]).toBe('C:\\Program Files\\kiro-cli.exe');
    expect(result.via).toBe('Windows: C:\\Program Files\\kiro-cli.exe');
    expect(cleanPath(" 'x y' ")).toBe('x y');
  });

  it('labels WSL with the distro and keeps kiroPath for inside WSL', async () => {
    const result = await fetchUsage({
      platform: 'win32',
      wslDistro: 'Ubuntu',
      kiroPath: '"/opt/kiro-cli"',
      spawn: fakeAcp({ result: usageResult }),
    });
    expect(result.via).toBe('WSL (Ubuntu)');
  });
});

describe('error detail', () => {
  const exitsWithStderr =
    (text: string, code = 1): Spawn =>
    () => {
      const child = new EventEmitter() as ChildProcess;
      child.kill = () => true;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      const stderr = new PassThrough();
      child.stderr = stderr;
      setImmediate(() => {
        stderr.write(text);
        setImmediate(() => child.emit('exit', code));
      });
      return child;
    };

  it('puts the launcher in errors', async () => {
    const error = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      spawn: fakeAcp({ error: { message: 'boom' } }),
    }).catch((e) => e);
    expect(error.via).toBe('kiro');
  });

  it('includes stderr when the process exits early', async () => {
    const error = await fetchUsage({
      platform: 'win32',
      kiroPath: 'kiro-cli',
      spawn: exitsWithStderr('panic: bad config'),
    }).catch((e) => e);
    expect(error.kind).toBe('error');
    expect(error.message).toContain('exited early (code 1)');
    expect(error.message).toContain('stderr: panic: bad config');
  });

  it('keeps only the last few KB of stderr', async () => {
    const error = await fetchUsage({
      platform: 'win32',
      kiroPath: 'kiro-cli',
      spawn: exitsWithStderr(`${'a'.repeat(10_000)}END`),
    }).catch((e) => e);
    expect(error.message.length).toBeLessThan(4_300);
    expect(error.message).toContain('END');
  });

  it('maps a not-signed-in stderr on early exit to login', async () => {
    const error = await fetchUsage({
      platform: 'win32',
      kiroPath: 'kiro-cli',
      spawn: exitsWithStderr('Error: not logged in. Run kiro-cli login'),
    }).catch((e) => e);
    expect(error.kind).toBe('login');
  });

  it('includes stderr when the reply has no usage', async () => {
    const spawnFn: Spawn = () => {
      const child = new EventEmitter() as ChildProcess;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      child.stdout = stdout;
      child.stderr = stderr;
      child.stdin = new PassThrough();
      child.kill = () => true;
      stderr.write('warn: something odd');
      (child.stdin as PassThrough).on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n').filter(Boolean)) {
          const { id } = JSON.parse(line);
          const reply = id === 1 ? { id, result: {} } : { id, result: { success: true, data: {} } };
          setTimeout(() => stdout.write(`${JSON.stringify(reply)}\n`), 5);
        }
      });
      return child;
    };
    const error = await fetchUsage({ platform: 'linux', kiroPath: 'kiro', spawn: spawnFn }).catch(
      (e) => e,
    );
    expect(error.message).toContain('no usage data');
    expect(error.message).toContain('stderr: warn: something odd');
  });

  it('clips long text', () => {
    expect(clip('x'.repeat(500)).length).toBe(301);
    expect(clip('  short ')).toBe('short');
  });
});

describe('LOGIN_HINT', () => {
  it.each([
    'Not logged in',
    'You are not signed in. Please run kiro-cli login',
    'User is not authenticated',
    'Login required',
    'Authentication required: sign in to continue',
    'Your session has expired, please log in again',
    'Credentials expired',
    'token expired',
    'Error: Unauthenticated',
  ])('matches %j', (text) => {
    expect(LOGIN_HINT.test(text)).toBe(true);
  });

  it.each([
    'failed to refresh token cache file',
    'auth plugin directory missing',
    'Invalid token count in prompt',
    'authority mismatch',
    'connection reset by peer',
    'request timeout after expiry window',
    'failed to open C:\\Users\\x\\.kiro\\logs',
  ])('does not match %j', (text) => {
    expect(LOGIN_HINT.test(text)).toBe(false);
  });
});
