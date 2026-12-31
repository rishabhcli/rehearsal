/**
 * Each test here is an example worked through in Klaviyo's own help centre, with the article linked.
 * If Klaviyo changes how flows run, these are the tests to update first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matches } from '../src/filters.ts';
import { simulate } from '../src/simulate.ts';
import { DAY, HOUR, MINUTE, endOfDelay, fromWallClock, wallClock, weekday } from '../src/time.ts';
import type { Customer, Flow } from '../src/types.ts';
import { account, all, did, metricFlow, send, split, wait, zeroSinceStart } from '../fixtures/build.ts';

const NY = 'America/New_York';
const at = (d: number, h: number, mi = 0) => fromWallClock({ y: 2027, mo: 1, d, h, mi, s: 0 }, NY);
const happens = (metric: string, when: number, properties?: Record<string, unknown>) => ({ at: when, kind: 'metric' as const, metric, ...(properties ? { properties } : {}) });
const sent = (flows: Flow[], customer: Customer, options = {}) => simulate(account(flows), customer, options).filter((s) => s.outcome === 'sent').map((s) => [s.message, (s.at - customer.events[0]!.at) / HOUR]);

test('time delay: "wait 1 day until 3 PM" sends persons A and B at the same time (115003885212)', () => {
  const delay = { unit: 'days', value: 1, timezone: 'profile', delay_until_time: '15:00:00' } as const;
  const a = endOfDelay(at(5, 14), delay, NY, NY);
  const b = endOfDelay(at(5, 16), delay, NY, NY);
  assert.equal(a - at(5, 14), 25 * HOUR);
  assert.equal(b - at(5, 16), 23 * HOUR);
  assert.equal(a, b);
});

test('time delay: John enters Tuesday, waits 2 days, may only be mailed Mon/Wed/Fri, so Friday (115003885212)', () => {
  const tuesday = at(5, 10);
  assert.equal(weekday(tuesday, NY), 'tuesday');
  const end = endOfDelay(tuesday, { unit: 'days', value: 2, delay_until_weekdays: ['monday', 'wednesday', 'friday'] }, NY, NY);
  assert.equal(weekday(end, NY), 'friday');
  assert.equal(end - tuesday, 3 * DAY);
});

test('time delay: days without a time of day are 24 hours each, even across a clock change (115003885212)', () => {
  const start = fromWallClock({ y: 2027, mo: 3, d: 13, h: 12, mi: 0, s: 0 }, NY);
  const end = endOfDelay(start, { unit: 'days', value: 1 }, NY, NY);
  assert.equal(end - start, DAY);
  assert.equal(wallClock(end, NY).h, 13);
});

test('Smart Sending: a skipped email does not restart the 16 hour timer (115002779311)', () => {
  const flow = metricFlow('F', 'F', 'VIEW', [
    send('1', 'w1', 'one'), wait('w1', '2', { unit: 'hours', value: 10 }), send('2', 'w2', 'two'),
    wait('w2', '3', { unit: 'hours', value: 7 }), send('3', null, 'three'),
  ]);
  assert.deepEqual(sent([flow], { events: [happens('VIEW', at(5, 9))] }), [['one', 0], ['three', 17]]);
});

test('Smart Sending: a message with it turned off still goes out, and restarts the timer (115002779311)', () => {
  const flow = metricFlow('F', 'F', 'VIEW', [
    send('1', 'w1', 'one'), wait('w1', '2', { unit: 'hours', value: 10 }), send('2', 'w2', 'two', { smart_sending_enabled: false }),
    wait('w2', '3', { unit: 'hours', value: 7 }), send('3', null, 'three'),
  ]);
  assert.deepEqual(sent([flow], { events: [happens('VIEW', at(5, 9))] }), [['one', 0], ['two', 10]]);
});

test('Smart Sending: channels keep separate timers, and transactional messages neither obey nor set one (115002779311)', () => {
  const flow = metricFlow('F', 'F', 'ORDER', [
    send('1', '2', 'receipt', { transactional: true }), send('2', '3', 'offer'), send('3', '4', 'text', {}, 'send-sms'), send('4', null, 'receipt 2', { transactional: true }),
  ]);
  assert.deepEqual(sent([flow], { consent: { sms: true }, events: [happens('ORDER', at(5, 9))] }).map(([m]) => m), ['receipt', 'offer', 'text', 'receipt 2']);
});

test('trigger filters are checked on entry only; profile filters again before every action (115002774932)', () => {
  const flow = metricFlow('F', 'Cart', 'CART', [wait('w', '1', { unit: 'hours', value: 4 }), send('1', 'w2', 'first'), wait('w2', '2', { unit: 'days', value: 1 }), send('2', null, 'second')], {
    profile_filter: all([zeroSinceStart('ORDER')]),
  });
  assert.deepEqual(sent([flow], { events: [happens('CART', at(5, 9)), happens('ORDER', at(5, 20))] }), [['first', 4]]);
});

test('failing a profile filter skips that action, not the rest of the flow (115002779051)', () => {
  const flow = metricFlow('F', 'VIP', 'VIEW', [wait('w', '1', { unit: 'hours', value: 1 }), send('1', 'w2', 'first'), wait('w2', '2', { unit: 'days', value: 1 }), send('2', null, 'second')], {
    profile_filter: all([{ type: 'profile-property', property: "properties['tier']", filter: { type: 'string', operator: 'equals', value: 'gold' } }]),
  });
  const start = at(5, 9);
  const customer: Customer = { properties: { tier: 'gold' }, events: [
    happens('VIEW', start), { at: start + 30 * MINUTE, kind: 'set', property: 'tier', value: 'silver' }, { at: start + 2 * HOUR, kind: 'set', property: 'tier', value: 'gold' },
  ] };
  assert.deepEqual(sent([flow], customer), [['second', 25]]);
});

test('a split is decided once, when the customer reaches it (360050334651)', () => {
  const flow = metricFlow('F', 'Cart', 'CART', [
    wait('w', 's', { unit: 'hours', value: 4 }), split('s', null, 'w2', all([did('ORDER', 'greater-than', 0)])),
    wait('w2', '1', { unit: 'hours', value: 2 }), send('1', null, 'you left something'),
  ]);
  assert.deepEqual(sent([flow], { events: [happens('CART', at(5, 9)), happens('ORDER', at(5, 14))] }), [['you left something', 6]], 'bought after the split, still mailed');
  assert.deepEqual(sent([flow], { events: [happens('CART', at(5, 9)), happens('ORDER', at(5, 12))] }), []);
});

test('re-entry: once for lists by default, and a minimum gap when one is set (115002779491)', () => {
  const flow = metricFlow('F', 'F', 'VIEW', [send('1', null, 'hello', { smart_sending_enabled: false })], { reentry_criteria: { duration: 30, unit: 'day' } });
  const start = at(5, 9);
  const result = simulate(account([flow]), { events: [happens('VIEW', start), happens('VIEW', start + 5 * DAY), happens('VIEW', start + 31 * DAY)] });
  assert.deepEqual(result.filter((s) => s.outcome === 'entered' || s.outcome === 'refused').map((s) => s.outcome), ['entered', 'refused', 'entered']);
});

test('a Placed Order trigger does not count as "since starting this flow", so the help centre winback filter lets people in (115002775192)', () => {
  const flow = metricFlow('F', 'Winback', 'ORDER', [wait('w', '1', { unit: 'days', value: 60 }), send('1', null, 'come back')], { profile_filter: all([zeroSinceStart('ORDER')]) });
  const start = at(5, 9);
  assert.deepEqual(sent([flow], { events: [happens('ORDER', start)] }), [['come back', 60 * 24]]);
  assert.deepEqual(sent([flow], { events: [happens('ORDER', start), happens('ORDER', start + 10 * DAY)] }).map(([, h]) => h), [70 * 24], 'only the run started by the latest order still sends');
});

test('the same trigger does count "over all time", so zero-times-ever lets nobody in (community 1987)', () => {
  const flow = metricFlow('F', 'Winback', 'ORDER', [send('1', null, 'come back')], { profile_filter: all([did('ORDER', 'equals', 0)]) });
  assert.deepEqual(sent([flow], { events: [happens('ORDER', at(5, 9))] }), []);
});

test('first and repeat buyers are told apart by "Placed Order equals 1 over all time" (360028872611)', () => {
  const flow = metricFlow('F', 'Thanks', 'ORDER', [split('s', 'new', 'back', all([did('ORDER', 'equals', 1)])), send('new', null, 'first', { transactional: true }), send('back', null, 'repeat', { transactional: true })]);
  assert.deepEqual(sent([flow], { events: [happens('ORDER', at(5, 9)), happens('ORDER', at(6, 9))] }).map(([m]) => m), ['first', 'repeat']);
});

test('a customer with no value passes negative text filters but not a negative number filter (measured on Klaviyo, see conformance/)', () => {
  for (const operator of ['not-equals', 'not-contains', 'not-starts-with', 'not-ends-with']) assert.equal(matches({ type: 'string', operator, value: 'gold' }, undefined, 0), true, operator);
  assert.equal(matches({ type: 'string', operator: 'not-in', value: ['gold'] }, undefined, 0), true);
  assert.equal(matches({ type: 'string', operator: 'equals', value: 'gold' }, undefined, 0), false);
  assert.equal(matches({ type: 'numeric', operator: 'not-equals', value: 5 }, undefined, 0), false);
});
