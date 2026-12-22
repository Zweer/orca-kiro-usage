import { describe, expect, it } from 'vitest';

import { parseUsage, statusText, toneFor, tooltip } from '../src/usage.ts';

const reply = {
  success: true,
  data: {
    planName: 'KIRO POWER',
    billingCycleReset: '2027-01-01',
    usageBreakdowns: [{ resourceType: 'CREDIT', used: 4470.35, limit: 10000, hasLimit: true }],
  },
};

describe('usage', () => {
  it('parses the getUsage reply', () => {
    expect(parseUsage(reply)).toEqual({
      plan: 'KIRO POWER',
      used: 4470.35,
      limit: 10000,
      percent: 45,
      resetDate: '2027-01-01',
    });
  });

  it('rejects replies without a usable limit', () => {
    expect(parseUsage(null)).toBeNull();
    expect(parseUsage({ data: {} })).toBeNull();
    expect(parseUsage({ data: { usageBreakdowns: [{ used: 1, limit: 0 }] } })).toBeNull();
  });

  it('formats text, tone and tooltip', () => {
    const usage = parseUsage(reply);
    if (!usage) throw new Error('expected usage');
    expect(statusText(usage)).toBe('👻 45%');
    expect(tooltip(usage)).toBe(
      'Kiro KIRO POWER\nCredits: 4,470.35 / 10,000 used (45%)\nResets on 2027-01-01',
    );
    expect(tooltip(usage, 'WSL (default distro)')).toContain('\nvia WSL (default distro)');
    expect(toneFor(10)).toBe('neutral');
    expect(toneFor(75)).toBe('warning');
    expect(toneFor(95)).toBe('danger');
  });
});
