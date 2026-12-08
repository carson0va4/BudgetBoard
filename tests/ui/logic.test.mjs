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

// ---- 0.8.0: transfers, bill matching, saved layouts, regular payments, monthly summary, update check ----
function stateWithDates() {
  const s = L.exampleState(TODAY); s.isExample = false;
  const bill = (name) => s.bills.find((b) => b.name === name);
  return { s, bill };
}

test('transfers are left out of totals and spending', () => {
  const s = L.exampleState(TODAY);
  const all = s.transactions.filter((t) => t.date.startsWith('2026-11'));
  const tr = all.filter((t) => t.categoryId === 'transfer');
  assert.ok(tr.length >= 2, 'example data has transfers');
  const counted = L.totals(L.countable(s), '2026-11-01', '2026-11-30');
  const raw = L.totals(s.transactions, '2026-11-01', '2026-11-30');
  assert.equal(L.round2(raw.moneyOut - counted.moneyOut), L.round2(tr.filter((t) => t.amount < 0).reduce((a, t) => a - t.amount, 0)));
  assert.equal(L.spendByCategory(L.countable(s), '2026-11-01', '2026-11-30').transfer, undefined);
});

test('transfer detection: own accounts yes, paying someone no', () => {
  assert.equal(L.looksLikeTransfer('TRANSFER TO XX4421 NETBANK'), true);
  assert.equal(L.looksLikeTransfer('CREDIT CARD PAYMENT THANK YOU'), true);
  assert.equal(L.looksLikeTransfer('Transfer to Savings'), true);
  assert.equal(L.looksLikeTransfer('INTERNET TRANSFER TO J SMITH'), false);
  assert.equal(L.looksLikeTransfer('WOOLWORTHS 1234'), false);
  const { s } = stateWithDates();
  const prep = L.prepareImport(s, [
    { line: 1, date: '2026-12-01', description: 'CREDIT CARD PAYMENT', amount: -900 },
    { line: 2, date: '2026-12-02', description: 'PAYMENT RECEIVED - THANK YOU', amount: 900 },
    { line: 3, date: '2026-12-01', description: 'INTERNET TRANSFER TO J SMITH', amount: -50 },
  ]);
  assert.deepEqual(prep.map((p) => p.categoryId === 'transfer'), [true, true, false]);
});

test('imported payments mark bills and loan repayments paid', () => {
  const { s, bill } = stateWithDates();
  const inet = bill('Internet'); const due = inet.nextDue; const loanDue = s.loan.nextDue; const bal = s.loan.balance;
  const prep = L.prepareImport(s, [
    { line: 1, date: L.addDays(due, -2), description: 'AUSSIE BROADBAND 4431', amount: -85 },
    { line: 2, date: loanDue, description: 'HOME LOAN REPAYMENT', amount: -s.loan.repayment },
    { line: 3, date: due, description: 'BUNNINGS 552', amount: -85 },
  ]);
  assert.equal(prep[0].billId, inet.id, 'matched by category and amount');
  assert.equal(prep[1].loanPayment, true);
  assert.equal(prep[2].billId, undefined, 'a different shop in another category is not the bill');
  prep[2].include = false;
  const res = L.applyImport(s, prep, { today: TODAY, newId: (p) => p + Math.random().toString(36).slice(2, 8) });
  assert.deepEqual([res.added, res.billsPaid, res.loanPaid], [2, 1, 1]);
  assert.equal(inet.nextDue, L.advance(due, 'monthly'));
  assert.equal(s.loan.nextDue, L.advance(loanDue, s.loan.frequency));
  assert.ok(s.loan.balance < bal);
  assert.ok(s.transactions.some((t) => t.billId === inet.id && t.description === 'AUSSIE BROADBAND 4431'));
  // Unticking "mark paid" leaves the bill alone
  const { s: s2, bill: bill2 } = stateWithDates(); const d2 = bill2('Internet').nextDue;
  const p2 = L.prepareImport(s2, [{ line: 1, date: d2, description: 'AUSSIE BROADBAND', amount: -85 }]); p2[0].payBill = false;
  L.applyImport(s2, p2, {}); assert.equal(bill2('Internet').nextDue, d2);
});

