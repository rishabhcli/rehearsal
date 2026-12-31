import type { Account, Channel, Condition, Customer, CustomerEvent, Filter, FilterSet, Step } from './types.ts';
import { propertyName } from './filters.ts';
import { broken, type Rule, type Violation } from './rules.ts';
import { simulate, type Options } from './simulate.ts';
import { DAY, HOUR, MINUTE, atTimeOfDay } from './time.ts';

export type Finding = { rule: Rule; violation: Violation; customer: Customer; steps: Step[]; triedBefore: number };
export type Report = {
  tried: number;
  seed: number;
  findings: Finding[];
  /** Rules no generated customer broke. Evidence, not proof. */
  held: Rule[];
  /** Messages nobody received, with the reasons they were skipped, or the reasons customers never got into the flow. */
  unreachable: { rule: Rule; reasons: [string, number][] }[];
  assumptions: string[];
};
export type SearchOptions = Options & { runs?: number; seed?: number; start?: number; onProgress?: (tried: number) => void };

export const RUNS = 20_000;

/** Small seeded generator (mulberry32), so any finding can be reproduced from the seed. */
export function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! };
}

type Alphabet = {
  metrics: string[]; lists: string[]; channels: Channel[]; zones: string[];
  /** Values that sit on either side of every comparison in the account. */
  values: Map<string, unknown[]>; eventValues: Map<string, unknown[]>;
  /** Gaps between two things a customer does, built around the account's own delays. */
  gaps: number[];
};

function nearby(filter: Filter): unknown[] {
  if (filter.type === 'numeric') {
    const points = [filter.value, filter.start, filter.end].filter((v) => v !== undefined).map(Number);
    return [...new Set(points.flatMap((p) => [p - 1, p, p + 1]))];
  }
  if (filter.type === 'boolean') return [true, false];
  if (filter.type === 'existence') return ['set', undefined];
  if (filter.type === 'list') return [Array.isArray(filter.value) ? filter.value : [filter.value], []];
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  return [...values, 'something else', undefined];
}

/**
 * Reads the account for everything worth varying: the metrics and lists that start or steer a flow,
 * the values its filters compare against, and the moments just before, at and after each delay ends.
 */
export function alphabet(account: Account, include: 'live' | 'all'): Alphabet {
  const metrics = new Set<string>();
  const lists = new Set<string>();
  const channels = new Set<Channel>(['email']);
  const values = new Map<string, unknown[]>();
  const eventValues = new Map<string, unknown[]>();
  const waits = new Set<number>([0]);
  const add = (m: Map<string, unknown[]>, k: string, v: unknown[]) => void m.set(k, [...new Set([...(m.get(k) ?? []), ...v])]);
  const read = (set: FilterSet | null | undefined) => {
    for (const g of set?.condition_groups ?? []) for (const c of g.conditions as Condition[]) {
      if (c.type === 'profile-metric') {
        metrics.add(String(c.metric_id));
        for (const f of (c.metric_filters as { property: string; filter: Filter }[] | null) ?? []) add(eventValues, propertyName(f.property), nearby(f.filter));
        if (c.measurement === 'sum') add(eventValues, '$value', nearby(c.measurement_filter as Filter));
      }
      if (c.type === 'profile-property') add(values, propertyName(String(c.property)), nearby(c.filter as Filter));
      if (c.type === 'metric-property') add(eventValues, propertyName(String(c.field)), nearby(c.filter as Filter));
      if (c.type === 'profile-group-membership') for (const id of c.group_ids as string[]) lists.add(id);
      if (c.type === 'profile-marketing-consent') channels.add((c.consent as { channel: Channel }).channel);
    }
  };
  for (const f of account.flows) {
    if (include === 'live' && f.status !== 'live') continue;
    const t = f.definition.triggers[0];
    if (t?.type === 'metric' && t.id) { metrics.add(t.id); read(t.trigger_filter); }
    if ((t?.type === 'list' || t?.type === 'segment') && t.id) lists.add(t.id);
    read(f.definition.profile_filter);
    let total = 0;
    for (const a of f.definition.actions) {
      read(a.data?.profile_filter); read(a.data?.trigger_filter); read(a.data?.message?.additional_filters);
      for (const b of a.data?.branches ?? []) read(b.branch_filter);
      if (a.type === 'send-sms') channels.add('sms');
      if (a.type === 'send-mobile-push') channels.add('push');
      if (a.type === 'send-whatsapp') channels.add('whatsapp');
      if (a.type === 'time-delay') {
        const unit = a.data?.unit === 'minutes' ? MINUTE : a.data?.unit === 'hours' ? HOUR : DAY;
        const wait = (a.data?.value ?? 0) * unit;
        total += wait;
        waits.add(wait); waits.add(total);
      }
    }
  }
  const gaps = new Set<number>([MINUTE, 10 * MINUTE, HOUR, DAY, account.smartSending.email * HOUR]);
  for (const w of waits) for (const d of [-HOUR, -MINUTE, 0, MINUTE, HOUR]) if (w + d > 0) gaps.add(w + d);
  return {
    metrics: [...metrics], lists: [...lists], channels: [...channels], values, eventValues, gaps: [...gaps],
    zones: [...new Set([account.timezone, 'America/Los_Angeles', 'Asia/Tokyo'])],
  };
}

