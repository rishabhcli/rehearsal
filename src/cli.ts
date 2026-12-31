#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { applyFixes } from './fix.ts';
import { Klaviyo, KlaviyoError, forCreate } from './klaviyo.ts';
import { print } from './report.ts';
import { describeRule, suggestRules, type Rule } from './rules.ts';
import { RUNS, search } from './search.ts';
import type { Account } from './types.ts';

const HELP = `rehearsal: pre-launch tests for Klaviyo flows

  rehearsal pull                 save every flow definition to .rehearsal/account.json
  rehearsal test                 invent customers, look for one who breaks a rule
  rehearsal fix                  list changes that would fix what is broken, each one checked by searching again
  rehearsal fix --push           also save the changed flows to Klaviyo as new drafts (your live flows are not touched)
  rehearsal rules                write the suggested rules to rehearsal.json so they can be edited

  --account <file>   snapshot to use (default .rehearsal/account.json)
  --rules <file>     rules to use (default rehearsal.json, or suggested ones when it does not exist)
  --drafts           also run draft flows, to test them before they go live
  --runs <n>         customers to invent (default 20000)
  --seed <n>         repeat an earlier search (default 1)
  --json             print the full result as JSON

KLAVIYO_API_KEY needs read access to accounts, flows, lists, metrics and segments. Only
"fix --push" writes to Klaviyo, and it needs write access to flows.
Exit code 1 means a rule was broken or a message cannot reach anyone.`;

const { values: o, positionals: [command] } = parseArgs({ allowPositionals: true, options: {
  account: { type: 'string', default: '.rehearsal/account.json' }, rules: { type: 'string', default: 'rehearsal.json' },
  drafts: { type: 'boolean', default: false }, runs: { type: 'string', default: String(RUNS) }, seed: { type: 'string', default: '1' },
  json: { type: 'boolean', default: false }, push: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
} });
const include = o.drafts ? 'all' : 'live';
const save = (file: string, value: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };
const load = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const account = (): Account => {
  if (!existsSync(o.account)) throw new Error(`No snapshot at ${o.account}. Run "rehearsal pull" first, or pass --account.`);
  return load<Account>(o.account);
};

const client = () => {
  const key = process.env.KLAVIYO_API_KEY;
  if (!key) throw new Error('Set KLAVIYO_API_KEY to a private key.');
  return new Klaviyo(key);
};

async function fix(a: Account, rules: Rule[], options: { include: 'live' | 'all'; runs: number; seed: number }): Promise<number> {
  const { account: fixed, applied, report } = applyFixes(a, rules, options);
  const left = [...report.findings.map((f) => f.rule), ...report.unreachable.map((u) => u.rule)];
  applied.forEach((f, i) => console.log(`${i + 1}. ${f.change}`));
  console.log(applied.length ? `\nWith ${applied.length === 1 ? 'this change' : `these ${applied.length} changes`}, ${left.length ? 'still broken:' : 'every rule holds.'}` : left.length ? 'No change Rehearsal knows how to make would fix:' : 'Nothing is broken.');
  for (const r of left) console.log(`  ${describeRule(r, a)}`);
  if (o.push) {
    const k = client();
    for (const id of new Set(applied.map((f) => f.flow))) {
      const flow = fixed.flows.find((f) => f.id === id)!;
      const made = await k.createFlow(`${flow.name} (rehearsed)`, forCreate(flow.definition, 'draft'));
      console.log(`Saved draft: https://www.klaviyo.com/flow/${made.id}/edit`);
    }
  }
  return left.length ? 1 : 0;
}

async function main(): Promise<number> {
  if (o.help || !command) { console.log(HELP); return 0; }
  if (command === 'pull') {
    const a = await client().pull();
    save(o.account, a);
    console.log(`Saved ${a.flows.length} flows (${a.flows.filter((f) => f.status === 'live').length} live) from ${a.name} to ${o.account}.`);
    return 0;
  }
  if (command === 'rules') {
    const rules = suggestRules(account(), include);
    save(o.rules, rules);
    console.log(`Wrote ${rules.length} rules to ${o.rules}.`);
    return 0;
  }
  if (command === 'test' || command === 'fix') {
    const runs = Number(o.runs), seed = Number(o.seed);
    if (!Number.isInteger(runs) || runs < 1 || !Number.isInteger(seed)) throw new Error('--runs and --seed must be whole numbers.');
    const a = account();
    const rules = existsSync(o.rules) ? load<Rule[]>(o.rules) : suggestRules(a, include);
    if (command === 'fix') return fix(a, rules, { include, runs, seed });
    const report = search(a, rules, { include, runs, seed });
    console.log(o.json ? JSON.stringify(report, null, 2) : print(report, a));
    return report.findings.length || report.unreachable.length ? 1 : 0;
  }
  throw new Error(`Unknown command "${command}". Try --help.`);
}

main().then((code) => { process.exitCode = code; }, (e: unknown) => {
  console.error(e instanceof KlaviyoError || e instanceof Error ? e.message : e);
  process.exitCode = 2;
});
