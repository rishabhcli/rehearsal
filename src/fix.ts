import type { Account, Action, Condition, Filter, FilterSet, Flow } from './types.ts';
import type { Rule } from './rules.ts';
import { search, type Finding, type Report, type SearchOptions } from './search.ts';

/** A change to one flow, described for a person and carried as the whole changed flow. */
export type Fix = { rule: string; flow: string; change: string; fixed: Flow };
/** `works` is decided by searching again with the change in place, never assumed. */
export type CheckedFix = Fix & { works: boolean; breaks: string[] };

const copy = (f: Flow): Flow => structuredClone(f);
const replace = (account: Account, flow: Flow): Account => ({ ...account, flows: account.flows.map((f) => (f.id === flow.id ? flow : f)) });
const label = (a: Action) => a.data?.message?.name ?? a.id;

function never(metric: string): Condition {
  return {
    type: 'profile-metric', metric_id: metric, measurement: 'count', measurement_filter: { type: 'numeric', operator: 'equals', value: 0 },
    timeframe_filter: { type: 'date', operator: 'flow-start' }, metric_filters: null,
  };
}

/** Changes that could stop this finding, most targeted first. */
export function proposals(account: Account, finding: Finding): Fix[] {
  const { rule, violation, steps } = finding;
  if (rule.rule === 'quiet-after') {
    const flow = copy(account.flows.find((f) => f.id === rule.flow)!);
    const groups = flow.definition.profile_filter?.condition_groups ?? [];
    flow.definition.profile_filter = { condition_groups: [...groups, { conditions: [never(rule.metric)] }] };
    return [{ rule: rule.id, flow: flow.id, fixed: flow, change: `Add the profile filter "${account.metrics[rule.metric] ?? rule.metric} zero times since starting this flow" to ${flow.name}` }];
  }
  if (rule.rule === 'always-gets') return smartSending(account, rule.rule === 'always-gets' ? [rule.message] : [], false, rule);
  if (rule.rule === 'max-messages' || rule.rule === 'not-both') {
    const involved = violation.steps.map((i) => steps[i]?.action).filter((x): x is string => !!x);
    return smartSending(account, involved, true, rule);
  }
  return [];
}

function smartSending(account: Account, actions: string[], on: boolean, rule: Rule): Fix[] {
  const fixes: Fix[] = [];
  for (const id of new Set(actions)) {
    const original = account.flows.find((f) => f.definition.actions.some((a) => a.id === id));
    if (!original) continue;
    const flow = copy(original);
    const action = flow.definition.actions.find((a) => a.id === id)!;
    if (!action.data?.message || !!action.data.message.smart_sending_enabled === on) continue;
    action.data.message.smart_sending_enabled = on;
    fixes.push({ rule: rule.id, flow: flow.id, fixed: flow, change: `Turn Smart Sending ${on ? 'on' : 'off'} for "${label(action)}" in ${flow.name}` });
  }
  return fixes;
}

/** A filter that counts the flow's own trigger "over all time" can never be zero. Counting from the start of the flow is what was meant. */
export function reachableFix(account: Account, rule: Rule): Fix[] {
  if (rule.rule !== 'reachable') return [];
  const original = account.flows.find((f) => f.definition.actions.some((a) => a.id === rule.message));
  const trigger = original?.definition.triggers[0];
  if (!original || trigger?.type !== 'metric') return [];
  const flow = copy(original);
  let changed = false;
  const repair = (set: FilterSet | null | undefined) => {
    for (const g of set?.condition_groups ?? []) for (const c of g.conditions) {
      const timeframe = c.timeframe_filter as Filter | undefined;
      const count = c.measurement_filter as Filter | undefined;
      if (c.type === 'profile-metric' && c.metric_id === trigger.id && timeframe?.operator === 'alltime' && count?.operator === 'equals' && count.value === 0) {
        c.timeframe_filter = { type: 'date', operator: 'flow-start' };
        changed = true;
      }
    }
  };
  repair(flow.definition.profile_filter);
  return changed ? [{ rule: rule.id, flow: flow.id, fixed: flow, change: `In ${flow.name}, change the filter "${account.metrics[trigger.id ?? ''] ?? trigger.id} zero times over all time" to "since starting this flow"` }] : [];
}

const bad = (r: Report) => new Set([...r.findings.map((f) => f.rule.id), ...r.unreachable.map((u) => u.rule.id)]);

/** Searches with the first seed, then with fresh customers: a fix has to hold for people it was not worked out from. */
const FRESH = 3;
function strictSearch(account: Account, rules: Rule[], options: SearchOptions): Report {
  const seed = options.seed ?? 1;
  let report = search(account, rules, { ...options, seed });
  for (let i = 1; i < FRESH && !bad(report).size; i++) report = search(account, rules, { ...options, seed: seed + i });
  return report;
}

/** Tries each proposal and says whether the rule now holds, and whether anything that held before stopped holding. */
export function checkFixes(account: Account, rules: Rule[], report: Report, options: SearchOptions = {}): CheckedFix[] {
  const before = bad(report);
  const fixes = [...report.findings.flatMap((f) => proposals(account, f)), ...report.unreachable.flatMap((u) => reachableFix(account, u.rule))];
  return fixes.map((fix) => {
    const fixed = replace(account, fix.fixed);
    const works = !bad(strictSearch(fixed, rules.filter((r) => r.id === fix.rule), options)).size;
    const after = bad(search(fixed, rules, options));
    return { ...fix, works, breaks: [...after].filter((id) => id !== fix.rule && !before.has(id)) };
  });
}

/** Applies fixes one at a time, searching again after each, until every rule holds or there is nothing left to try. */
export function applyFixes(account: Account, rules: Rule[], options: SearchOptions = {}): { account: Account; applied: Fix[]; report: Report } {
  let now = account;
  const applied: Fix[] = [];
  let report = strictSearch(now, rules, options);
  for (let round = 0; round < 20; round++) {
    const next = [...report.findings.flatMap((f) => proposals(now, f)), ...report.unreachable.flatMap((u) => reachableFix(now, u.rule))]
      .find((f) => !applied.some((a) => a.change === f.change || undoes(a, f)));
    if (!next) break;
    applied.push(next);
    now = replace(now, next.fixed);
    report = strictSearch(now, rules, options);
  }
  return { account: now, applied, report };
}

/** One fix wanting Smart Sending on and another wanting it off for the same message would go round in circles. */
const undoes = (a: Fix, b: Fix) => a.change.replace(/Smart Sending (on|off)/, '') === b.change.replace(/Smart Sending (on|off)/, '');
