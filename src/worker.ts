import type { OrcaWorkerApi } from 'orca/worker';

import { API_KEY_VAR, clip, fetchUsage, KiroError } from './kiro.ts';
import './protocol.ts';
import { statusText, toneFor, tooltip } from './usage.ts';

const ITEM = 'usage';
const DEFAULT_MINUTES = 15;
const SECRET = 'kiroApiKey';
/** Tops out well above any real key; keeps a stray paste out of the secrets file. */
const MAX_KEY_LENGTH = 4096;

type Update = {
  text?: string;
  tone?: 'neutral' | 'warning' | 'danger';
  tooltip?: string;
};

let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;

export function deactivate(): void {
  stopped = true;
  clearTimeout(timer);
}

export default function activate(orca: OrcaWorkerApi): void {
  let running = false;
  let again = false;
  stopped = false;

  const update = (fields: Update) => orca.host.call('statusBar.update', { id: ITEM, ...fields });

  async function settings(): Promise<{ minutes: number; kiroPath: string; wslDistro: string }> {
    const { settings: values } = await orca.host.call('settings.get', {});
    const minutes = Number(values.pollMinutes);
    return {
      minutes: Number.isFinite(minutes) && minutes >= 5 ? minutes : DEFAULT_MINUTES,
      kiroPath: typeof values.kiroPath === 'string' ? values.kiroPath : '',
      wslDistro: typeof values.wslDistro === 'string' ? values.wslDistro : '',
    };
  }

  /** The saved API key; a failed read (e.g. capability not approved yet) counts as no key. */
  async function savedKey(): Promise<string | undefined> {
    try {
      const { value } = await orca.host.call('secrets.get', { key: SECRET });
      return value?.trim() || undefined;
    } catch (error) {
      orca.log(
        `could not read the saved API key: ${error instanceof Error ? error.name : 'error'}`,
      );
      return undefined;
    }
  }

  async function refresh(keyChanged = false): Promise<void> {
    if (running) {
      // The key changed mid-refresh: go again once this one ends, with the new key.
      if (keyChanged) again = true;
      return;
    }
    running = true;
    let minutes = DEFAULT_MINUTES;
    try {
      const config = await settings();
      minutes = config.minutes;
      const apiKey = await savedKey();
      // Booleans only: whether Orca handed the worker the variable, and whether the saved key is used.
      orca.log(
        `refresh: ${API_KEY_VAR} in worker env: ${Boolean(process.env[API_KEY_VAR])}, saved key used: ${Boolean(apiKey)}`,
      );
      const { usage, via } = await fetchUsage({
        kiroPath: config.kiroPath,
        wslDistro: config.wslDistro,
        apiKey,
      });
      orca.log(`refresh via ${via}: ${usage.percent}% used`);
      await update({
        text: statusText(usage),
        tone: toneFor(usage.percent),
        tooltip: tooltip(usage, via),
      });
    } catch (error) {
      const kind = error instanceof KiroError ? error.kind : 'error';
      const detail = clip(error instanceof Error ? error.message : String(error));
      const launcher = error instanceof KiroError ? error.via : '';
      const via = launcher ? `\nvia ${launcher}` : '';
      orca.log(
        `refresh via ${launcher || 'unknown'} failed (${kind}): ${detail.replaceAll('\n', ' | ')}`,
      );
      if (kind === 'missing') {
        await update({
          text: '👻 n/a',
          tone: 'neutral',
          tooltip: `${detail}${via}`,
        });
      } else if (kind === 'login') {
        await update({
          text: '👻 login',
          tone: 'warning',
          tooltip: `Not signed in to Kiro. Save a Kiro API key (command palette: Kiro Usage: Set API key) or run \`kiro-cli login\`, then click to refresh.\n${detail}${via}`,
        });
      } else {
        await update({
          text: '👻 …',
          tone: 'warning',
          tooltip: `Could not read Kiro usage: ${detail}${via}\nClick to retry.`,
        });
      }
    } finally {
      running = false;
      if (again && !stopped) {
        again = false;
        clearTimeout(timer);
        void refresh(true);
      } else if (!stopped) {
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), minutes * 60_000);
      }
    }
  }

  orca.commands.register('kiroUsage.refresh', () => refresh());
  orca.commands.register(
    'kiroUsage.setApiKey',
    () => 'Open the Kiro Usage panel in the right sidebar to save or remove your Kiro API key.',
  );

  orca.panels.handle('apiKey.status', async () => {
    const { status } = await orca.host.call('secrets.protection', {});
    return { saved: Boolean(await savedKey()), protection: status };
  });
  orca.panels.handle('apiKey.save', async ({ key }) => {
    const value = typeof key === 'string' ? key.trim() : '';
    if (!value || value.length > MAX_KEY_LENGTH) throw new Error('Enter a valid Kiro API key.');
    await orca.host.call('secrets.set', { key: SECRET, value });
    void refresh(true);
    return { saved: true };
  });
  orca.panels.handle('apiKey.remove', async () => {
    await orca.host.call('secrets.delete', { key: SECRET });
    void refresh(true);
    return { saved: false };
  });

  void refresh();
}
