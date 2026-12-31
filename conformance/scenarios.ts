import type { Action, Condition, FlowDefinition } from '../src/types.ts';
import { all, did, split, wait, zeroSinceStart } from '../fixtures/build.ts';

/**
 * Small flows that run on Klaviyo's real engine in a few minutes. Each step that matters adds a mark to the
 * profile's `marks` list, so what really happened can be read back without sending anyone an email.
 */
export type Scenario = {
  id: string; asks: string;
  build: (metric: Record<'CART' | 'ORDER', string>) => FlowDefinition;
  /** Minutes after the start at which the customer does something. */
  events: { minute: number; metric: 'CART' | 'ORDER' }[];
  properties?: Record<string, unknown>;
};

export const mark = (id: string, next: string | null, value = id): Action => ({
  id, type: 'update-profile', links: { next },
  data: { status: 'live', profile_operations: [{ operator: 'create', property_type: 'list', property_operation: 'add', property_key: 'marks', property_value: value }] },
});
const minutes = (id: string, next: string | null, value: number) => wait(id, next, { unit: 'minutes', value });
const flow = (metric: string, actions: Action[], profile_filter: FlowDefinition['profile_filter'] = null): FlowDefinition => ({
  triggers: [{ type: 'metric', id: metric, trigger_filter: null }], profile_filter, actions, entry_action_id: actions[0]!.id,
});
const vip: Condition = { type: 'profile-property', property: "properties['tier']", filter: { type: 'string', operator: 'equals', value: 'gold' } };

export const scenarios: Scenario[] = [
  { id: 'late-buyer', asks: 'Someone buys after the split but before the last step. Does the last step still run?',
    build: (m) => flow(m.CART, [minutes('w1', 's', 2), split('s', 'bought', 'first', all([did(m.ORDER, 'greater-than', 0, { operator: 'flow-start' })])), mark('bought', null), mark('first', 'w2'), minutes('w2', 'last', 4), mark('last', null)]),
    events: [{ minute: 0, metric: 'CART' }, { minute: 4, metric: 'ORDER' }] },
  { id: 'late-buyer-filtered', asks: 'The same customer, with the recommended profile filter on the flow.',
    build: (m) => flow(m.CART, [minutes('w1', 'first', 2), mark('first', 'w2'), minutes('w2', 'last', 4), mark('last', null)], all([zeroSinceStart(m.ORDER)])),
    events: [{ minute: 0, metric: 'CART' }, { minute: 4, metric: 'ORDER' }] },
  { id: 'trigger-since-start', asks: 'Does the order that starts a flow count as an order "since starting this flow"?',
    build: (m) => flow(m.ORDER, [minutes('w1', 'in', 1), mark('in', null)], all([zeroSinceStart(m.ORDER)])),
    events: [{ minute: 0, metric: 'ORDER' }] },
  { id: 'trigger-all-time', asks: 'Does the order that starts a flow count as an order "over all time"?',
    build: (m) => flow(m.ORDER, [minutes('w1', 's', 1), split('s', 'counted', 'uncounted', all([did(m.ORDER, 'greater-than', 0)])), mark('counted', null), mark('uncounted', null)]),
    events: [{ minute: 0, metric: 'ORDER' }] },
  { id: 'missing-property', asks: 'Does "tier is not gold" match a customer with no tier at all?',
    build: (m) => flow(m.CART, [minutes('w1', 's', 1), split('s', 'yes', 'no', all([{ ...vip, filter: { type: 'string', operator: 'not-equals', value: 'gold' } }])), mark('yes', null), mark('no', null)]),
    events: [{ minute: 0, metric: 'CART' }] },
  { id: 'two-starts', asks: 'A customer triggers a flow twice in two minutes with no re-entry limit. Do both runs finish?',
    build: (m) => flow(m.CART, [minutes('w1', 's', 3), split('s', 'twice', 'once', all([did(m.CART, 'greater-than', 1)])), mark('twice', null), mark('once', null)]),
    events: [{ minute: 0, metric: 'CART' }, { minute: 1, metric: 'CART' }] },
];
