import { test } from 'node:test';
import assert from 'node:assert/strict';
import { broken, suggestRules, type Rule } from '../src/rules.ts';
import { alphabet, search } from '../src/search.ts';
import { simulate } from '../src/simulate.ts';
import { HOUR, MINUTE } from '../src/time.ts';
import { account, all, did, listFlow, metricFlow, send, split, wait, zeroSinceStart } from '../fixtures/build.ts';

const cart = (filter: boolean) => metricFlow('CARTFLOW', 'Abandoned cart', 'CART', [
  wait('w', 's', { unit: 'hours', value: 4 }), split('s', null, 'w2', all([did('ORDER', 'greater-than', 0, { operator: 'flow-start' })])),
  wait('w2', 'm', { unit: 'hours', value: 20 }), send('m', null, 'You left something'),
], filter ? { profile_filter: all([zeroSinceStart('ORDER')]) } : {});
const quiet: Rule = { id: 'q', rule: 'quiet-after', flow: 'CARTFLOW', metric: 'ORDER' };

test('finds the customer who buys between the split and the email, and cuts it to two events', () => {
  const report = search(account([cart(false)]), [quiet], { runs: 3000 });
  const [finding] = report.findings;
  assert.ok(finding);
  assert.deepEqual(finding.customer.events.map((e) => e.kind === 'metric' && e.metric), ['CART', 'ORDER']);
  assert.ok(finding.customer.events[1]!.at - finding.customer.events[0]!.at >= 4 * HOUR);
  assert.match(finding.violation.says, /You left something.*after Placed Order/);
});

test('the same flow with the recommended profile filter holds', () => {
  const report = search(account([cart(true)]), [quiet], { runs: 3000 });
  assert.equal(report.findings.length, 0);
  assert.deepEqual(report.held, [quiet]);
});

test('sees collisions between two flows that are each fine alone', () => {
  const off = { smart_sending_enabled: false };
  const flows = [listFlow('W', 'Welcome', 'NEWS', [send('w1', null, 'Welcome', off)]), metricFlow('V', 'Browse', 'VIEW', [send('v1', null, 'Still looking?', off)])];
  const rule: Rule = { id: 'pair', rule: 'not-both', messages: ['w1', 'v1'], hours: 24 };
  for (const f of flows) assert.equal(search(account([f]), [rule], { runs: 500 }).findings.length, 0);
  assert.equal(search(account(flows), [rule], { runs: 500 }).findings[0]?.customer.events.length, 2);
});

test('reports a message nobody can receive, with the reason', () => {
  const flow = metricFlow('F', 'Win back', 'ORDER', [wait('w', 'm', { unit: 'days', value: 30 }), send('m', null, 'We miss you')], { profile_filter: all([did('ORDER', 'equals', 0)]) });
  const report = search(account([flow]), suggestRules(account([flow])), { runs: 300 });
  assert.deepEqual(report.unreachable.map((u) => u.rule.id), ['reach-m']);
});

test('same seed, same findings', () => {
  const run = () => JSON.stringify(search(account([cart(false)]), [quiet], { runs: 800, seed: 7 }));
  assert.equal(run(), run());
});

test('every reported customer breaks the rule when replayed from scratch', () => {
  const a = account([cart(false), metricFlow('V', 'Browse', 'VIEW', [send('v1', 'v2', 'a', { smart_sending_enabled: false }), send('v2', null, 'b', { smart_sending_enabled: false })])]);
  for (const f of search(a, [quiet, { id: 'cap', rule: 'max-messages', channel: 'email', max: 1, hours: 24 }], { runs: 1000 }).findings) {
    assert.ok(broken(f.rule, a, f.customer, simulate(a, f.customer)), f.rule.id);
  }
});

test('timelines are built around the account\'s own delays', () => {
  const { gaps } = alphabet(account([cart(false)]), 'live');
  for (const g of [4 * HOUR - MINUTE, 4 * HOUR, 4 * HOUR + MINUTE, 24 * HOUR]) assert.ok(gaps.includes(g));
});

test('a condition Rehearsal cannot model is named, never silently passed', () => {
  const flow = metricFlow('F', 'F', 'VIEW', [send('1', null, 'hi')], { profile_filter: all([{ type: 'profile-predictive-analytics', dimension: 'churn_probability', filter: {} }]) });
  assert.deepEqual(search(account([flow]), [], { runs: 50 }).assumptions, ['profile-predictive-analytics']);
});

test('drafts stay out unless asked for', () => {
  const flow = { ...cart(false), status: 'draft' as const };
  assert.equal(search(account([flow]), [quiet], { runs: 500 }).findings.length, 0);
  assert.equal(search(account([flow]), [quiet], { runs: 3000, include: 'all' }).findings.length, 1);
});

test('catches Smart Sending swallowing an order email because another flow mailed first', () => {
  const thanks = metricFlow('T', 'Thanks', 'ORDER', [send('t', null, 'Thank you')]);
  const rule: Rule = { id: 'r', rule: 'always-gets', metric: 'ORDER', message: 't', hours: 1 };
  assert.deepEqual(suggestRules(account([thanks])).filter((r) => r.rule === 'always-gets').map((r) => r.rule === 'always-gets' && r.message), ['t']);
  const [finding] = search(account([cart(false), thanks]), [rule], { runs: 2000 }).findings;
  assert.match(finding!.violation.says, /never went out.*Smart Sending/);
  const fixed = metricFlow('T', 'Thanks', 'ORDER', [send('t', null, 'Thank you', { transactional: true })]);
  assert.equal(search(account([cart(false), fixed]), [rule], { runs: 2000 }).findings.length, 0);
});
