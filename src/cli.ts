#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { Klaviyo, KlaviyoError } from './klaviyo.ts';
import { print } from './report.ts';
import { suggestRules, type Rule } from './rules.ts';
import { search } from './search.ts';
import type { Account } from './types.ts';

const HELP = `rehearsal: pre-launch tests for Klaviyo flows

  rehearsal pull                 save every flow definition to .rehearsal/account.json
  rehearsal test                 invent customers, look for one who breaks a rule
  rehearsal rules                write the suggested rules to rehearsal.json so they can be edited

  --account <file>   snapshot to use (default .rehearsal/account.json)
  --rules <file>     rules to use (default rehearsal.json, or suggested ones when it does not exist)
  --drafts           also run draft flows, to test them before they go live
  --runs <n>         customers to invent (default 5000)
  --seed <n>         repeat an earlier search (default 1)
  --json             print the full result as JSON

KLAVIYO_API_KEY needs read access to accounts, flows, lists, metrics and segments. Nothing is written to Klaviyo.
Exit code 1 means a rule was broken or a message cannot reach anyone.`;

const { values: o, positionals: [command] } = parseArgs({ allowPositionals: true, options: {
  account: { type: 'string', default: '.rehearsal/account.json' }, rules: { type: 'string', default: 'rehearsal.json' },
  drafts: { type: 'boolean', default: false }, runs: { type: 'string', default: '5000' }, seed: { type: 'string', default: '1' },
  json: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
} });
const include = o.drafts ? 'all' : 'live';
const save = (file: string, value: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };
const load = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const account = (): Account => {
  if (!existsSync(o.account)) throw new Error(`No snapshot at ${o.account}. Run "rehearsal pull" first, or pass --account.`);
  return load<Account>(o.account);
};

async function main(): Promise<number> {
  if (o.help || !command) { console.log(HELP); return 0; }
  if (command === 'pull') {
    const key = process.env.KLAVIYO_API_KEY;
    if (!key) throw new Error('Set KLAVIYO_API_KEY to a private key with read access.');
    const a = await new Klaviyo(key).pull();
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
  if (command === 'test') {
    const runs = Number(o.runs), seed = Number(o.seed);
    if (!Number.isInteger(runs) || runs < 1 || !Number.isInteger(seed)) throw new Error('--runs and --seed must be whole numbers.');
    const a = account();
    const report = search(a, existsSync(o.rules) ? load<Rule[]>(o.rules) : suggestRules(a, include), { include, runs, seed });
    console.log(o.json ? JSON.stringify(report, null, 2) : print(report, a));
    return report.findings.length || report.unreachable.length ? 1 : 0;
  }
  throw new Error(`Unknown command "${command}". Try --help.`);
}

main().then((code) => { process.exitCode = code; }, (e: unknown) => {
  console.error(e instanceof KlaviyoError || e instanceof Error ? e.message : e);
  process.exitCode = 2;
});