test('CSV layouts are remembered by their headings', () => {
  const rows = L.parseCSV('Date,Amount,Description\n01/12/2026,-5.00,"COFFEE"\n');
  const map = L.guessMapping(rows); const sig = L.csvSignature(rows, map);
  assert.equal(sig, 'h:date|amount|description');
  const { s } = stateWithDates();
  L.applyImport(s, [], { layout: { signature: sig, name: 'My bank', map: Object.assign({}, map, { order: 'mdy' }) }, today: TODAY });
  const p = L.findProfile(s, sig);
  assert.equal(p.name, 'My bank'); assert.equal(p.map.order, 'mdy');
  const headerless = L.parseCSV('01/12/2026,-5.00,COFFEE,100.00\n02/12/2026,-6.00,TEA,94.00\n');
  assert.equal(L.csvSignature(headerless, L.guessMapping(headerless)), 'n:4:DNTN');
  const n = L.normaliseState(JSON.parse(JSON.stringify(s)));
  assert.equal(n.importProfiles.length, 1);
  assert.equal(L.normaliseState({ importProfiles: [{ id: 'x', signature: 's', map: { date: 'evil', mode: 'bad' } }] }).importProfiles[0].map.mode, 'single');
});

test('regular payments that are not bills are found, and can be dismissed', () => {
  const s = L.exampleState(TODAY);
  const found = L.findRecurring(s, TODAY);
  assert.deepEqual(found.map((r) => [r.name, r.frequency, r.amount]), [['Spotify', 'monthly', 13.99]]);
  assert.ok(found[0].nextDue >= TODAY);
  s.dismissed.recurring.push(found[0].key);
  assert.equal(L.findRecurring(s, TODAY).length, 0);
});

test('monthly summary adds up', () => {
  const s = L.exampleState(TODAY);
  const m = L.monthlySummary(s, '2026-11', TODAY);
  const t = L.totals(L.countable(s), '2026-11-01', '2026-11-30');
  assert.deepEqual(m.totals, t);
  assert.equal(L.round2(m.categories.reduce((a, c) => a + c.now, 0)), t.moneyOut);
  assert.ok(m.billsPaid.length > 0 && m.loan.count === 2 && m.transfers.count === 1);
  assert.ok(m.largest.length === 5 && m.largest[0].amount <= m.largest[4].amount);
  assert.ok(L.monthsWithData(s).includes('2026-11'));
  const d = L.chartData(s, { source: 'monthCompare', month: '2026-11' }, TODAY);
  assert.equal(d.series.length, 2);
});

