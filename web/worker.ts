import { applyFixes, checkFixes, type CheckedFix, type Fix } from '../src/fix.ts';
import type { Rule } from '../src/rules.ts';
import { search, type Report } from '../src/search.ts';
import type { Account } from '../src/types.ts';

export type Ask = { account: Account; rules: Rule[]; include: 'live' | 'all'; everything?: boolean };
export type Answer = { report: Report; /** Missing while the fixes are still being checked. */ fixes?: CheckedFix[]; ms: number; account?: Account; applied?: Fix[] };

self.onmessage = ({ data }: MessageEvent<Ask>) => {
  const options = { include: data.include, runs: 5000 };
  const start = performance.now();
  if (data.everything) {
    const { account, applied, report } = applyFixes(data.account, data.rules, options);
    self.postMessage({ report, fixes: checkFixes(account, data.rules, report, options), ms: performance.now() - start, account, applied } satisfies Answer);
    return;
  }
  const report = search(data.account, data.rules, options);
  const ms = performance.now() - start;
  self.postMessage({ report, ms } satisfies Answer);
  self.postMessage({ report, fixes: checkFixes(data.account, data.rules, report, options), ms } satisfies Answer);
};
