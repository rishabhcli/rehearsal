/**
 * Runs every scenario twice, once on Klaviyo and once in the simulator, and compares the marks each one leaves.
 * Needs a test account and a key with write access to flows, events and profiles: node --env-file=.env conformance/run.ts
 * Each scenario gets its own metrics and its own example.com profile, so runs cannot disturb each other.
 */
import { writeFileSync } from 'node:fs';
import { Klaviyo, forCreate } from '../src/klaviyo.ts';
import { simulate } from '../src/simulate.ts';
import { MINUTE } from '../src/time.ts';
import type { Account, Flow } from '../src/types.ts';
import { scenarios, type Scenario } from './scenarios.ts';

const key = process.env.KLAVIYO_API_KEY;
if (!key) throw new Error('Set KLAVIYO_API_KEY to a key for a test account.');
const k = new Klaviyo(key);
const only = process.argv.slice(2);
const stamp = Date.now().toString(36);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const log = (...x: unknown[]) => console.error(new Date().toISOString().slice(11, 19), ...x);

type Ready = { s: Scenario; names: Record<'CART' | 'ORDER', string>; ids: Record<'CART' | 'ORDER', string>; email: string; flow: Flow };
type Result = { id: string; asks: string; simulated: string[]; klaviyo: string[]; same: boolean };

async function metricId(name: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const found = (await k.list('/metrics')).find((m) => m.attributes.name === name);
    if (found) return found.id;
    await sleep(5000);
  }
  throw new Error(`Klaviyo never listed the metric "${name}"`);
}

async function prepare(s: Scenario): Promise<Ready> {
  const names = { CART: `RH ${stamp} ${s.id} checkout`, ORDER: `RH ${stamp} ${s.id} order` };
  // A metric exists only once somebody has done it, so a separate profile does each one first.
  for (const n of Object.values(names)) await k.track(n, `rehearsal-seed-${stamp}@example.com`);
  const ids = { CART: await metricId(names.CART), ORDER: await metricId(names.ORDER) };
  const flow = await k.createFlow(`Rehearsal ${stamp} ${s.id}`, forCreate(s.build(ids)));
  await k.setFlowStatus(flow.id, 'live');
  log('live:', s.id);
  return { s, names, ids, email: `rehearsal-${stamp}-${s.id}@example.com`, flow: await k.flow(flow.id) };
}

function predicted(r: Ready): string[] {
  const account: Account = {
    name: '', timezone: 'UTC', pulledAt: '', smartSending: { email: 16, sms: 24, push: 24 }, lists: {}, segments: {},
    metrics: { [r.ids.CART]: 'checkout', [r.ids.ORDER]: 'order' }, flows: [r.flow],
  };
  // Simulate the definition Klaviyo handed back, with its own ids, not the one we wrote.
  const steps = simulate(account, { events: r.s.events.map((e) => ({ at: e.minute * MINUTE, kind: 'metric' as const, metric: r.ids[e.metric] })) });
  const value = (id: string | null) => String(r.flow.definition.actions.find((a) => a.id === id)?.data?.profile_operations?.[0]?.property_value);
  return [...new Set(steps.filter((s) => s.outcome === 'updated').map((s) => value(s.action)))].sort();
}

async function play(r: Ready): Promise<void> {
  const start = Date.now();
  for (const e of r.s.events) {
    await sleep(Math.max(0, start + e.minute * MINUTE - Date.now()));
    await k.track(r.names[e.metric], r.email, r.s.properties ? { profile: r.s.properties } : {});
    log(r.s.id, 'did', e.metric);
  }
}

const chosen = scenarios.filter((s) => !only.length || only.includes(s.id));
const ready: Ready[] = [];
for (const s of chosen) ready.push(await prepare(s));
await sleep(20_000);
await Promise.all(ready.map(play));
const settle = Number(process.env.SETTLE_MINUTES ?? 9);
log(`waiting ${settle} minutes for Klaviyo to finish`);
await sleep(settle * MINUTE);

const results: Result[] = [];
for (const r of ready) {
  const [profile] = await k.list(`/profiles?filter=equals(email,"${r.email}")`);
  const marks = ((profile?.attributes.properties as { marks?: unknown } | undefined)?.marks ?? []) as string[] | string;
  const klaviyo = [...new Set([marks].flat())].sort();
  const simulated = predicted(r);
  results.push({ id: r.s.id, asks: r.s.asks, simulated, klaviyo, same: JSON.stringify(simulated) === JSON.stringify(klaviyo) });
  await k.setFlowStatus(r.flow.id, 'draft');
}
writeFileSync('conformance/results.json', `${JSON.stringify({ ranAt: new Date().toISOString(), revision: '2026-10-15', results }, null, 2)}\n`);
for (const r of results) console.log(`${r.same ? 'same' : 'DIFF'}  ${r.id}: Klaviyo [${r.klaviyo}] simulator [${r.simulated}]`);
process.exitCode = results.every((r) => r.same) ? 0 : 1;