test('version comparison for the update check', () => {
  assert.equal(L.compareVersions('v0.8.0', '0.7.2'), 1);
  assert.equal(L.compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(L.compareVersions('v0.8.0', '0.8.0'), 0);
  assert.equal(L.compareVersions('0.7.2', '0.8.0'), -1);
});

test('older saved data gains a Transfers category', () => {
  const old = L.normaliseState({ categories: [{ id: 'groceries', name: 'Groceries', kind: 'spend' }] });
  assert.ok(old.categories.some((c) => c.kind === 'transfer'));
  assert.deepEqual(old.dismissed, { recurring: [] });
});

test('transfers to your own name are spotted, payments to other people are not', () => {
  const st = L.emptyState(); st.transactions = [];
  const items = [
    { line: 1, date: '2026-12-02', description: 'Transfer to Timothy Carson NetBank Initial Transfer', amount: -10 },
    { line: 2, date: '2026-11-20', description: 'Transfer to Timothy Carson CommBank app', amount: -500 },
    { line: 3, date: '2026-11-21', description: 'Transfer from Timothy Carson NetBank', amount: 200 },
    { line: 4, date: '2026-11-22', description: 'Transfer to J Smith CommBank app Rent', amount: -300 },
    { line: 5, date: '2026-12-01', description: 'Performance Automobiles', amount: -1108.66 },
  ];
  const rows = L.prepareImport(st, items);
  assert.deepEqual(rows.map((r) => r.categoryId), ['transfer', 'transfer', 'transfer', null, 'transport']);
});

test('a name you already filed under Transfers counts as yours on the next import', () => {
  const st = L.emptyState();
  st.transactions = [{ id: 't1', date: '2026-10-01', description: 'Transfer to Jane Citizen', amount: -50, categoryId: 'transfer' }];
  const rows = L.prepareImport(st, [{ line: 1, date: '2026-12-01', description: 'Transfer to Jane Citizen CommBank app', amount: -80 }]);
  assert.equal(rows[0].categoryId, 'transfer');
});

test('words match from the start of a word, not the middle', () => {
  const st = L.exampleState('2026-12-03');
  const r = L.prepareImport(st, [{ line: 1, date: '2026-12-01', description: 'Performance Automobiles', amount: -1108.66 }]);
  assert.equal(r[0].categoryId, 'transport');
});

test('overview periods: week, fortnight, month and year bounds and scaled amounts', () => {
  assert.deepEqual(L.periodBounds('2026-12-03', 'week'), { from: '2026-11-30', to: '2026-12-06', label: '30 Nov – 6 Dec 2026' });
  const f1 = L.periodBounds('2026-12-03', 'fortnight'), f2 = L.periodBounds('2026-12-10', 'fortnight'), f3 = L.periodBounds('2026-12-14', 'fortnight');
  assert.equal(f1.from, f2.from); assert.equal(f3.from, '2026-12-14'); assert.equal(f1.to, '2026-12-13');
  assert.equal(L.periodBounds('2026-12-03', 'year').from, '2026-01-01');
  assert.equal(L.perPeriod(1300, 'week'), 300); assert.equal(L.perPeriod(1000, 'year'), 12000);
  const s = L.summary(L.exampleState('2026-12-03'), '2026-12-03', 'year');
  assert.equal(s.period, 'year'); assert.ok(s.moneyIn > 0);
  assert.equal(L.normaliseState({ settings: { overviewPeriod: 'nope' } }).settings.overviewPeriod, 'month');
});

test('clicking a chart bar finds the same transactions the bar adds up', () => {
  const st = L.exampleState('2026-12-03'); const tIds = L.transferIds(st);
  for (const source of ['cashflow', 'byCategory', 'categoryTrend', 'monthCompare']) {
    const d = L.chartData(st, { source, months: 6, month: '2026-11' }, '2026-12-03');
    d.series.forEach((ser, si) => ser.values.forEach((v, i) => {
      if (!v || ser.slot === -1 && source !== 'monthCompare') return;
      const g = d.drill(si, i);
      const sum = st.transactions.filter((t) => t.date >= g.from && t.date <= g.to && (g.dir !== 'out' || t.amount < 0) && (g.dir !== 'in' || t.amount >= 0) && !tIds.has(t.categoryId)
        && (!g.catIds || g.catIds.includes(t.categoryId) || (!t.categoryId && g.catIds.some((x) => x == null || x === 'none' || x === 'null' || x === 'undefined')))).reduce((a, t) => a + Math.abs(t.amount), 0);
      assert.equal(Math.round(sum * 100) / 100, v, source + ' ' + ser.name + ' ' + d.labels[i]);
    }));
  }
});

test('bank switch: checklist built from payments, ticked off by imports from the new bank', () => {
  const st = L.exampleState('2026-12-03');
  st.switch = L.startSwitch(st, { today: '2026-12-03', oldName: 'CommBank', newName: 'ING' });
  const names = st.switch.items.map((i) => i.dir + ':' + i.name);
  assert.ok(names.includes('in:Salary')); assert.ok(names.some((n) => n.startsWith('out:Home loan')));
  let p = L.switchProgress(st); assert.equal(p.done, 0); assert.equal(p.acct, null);
  // an import from an old layout doesn't tick anything
  L.applyImport(st, [{ include: true, date: '2026-12-04', description: 'Salary — Brightwater Pty Ltd', amount: 3850, categoryId: 'income' }], { layout: { signature: 'old', name: 'CommBank', map: { date: 0 } }, today: '2026-12-04' });
  st.switch.knownAccts.push(st.importProfiles.find((x) => x.signature === 'old').id);
  p = L.switchProgress(st); assert.equal(p.done, 0); assert.equal(p.rows.find((r) => r.item.name === 'Salary').onOld, '2026-12-04');
  // the first new layout is the new bank
  L.applyImport(st, [{ include: true, date: '2026-12-18', description: 'Salary — Brightwater Pty Ltd', amount: 3850, categoryId: 'income' }], { layout: { signature: 'ing', name: 'ING', map: { date: 0 } }, today: '2026-12-18' });
  p = L.switchProgress(st); const sal = p.rows.find((r) => r.item.name === 'Salary');
  assert.equal(sal.onNew, '2026-12-18'); assert.equal(sal.status, 'done'); assert.ok(sal.auto);
  // your own choice wins, and survives saving
  st.switch.status[sal.item.id] = 'todo';
  const back = L.normaliseState(JSON.parse(JSON.stringify(st)));
  assert.equal(L.switchProgress(back).rows.find((r) => r.item.name === 'Salary').status, 'todo');
  assert.ok(back.transactions.some((t) => t.acct));
  assert.equal(L.normaliseState({ switch: { started: 'nope' } }).switch, null);
});

test('regular money coming in is found, transfers are not', () => {
  const st = L.exampleState('2026-12-03');
  const found = L.findRecurring(st, '2026-12-03', { income: true });
  assert.ok(found.some((r) => r.name === 'Salary' && r.frequency === 'fortnightly'));
  assert.ok(!found.some((r) => /transfer/i.test(r.name)));
});

test('bank switch: joint accounts tick per-person jobs for each holder', () => {
  const st = L.exampleState('2026-12-03');
  st.switch = L.startSwitch(st, { today: '2026-12-03', people: ['Tim', 'Sam'] });
  const view = (id) => L.switchProgress(st).tasks.find((t) => t.id === id);
  assert.deepEqual(view('pay').parts.map((p) => p.name), ['Tim', 'Sam']);
  assert.equal(view('bpay').parts.length, 0);
  st.switch.tasks['pay:0'] = 'done';
  assert.equal(view('pay').status, 'todo'); assert.ok(view('pay').started);
  st.switch.tasks['pay:1'] = 'na';
  assert.equal(view('pay').status, 'done');
  const back = L.normaliseState(JSON.parse(JSON.stringify(st)));
  assert.deepEqual(back.switch.people, ['Tim', 'Sam']); assert.equal(back.switch.tasks['pay:1'], 'na');
  st.switch.people = [];
  assert.equal(view('pay').parts.length, 0); assert.equal(view('pay').status, 'done');
  assert.match(view('pay').text, /your employer /);
});

test('subcategories roll up into their main category', () => {
  const st = L.exampleState('2026-11-20');
  st.categories.push({ id: 'alcohol', name: 'Alcohol', kind: 'spend', limit: 100, parentId: 'groceries', slot: 9 });
  const t = st.transactions.find((x) => x.categoryId === 'groceries' && x.date >= '2026-11-01'); t.categoryId = 'alcohol';
  const s = L.normaliseState(JSON.parse(JSON.stringify(st)));
  const a = s.categories.find((c) => c.id === 'alcohol'); const g = s.categories.find((c) => c.id === 'groceries');
  assert.equal(a.parentId, 'groceries'); assert.equal(a.slot, g.slot);
  const own = L.spendByCategory(L.countable(s), '2026-11-01', '2026-11-30'); const up = L.spendByCategory(L.countable(s), '2026-11-01', '2026-11-30', s);
  assert.equal(up.groceries, L.round2(own.groceries + own.alcohol)); assert.equal(up.alcohol, undefined);
  const d = L.chartData(s, { source: 'byCategory', months: 1 }, '2026-11-20');
  assert.ok(!d.labels.includes('Alcohol')); assert.deepEqual(d.drill(0, d.labels.indexOf('Groceries')).catIds.sort(), ['alcohol', 'groceries']);
  assert.equal(L.budgetTotal(s), L.budgetTotal(L.exampleState('2026-11-20'))); // parent's budget already covers Alcohol
  const bad = L.normaliseState({ categories: [{ id: 'a', name: 'A', kind: 'spend', parentId: 'b' }, { id: 'b', name: 'B', kind: 'spend', parentId: 'a' }, { id: 'c', name: 'C', kind: 'income', parentId: 'a' }, { id: 'd', name: 'D', kind: 'spend', parentId: 'b' }] });
  const pid = (id) => bad.categories.find((c) => c.id === id).parentId || null;
  assert.equal(pid('a'), null); assert.equal(pid('b'), 'a'); assert.equal(pid('c'), null); assert.equal(pid('d'), null);
});

test('make a bill from a transaction, and it joins the switching checklist', () => {
  const st = L.emptyState(); st.transactions = [];
  for (let i = 0; i < 6; i++) st.transactions.push({ id: 't' + i, date: L.addDays('2026-10-22', i * 7), description: 'Zap Fitness (Kingston)', amount: -10.99, categoryId: 'health' });
  const pr = L.billPresetFor(st, st.transactions[5], '2026-12-07');
  assert.equal(pr.name, 'Zap Fitness'); assert.equal(pr.frequency, 'weekly'); assert.equal(pr.amount, 10.99);
  assert.equal(pr.nextDue, '2026-12-10'); assert.equal(pr.txIds.length, 6); assert.equal(pr.categoryId, 'health');
  st.switch = L.startSwitch(st, { today: '2026-12-07' });
  const was = st.switch.items.find((i) => i.key === pr.key); assert.ok(was); st.switch.status[was.id] = 'done';
  st.bills.push({ id: 'bzap', name: 'Zap Fitness', amount: 10.99, frequency: 'weekly', nextDue: pr.nextDue, categoryId: 'health', autopay: true });
  for (const t of st.transactions) t.billId = 'bzap';
  assert.ok(L.switchAddBill(st, 'bzap'));
  assert.equal(st.switch.items.filter((i) => i.key === pr.key).length, 1);
  const item = st.switch.items.find((i) => i.billId === 'bzap'); assert.equal(st.switch.status[item.id], 'done');
  assert.ok(!L.switchAddBill(st, 'bzap')); // only once
  assert.equal(L.billPresetFor(st, { id: 'x', date: '2026-12-01', description: 'UGG Australian Collection', amount: -200 }, '2026-12-07').frequency, 'monthly');
});

test('rules: the longest matching rule decides, and applying a rule updates existing transactions', () => {
  const st = L.emptyState(); st.transactions = [
    { id: 'a', date: '2026-08-03', description: 'Body Fit Training', amount: -131, categoryId: 'health' },
    { id: 'b', date: '2026-09-03', description: 'Body Fit Training', amount: -131, categoryId: 'health' },
    { id: 'c', date: '2026-10-10', description: 'The Body Shop Hobart', amount: -45, categoryId: 'health' },
    { id: 'd', date: '2026-10-11', description: 'Body Fit Training', amount: -131, categoryId: null, loan: true },
  ];
  st.rules = [{ id: 'r1', pattern: 'body', categoryId: 'health' }, { id: 'r2', pattern: 'body fit', categoryId: 'eating' }];
  assert.equal(L.ruleFor(st, 'Body Fit Training').id, 'r2'); assert.equal(L.ruleFor(st, 'The Body Shop').id, 'r1'); assert.equal(L.ruleFor(st, 'Woolworths'), null);
  assert.equal(L.applyRules(st, 'r2'), 2);
  assert.deepEqual(st.transactions.map((t) => t.categoryId), ['eating', 'eating', 'health', null]);
  st.transactions[0].categoryId = 'transport';
  assert.equal(L.applyRules(st), 1); assert.equal(st.transactions[0].categoryId, 'eating');
});

test('bills: how it is paid, old data, and switching advice per method', () => {
  const st = L.normaliseState({ bills: [{ id: 'a', name: 'Internet', amount: 85, frequency: 'monthly', autopay: true }, { id: 'b', name: 'Water', amount: 99, frequency: 'quarterly' },
    { id: 'c', name: 'Netflix', amount: 22.99, frequency: 'monthly', method: 'card' }, { id: 'd', name: 'Rates', amount: 485, frequency: 'quarterly', method: 'bogus', autopay: false }] });
  assert.deepEqual(st.bills.map((b) => b.method), ['dd', 'manual', 'card', 'manual']);
  assert.deepEqual(st.bills.map((b) => b.autopay), [true, false, true, false]);
  st.switch = L.startSwitch(st, { today: '2026-12-07' });
  const hint = (id) => L.switchProgress(st).rows.find((r) => r.item.billId === id).item.hint.kind;
  assert.equal(hint('a'), 'dd'); assert.equal(hint('c'), 'card');
  st.bills.find((b) => b.id === 'd').method = 'bpay';
  assert.equal(hint('d'), 'bpay'); // follows the bill as it changes
  const t = { id: 'x', date: '2026-12-01', description: 'Netflix.com Melbourne AU Card xx1234', amount: -22.99 };
  assert.equal(L.billPresetFor(L.emptyState(), t, '2026-12-07').method, 'card');
});

test('bills month calendar: weeks, paid and due bills, paydays and totals', () => {
  const st = L.exampleState('2026-12-07');
  const c = L.monthCalendar(st, '2026-12', '2026-12-07');
  assert.equal(c.label, 'December 2026');
  assert.equal(c.weeks[0].days[0].date, '2026-11-30'); assert.equal(c.weeks.every((w) => w.days.length === 7), true);
  const all = c.weeks.flatMap((w) => w.days);
  assert.ok(all.find((d) => d.date === '2026-12-07').isToday);
  const items = all.filter((d) => d.inMonth).flatMap((d) => d.items);
  assert.ok(items.some((i) => i.kind === 'pay')); assert.ok(items.some((i) => i.paid && i.kind !== 'pay')); assert.ok(items.some((i) => !i.paid && i.kind === 'bill'));
  const out = L.round2(items.filter((i) => i.kind !== 'pay').reduce((a, i) => a + i.amount, 0));
  assert.equal(out, c.out);
  for (const w of c.weeks) assert.equal(w.out, L.round2(w.days.flatMap((d) => d.items).filter((i) => i.kind !== 'pay').reduce((a, i) => a + i.amount, 0)));
  // a future month only has due items and expected paydays
  const f = L.monthCalendar(st, '2027-03', '2026-12-07');
  assert.ok(f.weeks.flatMap((w) => w.days).flatMap((d) => d.items).every((i) => !i.paid));
  assert.equal(L.normaliseState({ settings: { billView: 'month' } }).settings.billView, 'month');
  assert.equal(L.normaliseState({ settings: { billView: 'x' } }).settings.billView, 'list');
});

test('dashboard layouts are cleaned when loaded', () => {
  const l = L.normaliseLayouts({ overview: [{ id: 'bills', w: 12, h: 10 }, { id: 'bills', w: 3 }, { id: 'chart:c1', w: 5, h: 2, hidden: 1 }, { id: 'BAD id', w: 6 }, { id: 'loan', w: 4, h: 99 }], other: [{ id: 'x' }] });
  assert.deepEqual(l, { overview: [{ id: 'bills', w: 12, h: 10, hidden: false }, { id: 'chart:c1', w: 6, h: 0, hidden: true }, { id: 'loan', w: 4, h: 0, hidden: false }] });
  assert.deepEqual(L.normaliseState({}).settings.layouts, {});
  assert.deepEqual(L.normaliseState({ settings: { layouts: l } }).settings.layouts, l);
});

test('removing a home loan repayment puts the principal back, and the due date if it was the latest', () => {
  const st = L.exampleState('2026-12-07');
  const loanTx = st.transactions.filter((t) => t.loan).sort((a, b) => (a.date < b.date ? -1 : 1));
  const latest = loanTx[loanTx.length - 1], oldest = loanTx[0];
  const bal = st.loan.balance, next = st.loan.nextDue;
  let r = L.removeRepayment(st, latest.id);
  assert.equal(st.loan.balance, L.round2(bal + latest.loan.principal)); assert.equal(st.loan.nextDue, L.stepBack(next, st.loan.frequency)); assert.equal(r.nextDue, st.loan.nextDue);
  const next2 = st.loan.nextDue;
  r = L.removeRepayment(st, oldest.id);
  assert.equal(r.nextDue, null); assert.equal(st.loan.nextDue, next2);
  assert.ok(!st.transactions.some((t) => t.id === latest.id || t.id === oldest.id));
  assert.equal(L.removeRepayment(st, st.transactions.find((t) => !t.loan).id), null);
  assert.equal(L.stepBack('2026-03-31', 'monthly'), '2026-02-28');
});

test('broad rules: finds rules catching shops in other categories and suggests a tighter pattern', () => {
  const s = L.emptyState();
  s.categories.push({ id: 'beauty', name: 'Beauty', kind: 'spend', limit: 0, slot: 7 });
  s.rules = [{ id: 'r1', pattern: 'body', categoryId: 'health' }, { id: 'r2', pattern: 'coles', categoryId: 'groceries' }, { id: 'r3', pattern: 'kmart', categoryId: 'eating' }];
  const tx = (id, description, categoryId) => ({ id, date: '2026-11-20', description, amount: -20, categoryId });
  s.transactions = [
    tx('a', 'BODY FIT TRAINING HOBART', 'health'), tx('b', 'BODY FIT TRAINING HOBART', 'health'),
    tx('c', 'THE BODY SHOP HOBART', 'beauty'), tx('d', 'BODYCARE MASSAGE', 'health'),
    tx('e', 'COLES 0123 KINGSTON', 'groceries'),
    tx('f', 'KMART 1234 HOBART', 'groceries'), tx('g', 'KMART 9999 GLENORCHY', 'groceries'),
  ];
  const b = L.broadRules(s);
  assert.deepEqual(b.map((x) => x.rule.pattern), ['kmart', 'body']);
  const body = b.find((x) => x.rule.pattern === 'body');
  assert.equal(body.matched, 3); // "bodycare" isn't a word match for "body"
  assert.equal(body.on[0].key, 'body fit training hobart'.split(' ').slice(0, 3).join(' '));
  assert.equal(body.off[0].categoryId, 'beauty');
  assert.equal(body.pattern, 'body fit');
  assert.equal(body.categoryId, null);
  const kmart = b.find((x) => x.rule.pattern === 'kmart');
  assert.equal(kmart.pattern, null); // nothing it catches is in Eating out…
  assert.equal(kmart.categoryId, 'groceries'); // …so suggest the category they're all in
  // Kept rules are left out until their pattern changes; `keep` survives loading only if it still matches.
  s.rules[0].keep = 'body';
  assert.deepEqual(L.broadRules(s).map((x) => x.rule.pattern), ['kmart']);
  const back = L.normaliseState(JSON.parse(JSON.stringify(s)));
  assert.equal(back.rules.find((r) => r.id === 'r1').keep, 'body');
  assert.equal(back.rules.find((r) => r.id === 'r2').keep, undefined);
  s.rules[0].pattern = 'bod'; s.rules[0].keep = 'body';
  assert.equal(L.normaliseState(JSON.parse(JSON.stringify(s))).rules.find((r) => r.id === 'r1').keep, undefined);
});

test('charts can split subcategories out of their main category', () => {
  const s = L.emptyState();
  s.categories.push({ id: 'alcohol', name: 'Alcohol', kind: 'spend', limit: 0, slot: s.categories.find((c) => c.id === 'groceries').slot, parentId: 'groceries' });
  s.categories.push({ id: 'pet', name: 'Pet food', kind: 'spend', limit: 0, slot: s.categories.find((c) => c.id === 'groceries').slot, parentId: 'groceries' });
  const tx = (id, amount, categoryId) => ({ id, date: '2026-11-10', description: 'x ' + id, amount, categoryId });
  s.transactions = [tx('a', -100, 'groceries'), tx('b', -60, 'alcohol'), tx('c', -10, 'pet'), tx('d', -120, 'eating')];
  const whole = L.chartData(s, { source: 'byCategory', type: 'hbar', months: 1 }, TODAY);
  assert.deepEqual(whole.labels, ['Groceries', 'Eating out']);
  assert.deepEqual(whole.series[0].values, [170, 120]);
  const split = L.chartData(s, { source: 'byCategory', type: 'hbar', months: 1, subs: true }, TODAY);
  assert.deepEqual(split.labels, ['Groceries', 'Groceries › Alcohol', 'Groceries › Pet food', 'Eating out']);
  assert.deepEqual(split.series[0].values, [100, 60, 10, 120]);
  assert.deepEqual(split.perPointShade, [0, 1, 2, 0]);
  assert.deepEqual(split.drill(0, 1).catIds, ['alcohol']);
  assert.deepEqual(split.drill(0, 0).catIds, ['groceries']); // the main category's own spending only
  const trend = L.chartData(s, { source: 'categoryTrend', type: 'line', months: 1, subs: true }, TODAY);
  assert.deepEqual(trend.series.map((x) => x.name), ['Groceries', 'Groceries › Alcohol', 'Groceries › Pet food', 'Eating out']);
  // A family with spending only in a subcategory: the subcategory is drawn a step lighter.
  s.transactions = [tx('b', -60, 'alcohol')];
  assert.deepEqual(L.chartData(s, { source: 'byCategory', type: 'hbar', months: 1, subs: true }, TODAY).perPointShade, [1]);
  // `subs` is kept only for charts that support it.
  s.charts = [{ id: 'c1', source: 'byCategory', type: 'hbar', months: 1, subs: true }, { id: 'c2', source: 'cashflow', type: 'bar', months: 6, subs: true }];
  const n = L.normaliseState(JSON.parse(JSON.stringify(s)));
  assert.equal(n.charts[0].subs, true); assert.equal(n.charts[1].subs, false);
});

test('editing a bill updates its switching checklist item, keeping ticks', () => {
  const s = L.emptyState();
  s.bills = [{ id: 'kip', name: 'Kip', amount: 125, frequency: 'weekly', nextDue: '2026-12-13', categoryId: 'pet', method: 'card' }];
  s.switch = L.startSwitch(s, { today: '2026-12-07' });
  const it = s.switch.items.find((i) => i.billId === 'kip');
  s.switch.status[it.id] = 'done';
  s.bills[0].amount = 65; s.bills[0].name = 'Kip walks'; s.bills[0].method = 'dd';
  assert.equal(L.syncSwitchItems(s), 1);
  assert.equal(it.amount, 65); assert.equal(it.name, 'Kip walks'); assert.equal(it.hint.kind, 'dd');
  assert.equal(s.switch.status[it.id], 'done');
  assert.equal(L.syncSwitchItems(s), 0);
  // Data saved by older versions is put right when it loads.
  it.amount = 125;
  const back = L.normaliseState(JSON.parse(JSON.stringify(s)));
  assert.equal(back.switch.items.find((i) => i.billId === 'kip').amount, 65);
});

test('loading keeps up to 50,000 transactions, and the newest if there are more', () => {
  const s = L.emptyState();
  const mk = (i, date) => ({ id: 't' + i, date, description: 'Shop ' + i, amount: -1, categoryId: null });
  s.transactions = Array.from({ length: 6000 }, (_, i) => mk(i, '2020-01-01'));
  assert.equal(L.normaliseState(JSON.parse(JSON.stringify(s))).transactions.length, 6000);
  s.transactions = Array.from({ length: 50001 }, (_, i) => mk(i, i === 0 ? '2026-12-01' : '2020-01-01')).reverse(); // newest last in the file
  const n = L.normaliseState(JSON.parse(JSON.stringify(s)));
  assert.equal(n.transactions.length, 50000);
  assert.ok(n.transactions.some((t) => t.id === 't0'));
});

test('shops: grouped by name, rules that start the name win, totals net of refunds', () => {
  const s = L.emptyState();
  s.rules = [{ id: 'r1', pattern: 'body fit', categoryId: 'health' }, { id: 'r2', pattern: 'kingston', categoryId: 'groceries' }];
  const tx = (id, date, description, amount, categoryId) => ({ id, date, description, amount, categoryId });
  s.transactions = [
    tx('a', '2026-12-01', 'UBER *EATS PENDING', -30, 'eating'), tx('b', '2026-12-05', 'Uber Eats Sydney AU', -25.5, 'eating'),
    tx('c', '2026-12-06', 'UBER *TRIP HELP.UBER.COM', -18, 'transport'), tx('d', '2026-12-02', 'WOOLWORTHS 3341 KINGSTON', -120, 'groceries'),
    tx('e', '2026-12-03', 'Woolworths Metro Hobart', -40, 'groceries'), tx('f', '2026-12-04', 'WOOLWORTHS 3341 KINGSTON', 15, 'groceries'),
    tx('g', '2026-12-04', 'Body Fit Training', -131, 'health'), tx('h', '2026-12-04', 'SALARY ACME', 3000, 'income'),
    tx('i', '2026-11-20', 'UBER *EATS PENDING', -99, 'eating'), tx('j', '2026-12-04', 'Home loan repayment', -2000, 'loan'),
  ];
  s.transactions[9].loan = { principal: 700, interest: 1300 };
  assert.equal(L.shopKey(s, 'BUNNINGS KINGSTON'), 'bunnings'); // a place rule doesn't name the shop
  assert.equal(L.shopKey(s, 'SQ *SALAMANCA MARKET'), 'salamanca');
  const t = L.shopTotals(s, '2026-12-01', '2026-12-31');
  assert.deepEqual(t.map((x) => [x.name, x.total, x.count]), [['Woolworths', 145, 2], ['Body Fit', 131, 1], ['Uber Eats', 55.5, 2], ['Uber Trip', 18, 1]]);
  assert.equal(t[0].categoryId, 'groceries');
  // Transfers between your own accounts aren't spending.
  s.transactions.push(tx('k', '2026-12-04', 'Transfer to savings', -500, 'transfer'));
  assert.ok(!L.shopTotals(s, '2026-12-01', '2026-12-31').some((x) => x.total === 500));
  // The chart: top shops by spending, clicking one shows its transactions.
  const c = L.chartData(s, { source: 'byShop', type: 'hbar', months: 1 }, '2026-12-08');
  assert.deepEqual(c.labels, ['Woolworths', 'Body Fit', 'Uber Eats', 'Uber Trip']);
  assert.equal(c.drill(0, 2).shop, 'uber eats');
});

test('period totals for a set of transactions: week, fortnight, month, year and a monthly average', () => {
  const tx = (date, amount) => ({ id: date + amount, date, description: 'UBER *EATS', amount, categoryId: 'eating' });
  const rows = [tx('2026-12-08', -20), tx('2026-12-02', -30), tx('2026-11-20', -50), tx('2026-06-01', -100), tx('2026-12-07', 5), tx('2025-12-20', -400)];
  const p = L.periodTotals(rows, '2026-12-08'); // Tuesday 8 Dec 2026
  assert.equal(p.week.out, 20); assert.equal(p.week.in, 5); assert.equal(p.week.from, '2026-12-07');
  assert.equal(p.month.out, 50); assert.equal(p.year.out, 200);
  assert.equal(p.avg.months, 12); assert.equal(p.avg.out, round2((20 + 30 + 50 + 100 + 400) / 12));
  assert.equal(L.periodTotals([], '2026-12-08').avg, null);
  function round2(n) { return Math.round(n * 100) / 100; }
});
