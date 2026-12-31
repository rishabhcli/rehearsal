/**
 * Runs every scenario twice, once on Klaviyo and once in the simulator, and compares the marks each one leaves.
 * Needs a test account and a key with write access to flows, events and profiles: node --env-file=.env conformance/run.ts
 * Each scenario gets its own metrics and its own profile with an external id and no address, so runs cannot disturb
 * each other and nobody can be messaged. (Klaviyo quietly drops events for example.com addresses.)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Klaviyo, forCreate } from '../src/klaviyo.ts';
import { simulate } from '../src/simulate.ts';
import { propertyName } from '../src/filters.ts';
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

type Ready = { s: Scenario; names: Record<'CART' | 'ORDER', string>; ids: Record<'CART' | 'ORDER', string>; profile: string; flow: Flow };
type Result = { ranAt: string; id: string; asks: string; simulated: string[]; klaviyo: string[]; same: boolean };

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
  for (const n of Object.values(names)) await k.track(n, `rehearsal-seed-${stamp}`);
  const ids = { CART: await metricId(names.CART), ORDER: await metricId(names.ORDER) };
  const flow = await k.createFlow(`Rehearsal ${stamp} ${s.id}`, forCreate(s.build(ids)));
  if (!s.keepSteps) await k.setFlowStatus(flow.id, 'live');
  log('live:', s.id);
  return { s, names, ids, profile: `rehearsal-${stamp}-${s.id}`, flow: await k.flow(flow.id) };
}

const marksIn = (names: string[]) => [...new Set(names.filter((n) => n.startsWith('mark_')).map((n) => n.slice(5)))].sort();

function predicted(r: Ready): string[] {
  const account: Account = {
    name: '', timezone: 'UTC', pulledAt: '', smartSending: { email: 16, sms: 24, push: 24 }, lists: {}, segments: {},
    metrics: { [r.ids.CART]: 'checkout', [r.ids.ORDER]: 'order' }, flows: [r.flow],
  };
  // Simulate the definition Klaviyo handed back, with its own ids, not the one we wrote.
  const steps = simulate(account, { events: r.s.events.map((e) => ({ at: e.minute * MINUTE, kind: 'metric' as const, metric: r.ids[e.metric] })) });
  const key = (id: string | null) => propertyName(r.flow.definition.actions.find((a) => a.id === id)?.data?.profile_operations?.[0]?.property_key ?? '');
  return marksIn(steps.filter((s) => s.outcome === 'updated').map((s) => key(s.action)));
}

async function play(r: Ready): Promise<void> {
  const start = Date.now();
  for (const e of r.s.events) {
    await sleep(Math.max(0, start + e.minute * MINUTE - Date.now()));
    await k.track(r.names[e.metric], r.profile, r.s.properties ? { profile: r.s.properties } : {});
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
  const [profile] = await k.list(`/profiles?filter=equals(external_id,"${r.profile}")`);
  if (!profile) throw new Error(`Klaviyo has no profile ${r.profile}`);
  const klaviyo = marksIn(Object.keys(profile.attributes.properties as object));
  const simulated = predicted(r);
  results.push({ ranAt: new Date().toISOString(), id: r.s.id, asks: r.s.asks, simulated, klaviyo, same: JSON.stringify(simulated) === JSON.stringify(klaviyo) });
  await k.request('DELETE', `/flows/${r.flow.id}`);
}
// Scenarios can be run one at a time, so earlier results for the others are kept.
const file = 'conformance/results.json';
const kept = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { results: Result[] }).results : [];
const merged = scenarios.flatMap((s) => results.find((r) => r.id === s.id) ?? kept.find((r) => r.id === s.id) ?? []);
writeFileSync(file, `${JSON.stringify({ results: merged }, null, 2)}\n`);
for (const r of results) console.log(`${r.same ? 'same' : 'DIFF'}  ${r.id}: Klaviyo [${r.klaviyo}] simulator [${r.simulated}]`);
process.exitCode = results.every((r) => r.same) ? 0 : 1;
