export interface Usage {
  plan: string;
  used: number;
  limit: number;
  percent: number;
  resetDate: string | null;
}

export type Tone = 'neutral' | 'warning' | 'danger';

interface Breakdown {
  resourceType?: unknown;
  used?: unknown;
  limit?: unknown;
  hasLimit?: unknown;
}

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Turns the `_kiro/account/getUsage` result into the numbers the status bar needs. */
export function parseUsage(result: unknown): Usage | null {
  const data = (result as { data?: Record<string, unknown> } | null)?.data;
  if (!data || !Array.isArray(data.usageBreakdowns)) return null;

  const breakdowns = data.usageBreakdowns as Breakdown[];
  const credit = breakdowns.find((item) => item.resourceType === 'CREDIT') ?? breakdowns[0];
  if (!credit || !isNumber(credit.used) || !isNumber(credit.limit) || credit.limit <= 0) {
    return null;
  }

  return {
    plan: typeof data.planName === 'string' ? data.planName : 'Kiro',
    used: credit.used,
    limit: credit.limit,
    percent: Math.round((credit.used / credit.limit) * 100),
    resetDate: typeof data.billingCycleReset === 'string' ? data.billingCycleReset : null,
  };
}

export function toneFor(percent: number): Tone {
  if (percent >= 90) return 'danger';
  if (percent >= 75) return 'warning';
  return 'neutral';
}

const number = (value: number): string =>
  value.toLocaleString('en-US', { maximumFractionDigits: 2 });

export function statusText(usage: Usage): string {
  return `👻 ${usage.percent}%`;
}

export function tooltip(usage: Usage, via?: string): string {
  const lines = [
    `Kiro ${usage.plan}`,
    `Credits: ${number(usage.used)} / ${number(usage.limit)} used (${usage.percent}%)`,
  ];
  if (usage.resetDate) lines.push(`Resets on ${usage.resetDate}`);
  if (via) lines.push(`via ${via}`);
  return lines.join('\n');
}
