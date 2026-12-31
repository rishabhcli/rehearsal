import type { Account, Action, Channel, Customer, Flow, Step } from './types.ts';
import { evaluate, propertyName, type View } from './filters.ts';
import { DAY, HOUR, endOfDelay } from './time.ts';

export const CHANNEL: Record<string, Channel> = {
  'send-email': 'email', 'send-sms': 'sms', 'send-mobile-push': 'push', 'send-whatsapp': 'whatsapp',
};
const WINDOW: Record<string, number> = { hour: HOUR, hours: HOUR, day: DAY, days: DAY, week: 7 * DAY, weeks: 7 * DAY };
const MAX_STEPS = 5_000;

export type Options = {
  /** Which flows count as running. "live" is what customers get today; "all" also runs drafts, for checking before launch. */
  include?: 'live' | 'all';
  horizonDays?: number;
};

type Run = {
  flow: Flow; n: number; start: number; actions: Map<string, Action>;
  triggerProperties: Record<string, unknown>;
};
type Job = { at: number; order: number; run: Run; actionId: string | null };

export const messageName = (a: Action): string =>
  a.data?.message?.name || a.data?.message?.subject_line || a.data?.message?.body?.slice(0, 40) || a.id;

/**
 * Plays one customer through every flow in the account at once, on a virtual clock.
 * All flows share the customer's history, consent and Smart Sending timers, as they do in Klaviyo,
 * so problems that only show up between two flows are visible here.
 */
