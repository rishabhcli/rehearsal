import { store } from '../fixtures/store.ts';
import type { Fix } from '../src/fix.ts';
import { clock, eventName, since } from '../src/report.ts';
import { broken, describeRule, suggestRules, type Rule } from '../src/rules.ts';
import { simulate } from '../src/simulate.ts';
import { DAY, HOUR, MINUTE } from '../src/time.ts';
import type { Account, Customer, CustomerEvent, Step } from '../src/types.ts';
import type { Answer, Ask } from './worker.ts';

const $ = (id: string) => document.getElementById(id)!;
type Child = Node | string | false | undefined;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { data?: Record<string, string> } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const { data, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  for (const [k, v] of Object.entries(data ?? {})) node.dataset[k] = v;
  node.append(...children.filter((c): c is Node | string => !!c));
  return node;
}

let original: Account = store;
let account: Account = store;
let include: 'live' | 'all' = 'live';
let rules: Rule[] = suggestRules(store);
let answer: Answer | null = null;
let applied: Fix[] = [];
let picked = '';
/** The customer on screen. Starts as the one the search found, and can be edited from there. */
let customer: Customer | null = null;

const worker = new Worker('worker.js', { type: 'module' });
worker.onmessage = ({ data }: MessageEvent<Answer>) => {
  const update = !!answer;
  answer = data;
  if (update) return renderMain();
  if (data.account) { account = data.account; applied.push(...data.applied!); }
  const bad = [...data.report.findings.map((f) => f.rule.id), ...data.report.unreachable.map((u) => u.rule.id)];
  const first = data.report.findings.find((f) => f.rule.rule === 'quiet-after')?.rule.id ?? bad[0];
  if (!rules.some((r) => r.id === picked) || (!bad.includes(picked) && !applied.length)) picked = first ?? rules[0]?.id ?? '';
  choose(picked);
};
worker.onerror = () => { $('main').replaceChildren(el('p', { className: 'quiet' }, 'The search stopped because this account has something Rehearsal could not read.')); };

function ask(everything = false) {
  answer = null;
  render();
  worker.postMessage({ account, rules, include, everything } satisfies Ask);
}
function choose(id: string) {
  picked = id;
  customer = answer?.report.findings.find((f) => f.rule.id === id)?.customer ?? null;
  render();
}
function open(next: Account) {
  original = account = next;
  include = next.flows.some((f) => f.status === 'live') ? 'live' : 'all';
  rules = suggestRules(next, include);
  applied = [];
  picked = '';
  ask();
}

function render() {
  const live = account.flows.filter((f) => f.status === 'live').length;
  $('about').textContent = `${account.name}. ${account.flows.length} flows, ${live} live.${answer ? ` ${answer.report.tried.toLocaleString()} invented customers in ${(answer.ms / 1000).toFixed(1)} s.` : ''}`;
  renderRules();
  if (answer) renderMain();
  else $('main').replaceChildren(el('p', { className: 'quiet' }, 'Inventing customers…'));
}

function renderRules() {
  if (!answer) return;
  const { findings, unreachable, held } = answer.report;
  const group = (title: string, state: string, list: Rule[]) => list.length > 0 && el('section', {},
    el('h2', {}, `${title} `, el('span', {}, String(list.length))),
    el('ul', {}, ...list.map((r) => {
      const b = el('button', { type: 'button', data: { state }, onclick: () => choose(r.id) }, describeRule(r, account));
      if (r.id === picked) b.setAttribute('aria-current', 'true');
      return el('li', {}, b);
    })));
  $('rules').replaceChildren(...[
    group('Broken', 'broken', findings.map((f) => f.rule)),
    group('Never sent', 'dead', unreachable.map((u) => u.rule)),
    group('Held', 'held', held),
  ].filter((x): x is HTMLElement => !!x));
}

