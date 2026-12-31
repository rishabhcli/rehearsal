import type { Account, Action, Condition, Flow, FilterSet, Status } from '../src/types.ts';

/** Short builders for definitions in Klaviyo's shape. Used by the tests and by the demo store. */
export const all = (...groups: Condition[][]): FilterSet => ({ condition_groups: groups.map((conditions) => ({ conditions })) });
export const did = (metric_id: string, operator: string, value: number, timeframe: Record<string, unknown> = { operator: 'alltime' }): Condition => ({
  type: 'profile-metric', metric_id, measurement: 'count',
  measurement_filter: { type: 'numeric', operator, value }, timeframe_filter: { type: 'date', ...timeframe }, metric_filters: null,
});
export const zeroSinceStart = (metric: string) => did(metric, 'equals', 0, { operator: 'flow-start' });
export const wait = (id: string, next: string | null, data: Action['data']): Action => ({
  id, type: 'time-delay', links: { next }, data: { secondary_value: 0, timezone: 'profile', delay_until_time: null, delay_until_weekdays: null, ...data },
});
export const send = (id: string, next: string | null, name: string, more: Record<string, unknown> = {}, type = 'send-email', status: Status = 'live'): Action => ({
  id, type, links: { next }, data: { status, message: { name, smart_sending_enabled: true, transactional: false, additional_filters: null, ...more } },
});
export const split = (id: string, yes: string | null, no: string | null, profile_filter: FilterSet): Action => ({
  id, type: 'conditional-split', links: { next_if_true: yes, next_if_false: no }, data: { profile_filter },
});
export const metricFlow = (id: string, name: string, metric: string, actions: Action[], more: Partial<Flow['definition']> = {}, status: Status = 'live'): Flow => ({
  id, name, status,
  definition: { triggers: [{ type: 'metric', id: metric, trigger_filter: null }], profile_filter: null, actions, entry_action_id: actions[0]?.id ?? null, ...more },
});
export const listFlow = (id: string, name: string, list: string, actions: Action[], more: Partial<Flow['definition']> = {}, status: Status = 'live'): Flow => ({
  id, name, status, definition: { triggers: [{ type: 'list', id: list }], profile_filter: null, actions, entry_action_id: actions[0]?.id ?? null, ...more },
});
export const account = (flows: Flow[], more: Partial<Account> = {}): Account => ({
  name: 'Test', timezone: 'America/New_York', pulledAt: '2026-12-30T00:00:00Z', smartSending: { email: 16, sms: 24, push: 24 },
  metrics: { CART: 'Started Checkout', ORDER: 'Placed Order', VIEW: 'Viewed Product' }, lists: { NEWS: 'Newsletter' }, segments: {}, flows, ...more,
});
