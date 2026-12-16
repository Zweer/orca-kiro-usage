import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { fetchUsage, KiroError, type Spawn } from '../src/kiro.ts';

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
    expect(usage.percent).toBe(50);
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
    const usage = await fetchUsage({ platform: 'win32', spawn: spawnFn });
    expect(usage.percent).toBe(50);
    expect(wslCalls).toEqual([
      ['wsl.exe', '-e', 'bash', '-lc', "exec 'kiro-cli' acp --agent-engine v3"],
    ]);
  });

  it('uses Windows kiro-cli when present, without starting WSL', async () => {
    const calls: string[][] = [];
    const usage = await fetchUsage({
      platform: 'win32',
      spawn: fakeAcp({ result: usageResult }, '\r\n', calls),
    });
    expect(usage.percent).toBe(50);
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
    const error = await fetchUsage({ platform: 'win32', spawn: missing }).catch((e) => e);
    expect(error.kind).toBe('missing');
    expect(error.message).toContain('on Windows or in WSL');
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