function renderMain() {
  const { report, fixes } = answer!;
  const rule = rules.find((r) => r.id === picked);
  if (!rule) return void $('main').replaceChildren(el('p', { className: 'quiet' }, 'This account has no flows with a metric or list trigger to test yet.'));
  const dead = report.unreachable.find((u) => u.rule.id === picked);
  const finding = report.findings.find((f) => f.rule.id === picked);
  const out: Child[] = [el('p', { className: 'rule' }, describeRule(rule, account))];

  if (finding && customer) {
    const steps = simulate(account, customer, { include });
    const violation = broken(rule, account, customer, steps);
    out.push(el('h2', { className: violation ? 'bad' : 'good' }, violation ? `${violation.says.replace(/\.$/, '')}.` : 'This customer is fine.'));
    out.push(lanes(customer, steps, violation?.steps ?? []), fixesFor(fixes), editor(customer), log(customer, steps, violation?.steps ?? []));
  } else if (dead) {
    out.push(el('h2', { className: 'bad' }, 'Nobody ever received it.'));
    out.push(el('p', {}, dead.reasons.length ? 'What stopped them:' : 'No customer got as far as this step.'));
    out.push(el('ul', { className: 'reasons' }, ...dead.reasons.map(([why, n]) => el('li', {}, el('b', {}, n.toLocaleString()), ` ${why}`))), fixesFor(fixes));
  } else {
    out.push(el('h2', { className: 'good' }, rule.rule === 'reachable' ? 'Yes, someone received it.' : 'No invented customer broke this.'));
    if (rule.rule !== 'reachable') out.push(el('p', { className: 'quiet' }, `Checked with ${report.tried.toLocaleString()} customers whose timing is built around this account's own delays. That is strong evidence, and it is not a proof.`));
  }

  if (applied.length || report.findings.length + report.unreachable.length > 0) out.push(el('section', { className: 'applied' },
    applied.length > 0 && el('h3', {}, `Changes made here (${applied.length})`),
    applied.length > 0 && el('ol', {}, ...applied.map((a) => el('li', {}, a.change))),
    el('div', { className: 'row' },
      report.findings.length + report.unreachable.length > 0 && el('button', { type: 'button', onclick: () => ask(true) }, 'Apply every fix'),
      applied.length > 0 && el('button', { type: 'button', onclick: () => { account = original; applied = []; ask(); } }, 'Undo all'))));
  if (report.assumptions.length) out.push(el('p', { className: 'quiet' }, `Assumed true, because Rehearsal cannot know them: ${report.assumptions.join('; ')}.`));
  $('main').replaceChildren(...out.filter((c): c is Node => !!c && typeof c !== 'string'));
}

function fixesFor(fixes: Answer['fixes']): HTMLElement | false {
  if (!fixes) return el('p', { className: 'quiet' }, 'Trying out fixes…');
  const mine = fixes.filter((f) => f.rule === picked);
  return mine.length > 0 && el('section', { className: 'fixes' }, el('h3', {}, 'What would fix it'), ...mine.map((f) => el('div', { className: 'fix' },
    el('p', {}, f.change),
    el('p', { className: 'quiet' }, f.works ? 'Searched again with this change: the rule holds.' : 'Searched again with this change: not enough by itself.',
      f.breaks.length > 0 && ` It also breaks: ${f.breaks.map((id) => describeRule(rules.find((r) => r.id === id)!, account)).join('; ')}.`),
    el('button', { type: 'button', onclick: () => { account = { ...account, flows: account.flows.map((x) => (x.id === f.flow ? f.fixed : x)) }; applied.push(f); ask(); } }, 'Apply and search again'))));
}

const flowName = (id: string) => account.flows.find((f) => f.id === id)?.name ?? id;
const shown = (steps: Step[]) => steps.map((s, i) => ({ ...s, i })).filter((s) => s.outcome === 'sent' || s.outcome === 'skipped' || s.outcome === 'branched');

/** One row for the customer and one per flow; one column per moment something happened. */
function lanes(c: Customer, steps: Step[], guilty: number[]): HTMLElement {
  const start = c.events[0]?.at ?? 0;
  const list = shown(steps).filter((s) => s.at - start <= 30 * DAY);
  const times = [...new Set([...c.events.map((e) => e.at), ...list.map((s) => s.at)])].sort((a, b) => a - b);
  const col = (at: number) => times.indexOf(at) + 2;
  const flows = [...new Set(list.map((s) => s.flow))];
  const grid = el('div', { className: 'lanes' });
  grid.style.gridTemplateColumns = `max-content repeat(${times.length}, minmax(116px, 1fr))`;
  const put = (node: HTMLElement, row: number, column: number | string) => { node.style.gridRow = String(row); node.style.gridColumn = String(column); grid.append(node); };
  times.forEach((t) => put(el('div', { className: 'when' }, since(t - start)), 1, col(t)));
  put(el('div', { className: 'lane' }, 'Customer'), 2, 1);
  flows.forEach((f, i) => put(el('div', { className: 'lane' }, flowName(f)), i + 3, 1));
  for (let row = 2; row < flows.length + 3; row++) put(el('div', { className: 'line' }), row, `2 / span ${times.length}`);
  const cells = new Map<string, HTMLElement>();
  const add = (row: number, at: number, node: HTMLElement) => {
    const key = `${row}/${at}`;
    let cell = cells.get(key);
    if (!cell) { cell = el('div', { className: 'cell' }); cells.set(key, cell); put(cell, row, col(at)); }
    cell.append(node);
  };
  for (const e of c.events) add(2, e.at, el('span', { className: 'node did' }, eventName(e, account)));
  for (const s of list) {
    const text = s.outcome === 'branched' ? `Split: ${s.why.split(':')[0]}` : s.message ?? '';
    const node = el('span', { className: `node ${s.outcome}${guilty.includes(s.i) ? ' guilty' : ''}`, title: s.why }, text);
    if (s.outcome !== 'branched') node.append(el('small', {}, s.outcome));
    add(flows.indexOf(s.flow) + 3, s.at, node);
  }
  return el('div', { className: 'scroll', tabIndex: 0, ariaLabel: 'Timeline by flow' }, grid);
}

