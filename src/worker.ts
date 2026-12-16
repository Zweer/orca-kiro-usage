import type { OrcaWorkerApi } from 'orca/worker';

import { fetchUsage, KiroError } from './kiro.ts';
import { statusText, toneFor, tooltip } from './usage.ts';

const ITEM = 'usage';
const DEFAULT_MINUTES = 15;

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

  async function refresh(): Promise<void> {
    if (running) return;
    running = true;
    let minutes = DEFAULT_MINUTES;
    try {
      const config = await settings();
      minutes = config.minutes;
      const usage = await fetchUsage({ kiroPath: config.kiroPath, wslDistro: config.wslDistro });
      await update({
        text: statusText(usage),
        tone: toneFor(usage.percent),
        tooltip: tooltip(usage),
      });
    } catch (error) {
      const kind = error instanceof KiroError ? error.kind : 'error';
      const detail = error instanceof Error ? error.message : String(error);
      if (kind === 'missing') {
        await update({
          text: 'Kiro n/a',
          tone: 'neutral',
          tooltip: detail,
        });
      } else if (kind === 'login') {
        await update({
          text: 'Kiro login',
          tone: 'warning',
          tooltip: 'Not signed in to Kiro. Run `kiro-cli login`, then click to refresh.',
        });
      } else {
        await update({
          text: 'Kiro ?',
          tone: 'warning',
          tooltip: `Could not read Kiro usage: ${detail}\nClick to retry.`,
        });
      }
    } finally {
      running = false;
      if (!stopped) {
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), minutes * 60_000);
      }
    }
  }

  orca.commands.register('kiroUsage.refresh', () => refresh());
  void refresh();
}
