import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Options } from '../src/kiro.ts';

const fetchUsage = vi.fn();
vi.mock('../src/kiro.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/kiro.ts')>()),
  fetchUsage: (options: Options) => fetchUsage(options),
}));

const { default: activate, deactivate } = await import('../src/worker.ts');
const { KiroError } = await import('../src/kiro.ts');

const KEY = 'ksk_secret_0123456789';
const usage = {
  usage: { percent: 42, used: 42, total: 100, plan: 'POWER', resetDate: null },
  via: 'x',
};

type Handler = (input?: unknown) => Promise<unknown>;

function setup(secret: string | null) {
  let stored = secret;
  const logs: string[] = [];
  const updates: { tooltip?: string; text?: string }[] = [];
  const handlers = new Map<string, Handler>();
  const orca = {
    log: (message: string) => logs.push(message),
    commands: { register: () => undefined },
    panels: { handle: (name: string, handler: Handler) => handlers.set(name, handler) },
    host: {
      call: async (
        method: string,
        params: { key?: string; value?: string; text?: string; tooltip?: string },
      ) => {
        if (method === 'settings.get') return { settings: {} };
        if (method === 'secrets.get') return { value: stored };
        if (method === 'secrets.set') stored = params.value ?? null;
        if (method === 'secrets.delete') stored = null;
        if (method === 'secrets.protection') return { status: 'os-keyring' };
        if (method === 'statusBar.update') updates.push(params);
        return { ok: true };
      },
    },
  };
  activate(orca as never);
  return { logs, updates, handlers, stored: () => stored };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

beforeEach(() => {
  fetchUsage.mockReset();
  fetchUsage.mockResolvedValue(usage);
  vi.stubEnv('KIRO_API_KEY', '');
});
afterEach(() => {
  deactivate();
  vi.unstubAllEnvs();
});

describe('worker', () => {
  it('passes the saved key to fetchUsage and logs booleans only', async () => {
    const { logs } = setup(KEY);
    await settle();
    expect(fetchUsage.mock.calls[0][0].apiKey).toBe(KEY);
    expect(logs).toContain('refresh: KIRO_API_KEY in worker env: false, saved key used: true');
    expect(logs.join('\n')).not.toContain(KEY);
  });

  it('logs when only the worker environment has the key', async () => {
    vi.stubEnv('KIRO_API_KEY', 'from-env');
    const { logs } = setup(null);
    await settle();
    expect(fetchUsage.mock.calls[0][0].apiKey).toBeUndefined();
    expect(logs).toContain('refresh: KIRO_API_KEY in worker env: true, saved key used: false');
    expect(logs.join('\n')).not.toContain('from-env');
  });

  it('suggests the API key on a login failure', async () => {
    fetchUsage.mockRejectedValue(new KiroError('login', 'Authentication required'));
    const { updates } = setup(null);
    await settle();
    const last = updates.at(-1);
    expect(last?.text).toBe('👻 login');
    expect(last?.tooltip).toContain('Kiro Usage: Set API key');
    expect(last?.tooltip).toContain('kiro-cli login');
  });

  it('saves, reports and removes the key, refreshing each time', async () => {
    const { handlers, stored } = setup(null);
    await settle();
    expect(await handlers.get('apiKey.status')?.()).toEqual({
      saved: false,
      protection: 'os-keyring',
    });
    expect(await handlers.get('apiKey.save')?.({ key: `  ${KEY}  ` })).toEqual({ saved: true });
    expect(stored()).toBe(KEY);
    await settle();
    expect(fetchUsage.mock.calls.at(-1)?.[0].apiKey).toBe(KEY);
    expect(await handlers.get('apiKey.status')?.()).toMatchObject({ saved: true });
    expect(await handlers.get('apiKey.remove')?.()).toEqual({ saved: false });
    expect(stored()).toBeNull();
    await settle();
    expect(fetchUsage.mock.calls.at(-1)?.[0].apiKey).toBeUndefined();
  });

  it('refuses an empty key', async () => {
    const { handlers, stored } = setup(null);
    await expect(handlers.get('apiKey.save')?.({ key: '   ' })).rejects.toThrow('valid');
    expect(stored()).toBeNull();
  });

  it('never returns the key from the status handler', async () => {
    const { handlers } = setup(KEY);
    expect(JSON.stringify(await handlers.get('apiKey.status')?.())).not.toContain(KEY);
  });
});
