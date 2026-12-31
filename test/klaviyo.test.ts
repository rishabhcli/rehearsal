import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Klaviyo, KlaviyoError, REVISION, forCreate } from '../src/klaviyo.ts';
import { metricFlow, send, wait } from '../fixtures/build.ts';

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fake(...answers: [number, unknown, Record<string, string>?][]) {
  const calls: Call[] = [];
  const slept: number[] = [];
  const send = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method!, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body, headers] = answers.shift() ?? [500, { errors: [{ detail: 'no answer left' }] }];
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: headers ?? {} });
  }) as unknown as typeof fetch;
  return { k: new Klaviyo('pk_test', send, async (ms) => { slept.push(ms); }), calls, slept };
}

test('every request carries the key and a pinned revision', async () => {
  const { k, calls } = fake([200, { data: [] }]);
  await k.list('/metrics');
  assert.equal(calls[0]!.headers.authorization, 'Klaviyo-API-Key pk_test');
  assert.equal(calls[0]!.headers.revision, REVISION);
});

test('follows pages to the end', async () => {
  const { k, calls } = fake([200, { data: [{ id: 'a' }], links: { next: 'https://a.klaviyo.com/api/metrics?page=2' } }], [200, { data: [{ id: 'b' }], links: { next: null } }]);
  assert.deepEqual((await k.list('/metrics')).map((x) => x.id), ['a', 'b']);
  assert.equal(calls[1]!.url, 'https://a.klaviyo.com/api/metrics?page=2');
});

test('waits as long as Klaviyo asks when rate limited, then tries again', async () => {
  const { k, slept } = fake([429, {}, { 'retry-after': '3' }], [200, { data: [] }]);
  await k.list('/flows');
  assert.deepEqual(slept, [3000]);
});

test('a failed write is not repeated: Create Flow can succeed behind a 504', async () => {
  const { k, calls } = fake([504, {}], [201, {}]);
  await assert.rejects(k.createFlow('x', {}), KlaviyoError);
  assert.equal(calls.length, 1);
});

test('errors keep the detail and the field Klaviyo named', async () => {
  const { k } = fake([400, { errors: [{ detail: 'Invalid profile operation.', source: { pointer: '/data/attributes/definition/actions' } }] }]);
  await assert.rejects(k.createFlow('x', {}), /400: Invalid profile operation\. \(\/data\/attributes\/definition\/actions\)/);
});

test('pull reads configuration and never asks for profiles or events', async () => {
  const flow = metricFlow('F1', 'Cart', 'M1', [send('a', null, 'Hello')]);
  const { k, calls } = fake(
    [200, { data: [{ id: 'X', attributes: { timezone: 'America/Chicago', contact_information: { organization_name: 'Shop' } } }] }],
    [200, { data: [{ id: 'M1', attributes: { name: 'Started Checkout' } }] }], [200, { data: [] }], [200, { data: [] }],
    [200, { data: [{ id: 'F1', attributes: {} }] }], [200, { data: { id: 'F1', attributes: { name: 'Cart', status: 'live', definition: flow.definition } } }],
  );
  const a = await k.pull();
  assert.equal(a.timezone, 'America/Chicago');
  assert.deepEqual(a.flows, [flow]);
  assert.ok(calls.every((c) => c.method === 'GET' && !/profiles|events/.test(c.url)));
});

test('a definition is made ready for Create Flow: temporary ids, no message ids, all steps in draft', () => {
  const { definition } = metricFlow('F', 'F', 'M', [wait('1', '2', { unit: 'hours', value: 1 }), send('2', null, 'Hi', { id: 'MSG' })]);
  const out = forCreate(definition, 'draft') as { entry_action_id: string; actions: Record<string, { status?: string; message?: { id?: string } }>[] };
  assert.equal(out.entry_action_id, '1');
  assert.deepEqual(out.actions.map((a) => [a.temporary_id, 'id' in a]), [['1', false], ['2', false]]);
  assert.equal(out.actions[1]!.data!.status, 'draft');
  assert.equal(out.actions[1]!.data!.message!.id, undefined);
  assert.equal(definition.actions[1]!.data!.message!.id, 'MSG', 'the original is left alone');
});