const span = (ms: number) => since(ms).replace('+', '').replace('start', '0m');
function parseSpan(text: string): number | null {
  const parts = [...text.trim().matchAll(/(\d+)\s*([dhm])/g)];
  if (!parts.length || text.replace(/(\d+)\s*([dhm])/g, '').trim()) return null;
  return parts.reduce((sum, [, n, u]) => sum + Number(n) * (u === 'd' ? DAY : u === 'h' ? HOUR : MINUTE), 0);
}

/** Lets the reader move an event and see at once whether the rule still breaks. */
function editor(c: Customer): HTMLElement {
  const start = c.events[0]!.at;
  const change = (events: CustomerEvent[]) => { customer = { ...c, events: [...events].sort((a, b) => a.at - b.at) }; renderMain(); };
  const rows = c.events.map((e, i) => {
    const input = el('input', { value: span(e.at - start), disabled: i === 0, ariaLabel: `When: ${eventName(e, account)}`, size: 9 });
    input.onchange = () => {
      const ms = parseSpan(input.value);
      if (ms === null) { input.setCustomValidity('Write a time like 4h 1m'); input.reportValidity(); return; }
      change(c.events.map((x, j) => (j === i ? { ...x, at: start + ms } : x)));
    };
    input.oninput = () => input.setCustomValidity('');
    return el('li', {}, el('span', {}, eventName(e, account)), i === 0 ? el('span', { className: 'quiet' }, 'at the start') : el('label', {}, 'after ', input),
      c.events.length > 1 && el('button', { type: 'button', className: 'plain', ariaLabel: `Remove ${eventName(e, account)}`, onclick: () => change(c.events.filter((_, j) => j !== i)) }, 'Remove'));
  });
  const select = el('select', { ariaLabel: 'Add something the customer does' }, el('option', { value: '' }, 'Add an event…'),
    ...Object.entries(account.metrics).filter(([, n]) => !/Email|SMS|Send/.test(n)).map(([id, n]) => el('option', { value: `m:${id}` }, n)),
    ...Object.entries(account.lists).map(([id, n]) => el('option', { value: `l:${id}` }, `Joins ${n}`)));
  select.onchange = () => {
    const id = select.value.slice(2);
    const at = c.events.at(-1)!.at + HOUR;
    if (select.value) change([...c.events, select.value.startsWith('m:') ? { at, kind: 'metric', metric: id } : { at, kind: 'join', list: id }]);
  };
  const found = answer!.report.findings.find((f) => f.rule.id === picked)!.customer;
  return el('details', { className: 'editor', open: true }, el('summary', {}, 'Change what this customer does'), el('ul', {}, ...rows),
    el('div', { className: 'row' }, select, customer !== found && el('button', { type: 'button', onclick: () => choose(picked) }, 'Back to the one we found')));
}

function log(c: Customer, steps: Step[], guilty: number[]): HTMLElement {
  const zone = c.timezone ?? account.timezone;
  const rows = [
    ...c.events.map((e, i) => ({ at: e.at, order: i, who: 'Customer', what: eventName(e, account), why: '', state: 'did' })),
    ...shown(steps).map((s) => ({ at: s.at, order: 1000 + s.i, who: flowName(s.flow), what: s.message ?? 'Split', why: s.why, state: guilty.includes(s.i) ? 'guilty' : s.outcome })),
  ].sort((a, b) => a.at - b.at || a.order - b.order);
  return el('table', { className: 'log' }, el('caption', {}, 'Every step, and why'), el('tbody', {}, ...rows.map((r) => el('tr', { className: r.state },
    el('td', {}, clock(r.at, zone)), el('td', {}, r.who), el('td', {}, r.what), el('td', {}, el('b', {}, r.state === 'guilty' ? 'sent' : r.state === 'did' ? '' : r.state), ` ${r.why}`)))));
}

$('file').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const next = JSON.parse(await file.text()) as Account;
    if (!Array.isArray(next.flows) || !next.metrics || !next.smartSending) throw new Error('missing parts');
    open(next);
  } catch {
    $('main').replaceChildren(el('h2', { className: 'bad' }, 'That file is not a Rehearsal snapshot.'), el('p', {}, 'Run "rehearsal pull" and open the .rehearsal/account.json it saves. The file is read in this tab and is not uploaded.'));
  }
  input.value = '';
});
ask();
