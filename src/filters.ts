import type { Channel, Condition, Customer, Filter, FilterSet } from './types.ts';
import { DAY, HOUR } from './time.ts';

/** What the evaluator can see about a customer at one moment. */
export type View = {
  now: number;
  /** When this run of the flow began, for "since starting this flow". */
  flowStart: number;
  /** How many events came before this run, its own trigger included. The trigger counts "over all time" but not "since starting this flow". */
  eventsBefore: number;
  /** Metric events that have already happened, oldest first. */
  events: { at: number; metric: string; properties: Record<string, unknown> }[];
  properties: Record<string, unknown>;
  lists: ReadonlySet<string>;
  consent: Customer['consent'];
  triggerProperties: Record<string, unknown>;
  lastSent: (channel: Channel) => number | undefined;
  lastEntered: number | undefined;
};

export type Verdict = { pass: boolean; why: string; assumed?: string };

const UNIT: Record<string, number> = { hour: HOUR, day: DAY, week: 7 * DAY };

/** True, false, or null when the operator is one we do not model. */
export function matches(filter: Filter, value: unknown, now: number): boolean | null {
  const { type, operator } = filter;
  if (type === 'existence') {
    const set = value !== undefined && value !== null && value !== '';
    return operator === 'is-set' ? set : operator === 'not-set' ? !set : null;
  }
  if (type === 'boolean') return value === filter.value;
  if (type === 'numeric') {
    if (value === undefined || value === null || value === '') return false;
    const n = Number(value);
    const target = Number(filter.value);
    switch (operator) {
      case 'equals': return n === target;
      case 'not-equals': return n !== target;
      case 'greater-than': return n > target;
      case 'greater-than-or-equal': return n >= target;
      case 'less-than': return n < target;
      case 'less-than-or-equal': return n <= target;
      case 'between': return n >= Number(filter.start) && n <= Number(filter.end);
    }
    return null;
  }
  if (type === 'string') {
    // Measured on Klaviyo (conformance: missing-property, missing-other-operators): somebody with no value passes every
    // negative text operator. A numeric "not equal" does not work that way, and is false above.
    if (value === undefined || value === null) return operator.startsWith('not-');
    const s = String(value);
    const v = filter.value;
    const t = String(v);
    switch (operator) {
      case 'equals': return s === t;
      case 'not-equals': return s !== t;
      case 'contains': return s.includes(t);
      case 'not-contains': return !s.includes(t);
      case 'starts-with': return s.startsWith(t);
      case 'not-starts-with': return !s.startsWith(t);
      case 'ends-with': return s.endsWith(t);
      case 'not-ends-with': return !s.endsWith(t);
      case 'in': return Array.isArray(v) && v.map(String).includes(s);
      case 'not-in': return Array.isArray(v) && !v.map(String).includes(s);
    }
    return null;
  }
  if (type === 'list') {
    const items = Array.isArray(value) ? value.map(String) : value === undefined || value === null ? [] : [String(value)];
    const wanted = Array.isArray(filter.value) ? filter.value.map(String) : [String(filter.value)];
    switch (operator) {
      case 'contains': case 'contains-any': return wanted.some((w) => items.includes(w));
      case 'contains-all': return wanted.every((w) => items.includes(w));
      case 'not-contains': case 'not-contains-any': return !wanted.some((w) => items.includes(w));
    }
    return null;
  }
  if (type === 'date') {
    const at = typeof value === 'number' ? value : Date.parse(String(value));
    if (Number.isNaN(at)) return false;
    return inTimeframe(filter, at, now, now);
  }
  return null;
}

function inTimeframe(filter: Filter, at: number, now: number, flowStart: number): boolean | null {
  const span = Number(filter.quantity) * (UNIT[String(filter.unit)] ?? NaN);
  switch (filter.operator) {
    case 'alltime': return at <= now;
    case 'flow-start': return at >= flowStart && at <= now;
    case 'in-the-last': return at > now - span && at <= now;
    case 'at-least': return at <= now - span;
    case 'in-the-next': return at >= now && at < now + span;
    case 'before': return at < Date.parse(String(filter.date));
    case 'after': return at > Date.parse(String(filter.date));
    case 'between-static': return at >= Date.parse(String(filter.start)) && at <= Date.parse(String(filter.end));
    case 'between': {
      const unit = UNIT[String(filter.unit)] ?? NaN;
      return at <= now - Number(filter.start) * unit && at >= now - Number(filter.end) * unit;
    }
  }
  return null;
}

const OP_WORDS: Record<string, string> = {
  equals: 'exactly', 'not-equals': 'not', 'greater-than': 'more than', 'greater-than-or-equal': 'at least',
  'less-than': 'fewer than', 'less-than-or-equal': 'at most',
};

