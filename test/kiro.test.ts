import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import {
  cleanPath,
  clip,
  envWithApiKey,
  fetchUsage,
  KiroError,
  LOGIN_HINT,
  REDACTED,
  redact,
  type Spawn,
} from '../src/kiro.ts';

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

const KEY = 'ksk_secret_0123456789';

/** Records the env each spawn received, then answers like fakeAcp. */
function recordEnv(inner: Spawn, envs: (NodeJS.ProcessEnv | undefined)[]): Spawn {
  return (command, args, env) => {
    envs.push(env);
    return inner(command, args, env);
  };
}

/** A kiro-cli that prints `text` on stderr and exits, like a failed login. */
function failing(text: string): Spawn {
  return () => {
    const child = new EventEmitter() as ChildProcess;
    child.stderr = new PassThrough();
    child.stdout = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => true;
    setImmediate(() => {
      (child.stderr as PassThrough).write(text);
      child.emit('exit', 1);
    });
    return child;
  };
}

describe('saved API key', () => {
  it('spawns with the base env plus the key', async () => {
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      apiKey: KEY,
      env: { PATH: '/bin' },
      spawn: recordEnv(fakeAcp({ result: usageResult }), envs),
    });
    expect(envs).toHaveLength(1);
    expect(envs[0]).toMatchObject({ PATH: '/bin', KIRO_API_KEY: KEY });
  });

  it('leaves the environment alone without a key', async () => {
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      spawn: recordEnv(fakeAcp({ result: usageResult }), envs),
    });
    expect(envs).toEqual([undefined]);
  });

  it('treats a blank key as no key', async () => {
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      apiKey: '   ',
      spawn: recordEnv(fakeAcp({ result: usageResult }), envs),
    });
    expect(envs).toEqual([undefined]);
  });

  it('passes the key to the WSL launcher through the env, not the command line', async () => {
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    const calls: string[][] = [];
    await fetchUsage({
      platform: 'win32',
      wslDistro: 'Ubuntu',
      apiKey: KEY,
      env: {},
      spawn: recordEnv(fakeAcp({ result: usageResult }, '\n', calls), envs),
    });
    expect(calls[0][0]).toBe('wsl.exe');
    expect(calls[0].join(' ')).not.toContain(KEY);
    expect(envs[0]?.KIRO_API_KEY).toBe(KEY);
    expect(envs[0]?.WSLENV).toBe('KIRO_API_KEY/u');
  });

  it('redacts the key from kiro-cli stderr in errors', async () => {
    const error = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      apiKey: KEY,
      spawn: failing(`Authentication required. Bad key ${KEY} (KIRO_API_KEY=${KEY})`),
    }).catch((e) => e);
    expect(error.kind).toBe('login');
    expect(error.message).not.toContain(KEY);
    expect(error.message).toContain(REDACTED);
  });

  it('redacts the key from an ACP error reply', async () => {
    const error = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      apiKey: KEY,
      spawn: fakeAcp({ error: { message: `rejected ${KEY}` } }),
    }).catch((e) => e);
    expect(error.message).not.toContain(KEY);
  });

  it('redacts a key that only came from the worker environment', async () => {
    const error = await fetchUsage({
      platform: 'linux',
      kiroPath: 'kiro',
      env: { KIRO_API_KEY: 'env_key_value_1' },
      spawn: fakeAcp({ error: { message: 'bad env_key_value_1' } }),
    }).catch((e) => e);
    expect(error.message).not.toContain('env_key_value_1');
  });
});

describe('envWithApiKey', () => {
  it('does not change the base env', () => {
    const base = { PATH: '/bin' };
    envWithApiKey(base, KEY);
    expect(base).toEqual({ PATH: '/bin' });
  });

  it('appends to an existing WSLENV', () => {
    expect(envWithApiKey({ WSLENV: 'PATH/l:FOO' }, KEY).WSLENV).toBe('PATH/l:FOO:KIRO_API_KEY/u');
  });

  it('does not list the key twice, whatever the case or flags', () => {
    const env = envWithApiKey({ wslenv: 'kiro_api_key/p:FOO', Kiro_Api_Key: 'old' }, KEY);
    expect(env.WSLENV).toBe('FOO:KIRO_API_KEY/u');
    expect(Object.keys(env).filter((name) => /^wslenv$/i.test(name))).toEqual(['WSLENV']);
    expect(Object.keys(env).filter((name) => /^kiro_api_key$/i.test(name))).toEqual([
      'KIRO_API_KEY',
    ]);
    expect(env.KIRO_API_KEY).toBe(KEY);
  });

  it('ignores an empty WSLENV', () => {
    expect(envWithApiKey({ WSLENV: '' }, KEY).WSLENV).toBe('KIRO_API_KEY/u');
  });
});

describe('redact', () => {
  it('replaces every occurrence and skips empty secrets', () => {
    expect(redact(`a ${KEY} b ${KEY}`, [KEY, undefined, ''])).toBe(`a ${REDACTED} b ${REDACTED}`);
  });
});
