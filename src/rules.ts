import type { Account, Channel, Customer, Step } from './types.ts';
import { DAY, HOUR } from './time.ts';

/** A promise the account should keep for every customer. Stored in rehearsal.json, next to the snapshot. */
export type Rule =
  | { id: string; rule: 'quiet-after'; flow: string; metric: string; forDays?: number }
  | { id: string; rule: 'max-messages'; channel?: Channel; max: number; hours: number; /** Messages people are owed, such as an order email, which should not use up the limit. */ except?: string[] }
  | { id: string; rule: 'not-both'; messages: [string, string]; hours: number }
  | { id: string; rule: 'always-gets'; metric: string; message: string; hours: number }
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
      const list = sent.filter((s) => (!rule.channel || s.channel === rule.channel) && !rule.except?.includes(s.action ?? ''));
      for (let i = rule.max; i < list.length; i++) {
        const window = list.slice(i - rule.max, i + 1);
        const span = window.at(-1)!.at - window[0]!.at;
        if (span < rule.hours * HOUR) {
          return { rule: rule.id, at: window.at(-1)!.at, steps: window.map((w) => w.i), says: `${window.length} ${messages(rule.channel)} in ${span === 0 ? 'the same minute' : day(span)}` };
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
    case 'always-gets': {
      const flow = account.flows.find((f) => f.definition.actions.some((a) => a.id === rule.message));
      for (const e of customer.events) {
        if (e.kind !== 'metric' || e.metric !== rule.metric) continue;
        // A second order minutes later does not need a second copy, so one sent in the day before counts too.
        if (sent.some((s) => s.action === rule.message && s.at >= e.at - DAY && s.at - e.at <= rule.hours * HOUR)) continue;
        // Someone who opted out was never owed a marketing message, so only judge customers it could have reached.
        const i = steps.findIndex((s) => s.flow === flow?.id && s.at >= e.at && s.at - e.at <= rule.hours * HOUR && (s.outcome === 'refused' || (s.outcome === 'skipped' && s.action === rule.message)));
        const miss = steps[i];
        if (!miss || /consent/.test(miss.why)) continue;
        return { rule: rule.id, at: miss.at, steps: [i], says: `"${name(account, rule.message)}" never went out after ${account.metrics[rule.metric] ?? rule.metric}. ${miss.why}` };
      }
      return null;
    }
    case 'reachable': return null;
  }
}

const messages = (channel: Channel | undefined, n = 2) => (channel === 'email' ? 'email' : channel === 'sms' ? 'text' : channel === 'push' ? 'push notification' : 'message') + (n === 1 ? '' : 's');

function name(account: Account, id: string): string {
  for (const f of account.flows) for (const a of f.definition.actions) if (a.id === id) return a.data?.message?.name ?? id;
  return id;
}

export function describeRule(rule: Rule, account: Account): string {
  const flow = (id: string) => account.flows.find((f) => f.id === id)?.name ?? id;
  switch (rule.rule) {
    case 'quiet-after': return `${flow(rule.flow)} goes quiet after ${account.metrics[rule.metric] ?? rule.metric}`;
    case 'max-messages': return `No more than ${rule.max} ${messages(rule.channel, rule.max)} in ${rule.hours} hours${rule.except?.length ? `, besides ${rule.except.map((id) => `"${name(account, id)}"`).join(' and ')}` : ''}`;
    case 'not-both': return `Never both "${name(account, rule.messages[0])}" and "${name(account, rule.messages[1])}" within ${rule.hours} hours`;
    case 'always-gets': return `Everyone who does ${account.metrics[rule.metric] ?? rule.metric} gets "${name(account, rule.message)}" within ${rule.hours} hour${rule.hours === 1 ? '' : 's'}`;
    case 'reachable': return `Someone can receive "${name(account, rule.message)}"`;
  }
}

/** Rules worth checking in any account, worked out from the flows themselves. */
export function suggestRules(account: Account, include: 'live' | 'all' = 'live'): Rule[] {
  const cap: Rule & { rule: 'max-messages' } = { id: 'email-cap', rule: 'max-messages', channel: 'email', max: 3, hours: 24 };
  const rules: Rule[] = [cap];
  const sends = (type: string) => account.flows.some((f) => f.definition.actions.some((a) => a.type === type));
  if (sends('send-sms')) rules.push({ id: 'sms-cap', rule: 'max-messages', channel: 'sms', max: 1, hours: 24 });
  const order = Object.entries(account.metrics).find(([, name]) => /^(placed order|ordered|order placed|checkout completed)$/i.test(name))?.[0];
  for (const f of account.flows) {
    if (include === 'live' && f.status !== 'live') continue;
    const trigger = f.definition.triggers[0];
    if (order && trigger?.type === 'metric' && /checkout|cart|browse|viewed|abandon/i.test(`${account.metrics[trigger.id ?? '']} ${f.name}`)) {
      rules.push({ id: `quiet-${f.id}`, rule: 'quiet-after', flow: f.id, metric: order });
    }
    const first = f.definition.actions.find((a) => a.id === f.definition.entry_action_id);
    if (order && trigger?.type === 'metric' && trigger.id === order && first?.type === 'send-email') {
      rules.push({ id: `receipt-${first.id}`, rule: 'always-gets', metric: order, message: first.id, hours: 1 });
      cap.except = [...(cap.except ?? []), first.id];
    }
    for (const a of f.definition.actions) {
      if (a.data?.message && a.type.startsWith('send-') && (include === 'all' || a.data.status === 'live')) rules.push({ id: `reach-${a.id}`, rule: 'reachable', message: a.id });
    }
  }
  return rules;
}
