import type { OrcaWorkerApi } from 'orca/worker';

import { clip, fetchUsage, KiroError } from './kiro.ts';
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
      const { usage, via } = await fetchUsage({
        kiroPath: config.kiroPath,
        wslDistro: config.wslDistro,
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
          tooltip: `Not signed in to Kiro. Run \`kiro-cli login\`, then click to refresh.\n${detail}${via}`,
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
      if (!stopped) {
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), minutes * 60_000);
      }
    }
  }

  orca.commands.register('kiroUsage.refresh', () => refresh());
  void refresh();
}
