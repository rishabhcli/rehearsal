import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFixes, checkFixes } from '../src/fix.ts';
import { suggestRules } from '../src/rules.ts';
import { search } from '../src/search.ts';
import { store } from '../fixtures/store.ts';

const rules = suggestRules(store);
const options = {};

test('the sample store: every planted flaw is found', () => {
  const report = search(store, rules, options);
  assert.deepEqual(report.findings.map((f) => f.rule.id).sort(), ['email-cap', 'quiet-browse', 'quiet-cart', 'receipt-t1']);
  assert.deepEqual(report.unreachable.map((u) => u.rule.id), ['reach-k1']);
});

test('a fix is reported as working only when a new search agrees', () => {
  const fixes = checkFixes(store, rules, search(store, rules, options), options);
  const by = (rule: string) => fixes.filter((f) => f.rule === rule);
  assert.ok(by('quiet-cart')[0]!.works);
  assert.ok(by('quiet-browse')[0]!.works);
  assert.ok(by('reach-k1')[0]!.works);
  assert.ok(by('receipt-t1')[0]!.works);
});

test('fixes do not change the account they were given', () => {
  const before = JSON.stringify(store);
  applyFixes(store, rules, { runs: 500 });
  assert.equal(JSON.stringify(store), before);
});

test('applying every fix leaves the store with nothing broken', () => {
  const { report, applied } = applyFixes(store, rules, options);
  assert.deepEqual(report.findings.map((f) => f.rule.id), []);
  assert.deepEqual(report.unreachable, []);
  assert.ok(applied.length >= 4);
});

test('the fixes hold for other seeds too, not only the one that found the flaws', () => {
  const { account: fixed } = applyFixes(store, rules, options);
  for (let seed = 2; seed <= 12; seed++) {
    const report = search(fixed, rules, { seed });
    assert.deepEqual([...report.findings.map((f) => f.violation.says), ...report.unreachable.map((u) => u.rule.id)], [], `seed ${seed}`);
  }
});
