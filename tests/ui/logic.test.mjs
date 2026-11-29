// Tests for ui/logic.js (no browser needed). Run: node --test tests/ui/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../../ui/logic.js');
const TODAY = '2026-11-30';

test('dates and money helpers', () => {
  assert.equal(L.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(L.advance('2026-11-30', 'fortnightly'), '2026-12-14');
  assert.equal(L.monthlyEquivalent(26, 'fortnightly'), 56.33);
  assert.equal(L.parseDate('2026-02-30'), null);
});

test('example data builds and summarises', () => {
  const s = L.exampleState(TODAY);
  assert.ok(s.transactions.length > 50);
  assert.ok(s.bills.length > 5);
  const sum = L.summary(s, TODAY);
  assert.ok(sum.moneyIn > 0 && sum.moneyOut > 0);
});

test('home loan projection pays off, and extra repayments pay it off sooner', () => {
  const loan = { balance: 500000, rate: 6, frequency: 'monthly', repayment: L.minRepayment(500000, 6, 25, 'monthly'), offset: 0, extra: 0, nextDue: TODAY };
  const base = L.projectLoan(loan, 0); const extra = L.projectLoan(loan, 500);
  assert.ok(base.paysOff && extra.paysOff);
  assert.ok(Math.abs(base.periods - 300) <= 1, 'about 25 years');
  assert.ok(extra.periods < base.periods && extra.totalInterest < base.totalInterest);
  assert.equal(L.projectLoan(Object.assign({}, loan, { repayment: 100 }), 0).paysOff, false);
});

test('super projection: example, edge cases, caps', () => {
  const s = L.exampleState(TODAY);
  const p = L.projectSuper(s.super, TODAY);
  assert.equal(p.years, 32);
  assert.ok(p.finalReal > 800000 && p.finalReal < 1100000, 'about $946k in today\'s dollars: ' + p.finalReal);
  const high = L.projectSuper(s.super, TODAY, { retDelta: 2 });
  assert.ok(high.final > p.final);
  const e = L.emptyState();
  assert.equal(L.projectSuper(e.super, TODAY), null);
  e.super.profile = { birthYear: 1980, retireAge: 67, balance: 0, salary: 400000, salarySacrifice: 0, afterTax: 0, feePct: 0, feeFixed: 0, insurance: 0, household: 'single' };
  const cap = L.superCapCheck(e.super);
  assert.equal(cap.employer, Math.round(270830 * 0.12 * 100) / 100, 'employer super stops at the maximum contribution base');
});

test('saved data is checked on load', () => {
  const s = L.exampleState(TODAY);
  s.loan.photo = 'javascript:alert(1)';
  s.super.overrides = { ret: 7, sg: 'abc', infl: 99 };
  s.rules = [{ id: 'a', pattern: '  COLES!! ', categoryId: 'groceries' }, { id: 'b', pattern: 'coles', categoryId: 'groceries' }, { id: 'c', pattern: 'x', categoryId: 'nope' }];
  const n = L.normaliseState(JSON.parse(JSON.stringify(s)));
  assert.equal(n.loan.photo, null);
  assert.deepEqual(n.super.overrides, { ret: 7 });
  assert.deepEqual(n.rules.map((r) => r.pattern), ['coles']);
  assert.throws(() => L.normaliseState(null));
  const old = L.normaliseState({ categories: [] });
  assert.deepEqual(old.rules, []);
  assert.equal(old.super.profile, null);
});

test('CSV parsing handles quotes, BOM, CRLF and separators', () => {
  assert.deepEqual(L.parseCSV('﻿a,"b, c","d ""e"""\r\n1,2,3\r\n'), [['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
  assert.deepEqual(L.parseCSV('x;y\n1;2'), [['x', 'y'], ['1', '2']]);
  assert.deepEqual(L.parseCSV('x\ty\n1\t2'), [['x', 'y'], ['1', '2']]);
  assert.deepEqual(L.parseCSV(''), []);
});

test('amounts and dates in bank formats', () => {
  assert.deepEqual(['$1,234.56', '(45.20)', '45.20 DR', '12.00 CR', '-13,99', '1.234,56', '+3.5', 'abc', '-'].map(L.parseAmount).map((x) => (Number.isNaN(x) ? 'NaN' : x)),
    [1234.56, -45.2, -45.2, 12, -13.99, 1234.56, 3.5, 'NaN', 'NaN']);
  assert.equal(L.parseBankDate('31/01/2026', 'dmy'), '2026-01-31');
  assert.equal(L.parseBankDate('01/31/2026', 'mdy'), '2026-01-31');
  assert.equal(L.parseBankDate('18 Nov 26', 'dmy'), '2026-11-18');
  assert.equal(L.parseBankDate('2026-02-30', 'dmy'), null);
});

const CBA = '12/11/2026,"-45.20","WOOLWORTHS 1234 SYDNEY NSW AUS Card xx1234","+1,234.56"\n13/11/2026,"+3,850.00","Salary BRIGHTWATER PTY LTD","+5,084.56"\n16/11/2026,"-38.50","UBER *EATS SYDNEY","+4,954.97"\n';
const WESTPAC = 'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance\n0320,21/11/2026,"DEBIT CARD PURCHASE CHEMIST WAREHOUSE 345",23.40,,4717.10\n0320,22/11/2026,"DEPOSIT ATO REFUND",,612.00,5329.10\n';

test('column detection for headerless and debit/credit files', () => {
  const a = L.guessMapping(L.parseCSV(CBA));
  assert.deepEqual([a.hasHeader, a.date, a.amount, a.desc, a.mode], [false, 0, 1, 2, 'single']);
  const w = L.guessMapping(L.parseCSV(WESTPAC));
  assert.deepEqual([w.hasHeader, w.date, w.desc, w.debit, w.credit, w.mode], [true, 1, 2, 3, 4, 'split']);
  const items = L.rowsToItems(L.parseCSV(WESTPAC), w).items;
  assert.deepEqual(items.map((i) => i.amount), [-23.4, 612]);
});

test('auto-categorising: rules, history, merchants, duplicates', () => {
  const s = L.exampleState(TODAY);
  const rows = L.parseCSV(CBA); const items = L.rowsToItems(rows, L.guessMapping(rows)).items;
  let prep = L.prepareImport(s, items);
  assert.deepEqual(prep.map((p) => p.categoryId), ['groceries', 'income', 'eating']);
  s.rules = [{ id: 'r', pattern: 'woolworths', categoryId: 'health' }];
  prep = L.prepareImport(s, items);
  assert.equal(prep[0].categoryId, 'health'); assert.equal(prep[0].source, 'rule');
  for (const p of prep) s.transactions.push({ id: 't' + p.key, date: p.date, description: p.description, amount: p.amount, categoryId: p.categoryId });
  prep = L.prepareImport(s, items);
  assert.ok(prep.every((p) => p.duplicate && !p.include), 'importing the same file again flags every row');
  assert.equal(L.rulePatternFor('UBER *EATS SYDNEY'), 'uber eats');
  assert.equal(L.rulePatternFor('COLES 0456 NEWTOWN'), 'coles');
});

test('chart data for every source', () => {
  const s = L.exampleState(TODAY);
  for (const src of Object.keys(L.CHART_SOURCES)) {
    const d = L.chartData(s, { source: src, months: 6 }, TODAY);
    assert.ok(d && Array.isArray(d.labels) && Array.isArray(d.series), src);
  }
});
