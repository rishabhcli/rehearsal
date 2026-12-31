import type { Account, Customer, CustomerEvent, Step } from './types.ts';
import { describeRule } from './rules.ts';
import type { Report } from './search.ts';
import { DAY, HOUR, MINUTE } from './time.ts';

export function clock(at: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
}
export function since(ms: number): string {
  if (ms === 0) return 'start';
  const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / HOUR), m = Math.round((ms % HOUR) / MINUTE);
  return `+${[d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ')}`;
}
export function eventName(e: CustomerEvent, a: Account): string {
  const extra = e.kind === 'metric' && e.properties ? ` ${JSON.stringify(e.properties)}` : '';
  if (e.kind === 'metric') return (a.metrics[e.metric] ?? e.metric) + extra;
  if (e.kind === 'set') return `Profile change: ${e.property} = ${JSON.stringify(e.value)}`;
  return `${e.kind === 'join' ? 'Joins' : 'Leaves'} ${a.lists[e.list] ?? a.segments[e.list] ?? e.list}`;
}

/** Customer actions and flow steps in one list, in time order. */
export function timeline(account: Account, customer: Customer, steps: Step[]): string[] {
  const zone = customer.timezone ?? account.timezone;
  const start = customer.events[0]?.at ?? 0;
  const flow = (id: string) => account.flows.find((f) => f.id === id)?.name ?? id;
  const rows = [
    ...customer.events.map((e, i) => ({ at: e.at, order: i, text: `customer   ${eventName(e, account)}` })),
    ...steps.filter((s) => s.outcome === 'sent' || s.outcome === 'skipped' || s.outcome === 'branched')
      .map((s, i) => ({ at: s.at, order: 1000 + i, text: `${s.outcome.padEnd(10)} ${flow(s.flow)}: ${s.message ? `"${s.message}"` : 'split'}  (${s.why})` })),
  ].sort((a, b) => a.at - b.at || a.order - b.order);
  return rows.map((r) => `${since(r.at - start).padEnd(12)} ${clock(r.at, zone).padEnd(24)} ${r.text}`);
}

export function print(report: Report, account: Account): string {
  const out: string[] = [];
  for (const f of report.findings) {
    out.push(`FAIL  ${describeRule(f.rule, account)}`, `      ${f.violation.says}. Found after ${f.triedBefore} customers, cut to ${f.customer.events.length} event${f.customer.events.length === 1 ? '' : 's'}.`);
    out.push(...timeline(account, f.customer, f.steps).map((l) => `      ${l}`), '');
  }
  for (const u of report.unreachable) {
    out.push(`DEAD  ${describeRule(u.rule, account)}: nobody did`);
    out.push(...(u.reasons.length ? u.reasons.map(([why, n]) => `      ${n} skipped: ${why}`) : ['      No customer got as far as this step.']), '');
  }
  for (const r of report.held) out.push(`ok    ${describeRule(r, account)}`);
  if (report.assumptions.length) out.push('', `Assumed true, because Rehearsal cannot know them: ${report.assumptions.join('; ')}`);
  out.push('', `${report.findings.length} broken, ${report.unreachable.length} unreachable, ${report.held.length} held over ${report.tried} invented customers (seed ${report.seed}).`);
  return out.join('\n');
}