export function simulate(account: Account, customer: Customer, options: Options = {}): Step[] {
  const include = options.include ?? 'live';
  const flows = account.flows.filter((f) => include === 'all' || f.status === 'live');
  const zone = customer.timezone ?? account.timezone;
  const inputs = [...customer.events].sort((a, b) => a.at - b.at);
  const horizon = (inputs.at(-1)?.at ?? 0) + (options.horizonDays ?? 120) * DAY;

  const steps: Step[] = [];
  const past: View['events'] = [];
  const properties: Record<string, unknown> = { ...customer.properties };
  const lists = new Set(customer.lists ?? []);
  const lastEntry = new Map<string, number>();
  const lastSent = new Map<Channel, number>();
  const smartUntil = new Map<Channel, number>();
  const jobs: Job[] = [];
  const runCount = new Map<string, number>();
  let order = 0;

  const schedule = (at: number, run: Run, actionId: string | null) => {
    const job: Job = { at, order: order++, run, actionId };
    let i = jobs.length;
    while (i > 0 && (jobs[i - 1]!.at > at)) i--;
    jobs.splice(i, 0, job);
  };
  const view = (now: number, start: number, flowId: string, triggerProperties: Record<string, unknown>): View => ({
    now, flowStart: start, events: past, properties, lists, consent: customer.consent, triggerProperties,
    lastSent: (c) => lastSent.get(c), lastEntered: lastEntry.get(flowId),
  });
  const log = (at: number, run: Run, action: string | null, outcome: Step['outcome'], why: string, more: Partial<Step> = {}) =>
    void steps.push({ at, flow: run.flow.id, run: run.n, action, outcome, why, ...more });

  function tryEnter(flow: Flow, at: number, triggerProperties: Record<string, unknown>) {
    const { definition } = flow;
    const trigger = definition.triggers[0];
    const n = (runCount.get(flow.id) ?? 0) + 1;
    const run: Run = { flow, n, start: at, triggerProperties, actions: new Map(definition.actions.map((a) => [a.id, a])) };
    const v = view(at, at, flow.id, triggerProperties);

    if (trigger?.type === 'metric') {
      const filter = evaluate(trigger.trigger_filter, v, account.metrics);
      if (!filter.pass) return log(at, run, null, 'refused', `Trigger filter ${filter.why}`);
    }
    const previous = lastEntry.get(flow.id);
    const re = definition.reentry_criteria;
    if (previous !== undefined) {
      const once = re ? re.unit === 'alltime' : trigger?.type !== 'metric';
      if (once) return log(at, run, null, 'refused', 'Already been through this flow, which allows one entry');
      if (re && at - previous < re.duration * (WINDOW[re.unit] ?? 0)) {
        return log(at, run, null, 'refused', `Re-entry needs ${re.duration} ${re.unit}${re.duration === 1 ? '' : 's'} between entries`);
      }
    }
    const filter = evaluate(definition.profile_filter, v, account.metrics);
    if (!filter.pass) return log(at, run, null, 'refused', `Profile filter ${filter.why}`);

    runCount.set(flow.id, n);
    lastEntry.set(flow.id, at);
    log(at, run, null, 'entered', 'Met the trigger and filters', filter.assumed ? { assumed: filter.assumed } : {});
    schedule(at, run, definition.entry_action_id);
  }

  function perform({ at, run, actionId }: Job) {
    const action = actionId ? run.actions.get(actionId) : undefined;
    if (!action) return log(at, run, null, 'finished', 'Reached the end of the flow');
    const v = view(at, run.start, run.flow.id, run.triggerProperties);
    const next = (id: string | null | undefined, when = at) => schedule(when, run, id ?? null);
    const data = action.data ?? {};

    if (action.type === 'time-delay') {
      const end = endOfDelay(at, data, zone, account.timezone);
      log(at, run, action.id, 'waiting', `Waits until ${new Date(end).toISOString()}`);
      return next(action.links?.next, end);
    }
    if (action.type === 'conditional-split' || action.type === 'trigger-split') {
      const verdict = evaluate(action.type === 'conditional-split' ? data.profile_filter : data.trigger_filter, v, account.metrics);
      log(at, run, action.id, 'branched', `${verdict.pass ? 'YES' : 'NO'}: ${verdict.why}`, verdict.assumed ? { assumed: verdict.assumed } : {});
      return next(verdict.pass ? action.links?.next_if_true : action.links?.next_if_false);
    }
    if (action.type === 'multi-branch-split') {
      const branches = [...(data.branches ?? [])].sort((a, b) => Number(!!a.is_else) - Number(!!b.is_else) || (a.order ?? 0) - (b.order ?? 0));
      for (const branch of branches) {
        const verdict = branch.is_else ? { pass: true, why: 'everyone else' } : evaluate(branch.branch_filter, v, account.metrics);
        if (!verdict.pass) continue;
        log(at, run, action.id, 'branched', verdict.why, verdict.assumed ? { assumed: verdict.assumed } : {});
        return next(branch.links?.next);
      }
      log(at, run, action.id, 'branched', 'No path matched');
      return next(null);
    }

    const channel = CHANNEL[action.type];
    const label = channel ? { channel, message: messageName(action) } : {};
    const status = data.status ?? 'live';
    if (status === 'disabled' || (status !== 'live' && include === 'live')) {
      log(at, run, action.id, 'skipped', `This step is ${status}`, label);
      return next(action.links?.next);
    }
    // Profile filters are checked again before every action. Failing one skips the action, not the rest of the flow.
    const profile = evaluate(run.flow.definition.profile_filter, v, account.metrics);
    if (!profile.pass) {
      log(at, run, action.id, 'skipped', `Profile filter ${profile.why}`, label);
      return next(action.links?.next);
    }

    if (channel) {
      const message = data.message ?? {};
      const extra = evaluate(message.additional_filters, v, account.metrics);
      const marketing = !message.transactional;
      const allowed = customer.consent?.[channel] ?? channel === 'email';
      const until = smartUntil.get(channel) ?? -Infinity;
      const assumed = extra.assumed ?? profile.assumed;
      if (!extra.pass) log(at, run, action.id, 'skipped', `Message filter ${extra.why}`, label);
      else if (marketing && !allowed) log(at, run, action.id, 'skipped', `No ${channel} marketing consent`, label);
      else if (marketing && message.smart_sending_enabled && at < until) log(at, run, action.id, 'skipped', `Smart Sending: another ${channel} went out less than ${window(channel)} hours ago`, label);
      else {
        log(at, run, action.id, 'sent', marketing ? 'Passed every check' : 'Transactional, so consent and Smart Sending do not apply', { ...label, ...(assumed ? { assumed } : {}) });
        lastSent.set(channel, at);
        if (marketing) smartUntil.set(channel, at + window(channel) * HOUR);
      }
      return next(action.links?.next);
    }

    if (action.type === 'update-profile') {
      for (const op of data.profile_operations ?? []) {
        const key = propertyName(op.property_key);
        if (op.operator === 'delete') delete properties[key];
        else if (op.property_type === 'list') {
          const now = Array.isArray(properties[key]) ? (properties[key] as unknown[]) : [];
          properties[key] = op.property_operation === 'remove' ? now.filter((x) => x !== op.property_value) : [...new Set([...now, op.property_value])];
        } else properties[key] = op.property_value;
      }
      log(at, run, action.id, 'updated', (data.profile_operations ?? []).map((o) => `${o.operator} ${propertyName(o.property_key)}`).join(', '));
      return next(action.links?.next);
    }
    if (action.type === 'list-update' && data.list_id) {
      log(at, run, action.id, 'updated', `${data.on_execution === false ? 'Leaves' : 'Joins'} ${account.lists[data.list_id] ?? data.list_id}`);
      setList(data.list_id, data.on_execution !== false, at);
      return next(action.links?.next);
    }
    log(at, run, action.id, 'other', `${action.type} runs here`, { assumed: `${action.type} is not modelled, so the flow continues past it` });
    return next(action.links?.next);
  }

  function setList(id: string, joined: boolean, at: number) {
    if (!joined) return void lists.delete(id);
    if (lists.has(id)) return;
    lists.add(id);
    for (const flow of flows) {
      const t = flow.definition.triggers[0];
      if ((t?.type === 'list' || t?.type === 'segment') && t.id === id) tryEnter(flow, at, {});
    }
  }
  const window = (c: Channel) => (c === 'whatsapp' ? 24 : account.smartSending[c]);

  // Customer actions are applied before flow steps due in the same instant.
  let i = 0;
  while ((i < inputs.length || jobs.length) && steps.length < MAX_STEPS) {
    const event = inputs[i];
    if (event && (!jobs.length || event.at <= jobs[0]!.at)) {
      i++;
      if (event.kind === 'set') properties[event.property] = event.value;
      else if (event.kind === 'metric') {
        const props = event.properties ?? {};
        past.push({ at: event.at, metric: event.metric, properties: props });
        for (const flow of flows) {
          const t = flow.definition.triggers[0];
          if (t?.type === 'metric' && t.id === event.metric) tryEnter(flow, event.at, props);
        }
      } else setList(event.list, event.kind === 'join', event.at);
      continue;
    }
    const job = jobs.shift()!;
    if (job.at > horizon) break;
    perform(job);
  }
  return steps;
}
