/** Puts the sample store's flows into a Klaviyo test account as drafts: node --env-file=.env fixtures/load-store.ts */
import { Klaviyo, forCreate } from '../src/klaviyo.ts';
import type { FlowDefinition } from '../src/types.ts';
import { METRICS, flows } from './store.ts';

const k = new Klaviyo(process.env.KLAVIYO_API_KEY!);
for (const name of Object.values(METRICS)) await k.track(name, 'rehearsal-store-seed');
let names: [string, string][] = [];
while (!Object.values(METRICS).every((n) => names.some(([, m]) => m === n))) {
  names = (await k.list('/metrics')).map((m) => [m.id, String(m.attributes.name)]);
  await new Promise((r) => setTimeout(r, 3000));
}
const list = (await k.list('/lists')).find((l) => l.attributes.name === 'Email List')!.id;
const template = (await k.request<{ data: { id: string } }>('POST', '/templates', { data: { type: 'template', attributes: { name: 'Rehearsal sample', editor_type: 'CODE', html: '<html><body>Sample. {% unsubscribe %}</body></html>' } } })).data.id;
const ids: Record<string, string> = { NEWS: list, ...Object.fromEntries(Object.entries(METRICS).map(([key, n]) => [key, names.find(([, m]) => m === n)![0]])) };

const have = new Set((await k.list('/flows')).map((f) => f.attributes.name));
for (const f of flows) {
  if (have.has(f.name)) continue;
  // Swap the sample's short names for this account's real ids wherever one appears as a whole value.
  const definition = JSON.parse(JSON.stringify(f.definition), (_, v) => (typeof v === 'string' && ids[v]) || v) as FlowDefinition;
  // A new account cannot create text message steps until sending is set up, so that one step is left out.
  const texts = new Set(definition.actions.filter((a) => a.type === 'send-sms').map((a) => a.id));
  definition.actions = definition.actions.filter((a) => !texts.has(a.id));
  for (const a of definition.actions) {
    if (a.links?.next && texts.has(a.links.next)) a.links.next = null;
    if (a.type === 'send-email') Object.assign(a.data!.message!, { subject_line: a.data!.message!.name, preview_text: '', template_id: template, from_email: 'hello@klaviyo-demo.com', from_label: 'Kettle & Fern' });
  }
  const made = await k.createFlow(f.name, forCreate(definition, 'draft'));
  console.log(`${made.id}  ${made.name} (${made.status})`);
  await new Promise((r) => setTimeout(r, 1200));
}
