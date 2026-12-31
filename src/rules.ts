import type { Account, Channel, Customer, Step } from './types.ts';
import { DAY, HOUR } from './time.ts';

/** A promise the account should keep for every customer. Stored in rehearsal.json, next to the snapshot. */
export type Rule =
  | { id: string; rule: 'quiet-after'; flow: string; metric: string; forDays?: number }
  | { id: string; rule: 'max-messages'; channel?: Channel; max: number; hours: number }
  | { id: string; rule: 'not-both'; messages: [string, string]; hours: number }
  | { id: string; rule: 'reachable'; message: string };

export type Violation = { rule: string; at: number; says: string; steps: number[] };

const day = (ms: number) => (ms < 2 * HOUR ? `${Math.round(ms / 60_000)} minutes` : ms < 2 * DAY ? `${+(ms / HOUR).toFixed(1)} hours` : `${+(ms / DAY).toFixed(1)} days`);

/** The first moment this customer's run breaks the rule, or null. `reachable` is judged over the whole search, so it never fails here. */
export function broken(rule: Rule, account: Account, customer: Customer, steps: Step[]): Violation | null {
  const sent = steps.flatMap((s, i) => (s.outcome === 'sent' ? [{ ...s, i }] : []));
  switch (rule.rule) {
    case 'quiet-after': {
      const limit = (rule.forDays ?? 30) * DAY;
      const starts = new Map(steps.filter((s) => s.outcome === 'entered').map((s) => [`${s.flow}#${s.run}`, s.at]));
      for (const s of sent) {
        if (s.flow !== rule.flow) continue;
        const start = starts.get(`${s.flow}#${s.run}`) ?? -Infinity;
        const cause = customer.events.find((e) => e.kind === 'metric' && e.metric === rule.metric && e.at >= start && e.at <= s.at && s.at - e.at <= limit);
        if (cause) return { rule: rule.id, at: s.at, steps: [s.i], says: `"${s.message}" went out ${day(s.at - cause.at)} after ${account.metrics[rule.metric] ?? rule.metric}` };
      }
      return null;
    }
    case 'max-messages': {
      const list = sent.filter((s) => !rule.channel || s.channel === rule.channel);
      for (let i = rule.max; i < list.length; i++) {
        const window = list.slice(i - rule.max, i + 1);
        const span = window.at(-1)!.at - window[0]!.at;
        if (span < rule.hours * HOUR) {
          return { rule: rule.id, at: window.at(-1)!.at, steps: window.map((w) => w.i), says: `${window.length} ${rule.channel ?? 'message'}${rule.channel === 'sms' ? ' messages' : 's'} in ${span === 0 ? 'the same minute' : day(span)}` };
        }
      }
      return null;
    }
    case 'not-both': {
      const [a, b] = rule.messages;
      for (const x of sent) for (const y of sent) {
        if (x.action !== a || y.action !== b || Math.abs(x.at - y.at) >= rule.hours * HOUR) continue;
        return { rule: rule.id, at: Math.max(x.at, y.at), steps: [x.i, y.i].sort((p, q) => p - q), says: `"${x.message}" and "${y.message}" both went out within ${day(Math.max(Math.abs(x.at - y.at), 60_000))}` };
      }
      return null;
    }
    case 'reachable': return null;
  }
}

export function describeRule(rule: Rule, account: Account): string {
  const flow = (id: string) => account.flows.find((f) => f.id === id)?.name ?? id;
  const message = (id: string) => {
    for (const f of account.flows) for (const a of f.definition.actions) if (a.id === id) return a.data?.message?.name ?? id;
    return id;
  };
  switch (rule.rule) {
    case 'quiet-after': return `${flow(rule.flow)} goes quiet after ${account.metrics[rule.metric] ?? rule.metric}`;
    case 'max-messages': return `No more than ${rule.max} ${rule.channel ?? ''} message${rule.max === 1 ? '' : 's'} in ${rule.hours} hours`.replace('  ', ' ');
    case 'not-both': return `Never both "${message(rule.messages[0])}" and "${message(rule.messages[1])}" within ${rule.hours} hours`;
    case 'reachable': return `Someone can receive "${message(rule.message)}"`;
  }
}

/** Rules worth checking in any account, worked out from the flows themselves. */
export function suggestRules(account: Account, include: 'live' | 'all' = 'live'): Rule[] {
  const rules: Rule[] = [{ id: 'email-cap', rule: 'max-messages', channel: 'email', max: 3, hours: 24 }];
  const sends = (type: string) => account.flows.some((f) => f.definition.actions.some((a) => a.type === type));
  if (sends('send-sms')) rules.push({ id: 'sms-cap', rule: 'max-messages', channel: 'sms', max: 1, hours: 24 });
  const order = Object.entries(account.metrics).find(([, name]) => /^(placed order|ordered|order placed|checkout completed)$/i.test(name))?.[0];
  for (const f of account.flows) {
    if (include === 'live' && f.status !== 'live') continue;
    const trigger = f.definition.triggers[0];
    if (order && trigger?.type === 'metric' && /checkout|cart|browse|viewed|abandon/i.test(`${account.metrics[trigger.id ?? '']} ${f.name}`)) {
      rules.push({ id: `quiet-${f.id}`, rule: 'quiet-after', flow: f.id, metric: order });
    }
    for (const a of f.definition.actions) {
      if (a.data?.message && a.type.startsWith('send-') && (include === 'all' || a.data.status === 'live')) rules.push({ id: `reach-${a.id}`, rule: 'reachable', message: a.id });
    }
  }
  return rules;
}