function invent(a: Alphabet, r: ReturnType<typeof random>, start: number, zone: string): Customer {
  const timezone = r.next() < 0.7 ? zone : r.pick(a.zones);
  let at = atTimeOfDay(start + r.int(7) * DAY, `${String(r.int(24)).padStart(2, '0')}:00`, timezone);
  const events: CustomerEvent[] = [];
  const length = 1 + r.int(5);
  for (let i = 0; i < length; i++) {
    if (i > 0) at += r.pick(a.gaps);
    const useList = a.lists.length > 0 && (a.metrics.length === 0 || r.next() < 0.25);
    if (useList) events.push({ at, kind: 'join', list: r.pick(a.lists) });
    else if (a.metrics.length) {
      const properties: Record<string, unknown> = {};
      for (const [k, v] of a.eventValues) { const x = r.pick(v); if (x !== undefined) properties[k] = x; }
      events.push({ at, kind: 'metric', metric: r.pick(a.metrics), ...(Object.keys(properties).length ? { properties } : {}) });
    }
  }
  const properties: Record<string, unknown> = {};
  for (const [k, v] of a.values) { const x = r.pick(v); if (x !== undefined) properties[k] = x; }
  const consent: Customer['consent'] = {};
  for (const c of a.channels) consent[c] = r.next() < (c === 'email' ? 0.95 : 0.8);
  return { timezone, consent, ...(Object.keys(properties).length ? { properties } : {}), events };
}

/**
 * Cuts a failing customer down to the smallest one that still breaks the same rule:
 * drop events, drop properties, use the account's own timezone, then close up the gaps.
 */
export function shrink(rule: Rule, account: Account, found: Customer, options: Options): Customer {
  const gaps = alphabet(account, options.include ?? 'live').gaps.filter((g) => g >= MINUTE).sort((a, b) => a - b);
  const fails = (c: Customer) => broken(rule, account, c, simulate(account, c, options)) !== null;
  let best = found;
  const attempt = (c: Customer) => { if (fails(c)) { best = c; return true; } return false; };
  for (let changed = true; changed;) {
    changed = false;
    for (let i = best.events.length - 1; i >= 0; i--) {
      if (best.events.length > 1 && attempt({ ...best, events: best.events.filter((_, j) => j !== i) })) changed = true;
    }
    for (const key of Object.keys(best.properties ?? {})) {
      const { [key]: _, ...properties } = best.properties!;
      if (attempt({ ...best, properties })) changed = true;
    }
    for (let i = 0; i < best.events.length; i++) {
      const e = best.events[i]!;
      if (e.kind !== 'metric' || !e.properties) continue;
      for (const key of Object.keys(e.properties)) {
        const { [key]: _, ...properties } = (best.events[i] as typeof e).properties!;
        const { properties: __, ...bare } = e;
        const smaller = Object.keys(properties).length ? { ...bare, properties } : bare;
        if (attempt({ ...best, events: best.events.map((x, j) => (j === i ? smaller : x)) })) changed = true;
      }
    }
    if (best.timezone && best.timezone !== account.timezone && attempt({ ...best, timezone: account.timezone })) changed = true;
    for (let i = 1; i < best.events.length; i++) {
      const gap = best.events[i]!.at - best.events[i - 1]!.at;
      for (const smaller of gaps) {
        if (smaller >= gap) break;
        if (attempt({ ...best, events: best.events.map((e, j) => (j >= i ? { ...e, at: e.at - gap + smaller } : e)) })) { changed = true; break; }
      }
    }
  }
  return best;
}

/** Invents customers until each rule is broken or the budget runs out, then shrinks what it found. */
export function search(account: Account, rules: Rule[], options: SearchOptions = {}): Report {
  const { runs = RUNS, seed = 1, start = Date.UTC(2027, 0, 4), include = 'live' } = options;
  const letters = alphabet(account, include);
  const r = random(seed);
  const open = new Map(rules.map((x) => [x.id, x]));
  const reached = new Set<string>();
  const missed = new Map<string, Map<string, number>>();
  const refused = new Map<string, Map<string, number>>();
  const count = (m: typeof missed, key: string, why: string) => {
    const reasons = m.get(key) ?? new Map<string, number>();
    m.set(key, reasons.set(why, (reasons.get(why) ?? 0) + 1));
  };
  const assumptions = new Set<string>();
  const findings: Finding[] = [];

  let tried = 0;
  if (letters.metrics.length + letters.lists.length > 0) {
    for (; tried < runs; tried++) {
      const customer = invent(letters, r, start, account.timezone);
      const steps = simulate(account, customer, options);
      for (const s of steps) {
        if (s.assumed) assumptions.add(s.assumed);
        if (s.outcome === 'refused') count(refused, s.flow, s.why);
        if (!s.action || !s.channel) continue;
        if (s.outcome === 'sent') reached.add(s.action);
        else if (s.outcome === 'skipped') count(missed, s.action, s.why);
      }
      for (const rule of open.values()) {
        if (rule.rule === 'reachable' || !broken(rule, account, customer, steps)) continue;
        const small = shrink(rule, account, customer, options);
        const replay = simulate(account, small, options);
        findings.push({ rule, violation: broken(rule, account, small, replay)!, customer: small, steps: replay, triedBefore: tried + 1 });
        open.delete(rule.id);
      }
      if (tried % 250 === 0) options.onProgress?.(tried);
    }
  }
  const unreachable: Report['unreachable'] = [];
  const held: Rule[] = [];
  for (const rule of open.values()) {
    if (rule.rule === 'reachable' && !reached.has(rule.message)) {
      const flow = account.flows.find((f) => f.definition.actions.some((a) => a.id === rule.message));
      unreachable.push({ rule, reasons: [...(missed.get(rule.message) ?? refused.get(flow?.id ?? '') ?? [])].sort((x, y) => y[1] - x[1]).slice(0, 3) });
    } else held.push(rule);
  }
  return { tried, seed, findings, held, unreachable, assumptions: [...assumptions] };
}