export function describeCondition(c: Condition, metrics: Record<string, string>): string {
  const f = (c.filter ?? c.measurement_filter) as Filter | undefined;
  switch (c.type) {
    case 'profile-metric': {
      const t = c.timeframe_filter as Filter;
      const when = t.operator === 'flow-start' ? 'since starting this flow'
        : t.operator === 'alltime' ? 'over all time'
        : t.operator === 'in-the-last' ? `in the last ${t.quantity} ${t.unit}s` : `(${t.operator})`;
      const amount = f?.operator === 'equals' && f.value === 0 ? 'zero times' : `${OP_WORDS[f?.operator ?? ''] ?? f?.operator} ${f?.value} ${c.measurement === 'sum' ? 'in total value' : 'times'}`;
      return `${metrics[String(c.metric_id)] ?? c.metric_id} ${amount} ${when}`;
    }
    case 'profile-property': return `${propertyName(String(c.property))} ${f?.operator}${f && 'value' in f ? ` ${JSON.stringify(f.value)}` : ''}`;
    case 'metric-property': return `event ${c.field} ${f?.operator}${f && 'value' in f ? ` ${JSON.stringify(f.value)}` : ''}`;
    case 'profile-group-membership': return `${c.is_member ? 'in' : 'not in'} ${(c.group_ids as string[]).join(', ')}`;
    case 'profile-marketing-consent': {
      const consent = c.consent as { channel: string; can_receive_marketing: boolean };
      return `${consent.can_receive_marketing ? 'can' : 'cannot'} receive ${consent.channel} marketing`;
    }
    case 'profile-not-in-flow': return 'has not been in this flow';
    default: return c.type;
  }
}

/** Definitions write custom properties as properties['Name']; profiles store them as Name. */
export const propertyName = (raw: string): string => /^properties\[['"](.+)['"]\]$/.exec(raw)?.[1] ?? raw;

function check(c: Condition, view: View): boolean | null {
  switch (c.type) {
    case 'profile-metric': {
      const filters = (c.metric_filters as { property: string; filter: Filter }[] | null) ?? [];
      let count = 0;
      let sum = 0;
      const timeframe = c.timeframe_filter as Filter;
      for (const [i, e] of view.events.entries()) {
        if (e.metric !== c.metric_id || (timeframe.operator === 'flow-start' && i < view.eventsBefore)) continue;
        const inside = inTimeframe(timeframe, e.at, view.now, view.flowStart);
        if (inside === null) return null;
        if (!inside) continue;
        let ok = true;
        for (const f of filters) {
          const m = matches(f.filter, e.properties[propertyName(f.property)], view.now);
          if (m === null) return null;
          ok &&= m;
        }
        if (!ok) continue;
        count++;
        sum += Number(e.properties.$value ?? 0);
      }
      return matches(c.measurement_filter as Filter, c.measurement === 'sum' ? sum : count, view.now);
    }
    case 'profile-property': return matches(c.filter as Filter, view.properties[propertyName(String(c.property))], view.now);
    case 'metric-property': return matches(c.filter as Filter, view.triggerProperties[propertyName(String(c.field))], view.now);
    case 'profile-group-membership': {
      if (c.timeframe_filter) return null;
      const inAny = (c.group_ids as string[]).some((g) => view.lists.has(g));
      return c.is_member ? inAny : !inAny;
    }
    case 'profile-marketing-consent': {
      const wanted = c.consent as { channel: Channel; can_receive_marketing: boolean; consent_status?: { filters?: unknown[] | null } };
      if (wanted.consent_status?.filters?.length) return null;
      return (view.consent?.[wanted.channel] ?? wanted.channel === 'email') === wanted.can_receive_marketing;
    }
    case 'profile-not-sent-email': return notSent(c, view, 'email');
    case 'profile-not-sent-sms': return notSent(c, view, 'sms');
    case 'profile-not-sent-push': return notSent(c, view, 'push');
    case 'profile-not-in-flow':
      return view.lastEntered === undefined || inTimeframe(c.timeframe_filter as Filter, view.lastEntered, view.now, view.flowStart) === false;
  }
  return null;
}

function notSent(c: Condition, view: View, channel: Channel): boolean {
  const last = view.lastSent(channel);
  return last === undefined || inTimeframe(c.timeframe_filter as Filter, last, view.now, view.flowStart) === false;
}

/**
 * Every group must pass, and a group passes when any of its conditions does.
 * A condition we cannot model (predicted gender, postal distance) is assumed true and named in the verdict,
 * so a report never quietly rests on a guess.
 */
export function evaluate(set: FilterSet | null | undefined, view: View, metrics: Record<string, string>): Verdict {
  if (!set || set.condition_groups.length === 0) return { pass: true, why: 'no filter' };
  const assumed: string[] = [];
  const met: string[] = [];
  for (const group of set.condition_groups) {
    let pass = false;
    const unknown: string[] = [];
    for (const c of group.conditions) {
      const result = check(c, view);
      if (result === null) unknown.push(describeCondition(c, metrics));
      if (result) { pass = true; met.push(describeCondition(c, metrics)); break; }
    }
    if (!pass && unknown.length) { pass = true; assumed.push(...unknown); }
    if (!pass) return { pass: false, why: `not true: ${group.conditions.map((c) => describeCondition(c, metrics)).join(' or ')}` };
  }
  return { pass: true, why: met.join(' and ') || 'assumed true', ...(assumed.length ? { assumed: assumed.join('; ') } : {}) };
}
