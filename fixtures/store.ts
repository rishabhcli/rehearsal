/**
 * A made-up tea shop with five flows of the kind most stores run. The flaws are ones the help centre warns about,
 * each easy to make in the editor and invisible when a flow is previewed on its own.
 */
import type { Account, Flow } from '../src/types.ts';
import { account, all, did, listFlow, metricFlow, send, split, wait, zeroSinceStart } from './build.ts';

export const METRICS = { VIEW: 'Viewed Product', CART: 'Started Checkout', ORDER: 'Placed Order' };

const welcome = listFlow('welcome', 'Welcome series', 'NEWS', [
  send('w1', 'wd1', 'Welcome to Kettle & Fern'),
  wait('wd1', 'w2', { unit: 'days', value: 2 }),
  send('w2', 'wd2', 'How we pick our teas'),
  wait('wd2', 'w3', { unit: 'days', value: 3, delay_until_time: '10:00:00' }),
  send('w3', null, '10% off your first order'),
]);

const browse = metricFlow('browse', 'Browse abandonment', 'VIEW', [
  wait('bd1', 'b1', { unit: 'hours', value: 2 }),
  send('b1', null, 'Still thinking it over?', { smart_sending_enabled: false }),
], { profile_filter: all([zeroSinceStart('CART')]), reentry_criteria: { duration: 7, unit: 'day' } });

/** The split looks at orders after four hours, but nothing looks again before the email a day later. */
const cart = metricFlow('cart', 'Abandoned checkout', 'CART', [
  wait('cd1', 'cs', { unit: 'hours', value: 4 }),
  split('cs', null, 'c1', all([did('ORDER', 'greater-than', 0, { operator: 'flow-start' })])),
  send('c1', 'cd2', 'You left something behind', { smart_sending_enabled: false }),
  wait('cd2', 'c2', { unit: 'days', value: 1 }),
  send('c2', 'cd3', 'Your cart, plus free shipping', { smart_sending_enabled: false }),
  wait('cd3', 'c3', { unit: 'hours', value: 2 }),
  send('c3', null, 'Last call on your cart', {}, 'send-sms'),
], { reentry_criteria: { duration: 1, unit: 'day' } });

const thanks = metricFlow('thanks', 'Post-purchase', 'ORDER', [
  send('t1', 'td1', 'Thank you for your order'),
  wait('td1', 't2', { unit: 'days', value: 7 }),
  send('t2', null, 'How was the tea?'),
]);

/** Triggered by an order, but filtered to people with no orders over all time: nobody can ever pass. */
const winback = metricFlow('winback', 'Win back', 'ORDER', [
  wait('kd1', 'k1', { unit: 'days', value: 60 }),
  send('k1', null, 'We saved you a cup'),
], { profile_filter: all([did('ORDER', 'equals', 0)]) });

export const flows: Flow[] = [welcome, browse, cart, thanks, winback];
export const store: Account = account(flows, { name: 'Kettle & Fern (made-up store)', timezone: 'America/Los_Angeles', metrics: METRICS });
