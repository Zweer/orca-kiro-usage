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

function fakeAcp(getUsage: object): Spawn {
  return () => {
    const child = new EventEmitter() as ChildProcess;
    const stdout = new PassThrough();
    child.stdout = stdout;
    child.stdin = new PassThrough();
    child.kill = () => true;
    (child.stdin as PassThrough).on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        const { id, method } = JSON.parse(line);
        if (method === 'initialize') stdout.write(`${JSON.stringify({ id, result: {} })}\n`);
        else stdout.write(`${JSON.stringify({ id, ...getUsage })}\n`);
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
    const usage = await fetchUsage('kiro', fakeAcp({ result: usageResult }));
    expect(usage.percent).toBe(50);
  });

  it('reports a login problem', async () => {
    const error = await fetchUsage('kiro', fakeAcp({ error: { message: 'Not logged in' } })).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(KiroError);
    expect(error.kind).toBe('login');
  });

  it('reports a generic failure', async () => {
    const error = await fetchUsage('kiro', fakeAcp({ error: { message: 'boom' } })).catch((e) => e);
    expect(error.kind).toBe('error');
  });

  it('reports a missing kiro-cli', async () => {
    const error = await fetchUsage('', missing).catch((e) => e);
    expect(error.kind).toBe('missing');
  });
});
