/* ===== Budget Board: pure logic (no DOM). Node can require this block for tests. ===== */
const BudgetLogic = (() => {
  // ---- Tweakable constants ----
  const UPCOMING_DAYS = 30;          // how far ahead the bills widget looks
  const SOON_DAYS = 14;              // "due soon" window for the summary tile
  const BUDGET_WARN = 0.9;           // spend/limit ratio that shows "Close to limit"
  const LOAN_MAX_YEARS = 40;         // forecast stops here if a loan never pays off
  const SHOP_CHART_TOP = 10;         // shops named in the Spending by shop chart; the rest are added up
  const MAX_TRANSACTIONS = 50000;    // storage ceiling (about 7 MB of data); the newest are kept if it's ever reached
  const SLOTS = 8;                   // categorical colour slots (9th+ folds into "Other")
  const PHOTO_MAX_CHARS = 3000000;   // largest house photo kept in the data (about 2 MB of image)

  const FREQS = {
    weekly: { label: 'Weekly', perYear: 52 },
    fortnightly: { label: 'Fortnightly', perYear: 26 },
    monthly: { label: 'Monthly', perYear: 12 },
    quarterly: { label: 'Quarterly', perYear: 4 },
    yearly: { label: 'Yearly', perYear: 1 },
    once: { label: 'One-off', perYear: 0 },
  };
  const LOAN_FREQS = ['weekly', 'fortnightly', 'monthly'];
  // How a bill is paid. Direct debit and card come out by themselves ("paid automatically").
  const PAY_METHODS = {
    dd: { label: 'Direct debit', short: 'Direct debit', auto: true },
    card: { label: 'Card (charged automatically)', short: 'Card', auto: true },
    bpay: { label: 'BPAY', short: 'BPAY', auto: false },
    transfer: { label: 'Bank transfer', short: 'Transfer', auto: false },
    manual: { label: 'I pay it myself', short: '', auto: false },
  };
  const billMethod = (b) => (b && PAY_METHODS[b.method] ? b.method : b && b.autopay ? 'dd' : 'manual');
  // What to do with a bill when you switch banks, by how it's paid.
  const METHOD_HINTS = {
    dd: 'Direct debit · should be on the 13-month list; switch it, or give them your new account details',
    card: 'Card · give them your new card (not covered by the switching service)',
    bpay: 'BPAY · add the biller in your new bank’s app',
    transfer: 'Transfer · set it up again in your new bank’s app',
  };

  // ---- Dates (ISO yyyy-mm-dd, local time) ----
  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getMonth() !== +m[2] - 1) return null;
    return d;
  }
  const pad = (n) => String(n).padStart(2, '0');
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return iso(d); }
  function addMonths(s, n) {
    const d = parseDate(s); const day = d.getDate();
    const t = new Date(d.getFullYear(), d.getMonth() + n, 1);
    const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    t.setDate(Math.min(day, last)); return iso(t);
  }
  // One period earlier: the opposite of advance().
  function stepBack(s, freq) {
    switch (freq) {
      case 'weekly': return addDays(s, -7);
      case 'fortnightly': return addDays(s, -14);
      case 'monthly': return addMonths(s, -1);
      case 'quarterly': return addMonths(s, -3);
      case 'yearly': return addMonths(s, -12);
      default: return s;
    }
  }
  // Takes a recorded home loan repayment back out: its principal goes back on the balance and, if it was the
  // latest one, the next due date moves back the period that recording it moved forward. Returns what changed.
  function removeRepayment(state, txId) {
    const t = state.transactions.find((x) => x.id === txId); if (!t || !t.loan) return null;
    const latest = !state.transactions.some((x) => x.loan && x.id !== t.id && (x.date > t.date || (x.date === t.date && state.transactions.indexOf(x) > state.transactions.indexOf(t))));
    let nextDue = null;
    if (state.loan) {
      state.loan.balance = round2(state.loan.balance + (Number(t.loan.principal) || 0));
      if (latest && parseDate(state.loan.nextDue)) { const back = stepBack(state.loan.nextDue, state.loan.frequency); if (back >= t.date) { state.loan.nextDue = back; nextDue = back; } }
    }
    state.transactions = state.transactions.filter((x) => x.id !== txId);
    return { principal: round2(Number(t.loan.principal) || 0), nextDue };
  }
  function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
  function advance(s, freq) {
    switch (freq) {
      case 'weekly': return addDays(s, 7);
      case 'fortnightly': return addDays(s, 14);
      case 'monthly': return addMonths(s, 1);
      case 'quarterly': return addMonths(s, 3);
      case 'yearly': return addMonths(s, 12);
      default: return null;
    }
  }
  function monthKey(s) { return String(s).slice(0, 7); }
  function monthBounds(today, back) { // back=0 → this month
    const d = parseDate(today); const f = new Date(d.getFullYear(), d.getMonth() - back, 1);
    const t = new Date(f.getFullYear(), f.getMonth() + 1, 0);
    return { from: iso(f), to: iso(t), key: iso(f).slice(0, 7), label: f.toLocaleString('en', { month: 'short' }) + (f.getMonth() === 0 || back === 0 ? ' ' + String(f.getFullYear()).slice(2) : '') };
  }
  function periodFrom(today, months) { return monthBounds(today, Math.max(0, months - 1)).from; }

  // ---- Overview periods: this week (Mon–Sun), this fortnight, this month, this year ----
  // Fortnights run Monday to Sunday-week, counted from Monday 1 Jan 2024, so they don't move around.
  const OVERVIEW_PERIODS = {
    week: { label: 'Week', noun: 'week', perYear: 52 },
    fortnight: { label: 'Fortnight', noun: 'fortnight', perYear: 26 },
    month: { label: 'Month', noun: 'month', perYear: 12 },
    year: { label: 'Year', noun: 'year', perYear: 1 },
  };
  const FORTNIGHT_ANCHOR = '2024-01-01';
  function shortRange(from, to) {
    const a = parseDate(from), b = parseDate(to); const m = (d) => d.toLocaleString('en-AU', { month: 'short' });
    if (a.getFullYear() !== b.getFullYear()) return a.getDate() + ' ' + m(a) + ' ' + a.getFullYear() + ' – ' + b.getDate() + ' ' + m(b) + ' ' + b.getFullYear();
    return (a.getMonth() === b.getMonth() ? a.getDate() : a.getDate() + ' ' + m(a)) + ' – ' + b.getDate() + ' ' + m(b) + ' ' + b.getFullYear();
  }
  function periodBounds(today, period) {
    const d = parseDate(today);
    if (period === 'week' || period === 'fortnight') {
      const monday = addDays(today, -((d.getDay() + 6) % 7));
      let from = monday;
      if (period === 'fortnight') { const w = Math.floor(daysBetween(FORTNIGHT_ANCHOR, monday) / 7); if (((w % 2) + 2) % 2) from = addDays(monday, -7); }
      const to = addDays(from, period === 'week' ? 6 : 13);
      return { from, to, label: shortRange(from, to) };
    }
    if (period === 'year') return { from: d.getFullYear() + '-01-01', to: d.getFullYear() + '-12-31', label: String(d.getFullYear()) };
    const mb = monthBounds(today, 0); return { from: mb.from, to: mb.to, label: parseDate(mb.from).toLocaleString('en-AU', { month: 'long', year: 'numeric' }) };
  }
  // A monthly amount (budget, income target) scaled to a period.
  function perPeriod(monthly, period) { return round2((Number(monthly) || 0) * 12 / (OVERVIEW_PERIODS[period] || OVERVIEW_PERIODS.month).perYear); }

  // ---- Money ----
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  function monthlyEquivalent(amount, freq) { return round2((Number(amount) || 0) * (FREQS[freq] ? FREQS[freq].perYear : 0) / 12); }

  // ---- Bills ----
  function upcomingBills(bills, loan, today, days = UPCOMING_DAYS) {
    const end = addDays(today, days); const out = [];
    for (const b of bills) {
      if (!parseDate(b.nextDue)) continue;
      let d = b.nextDue; let i = 0;
      while (d && d <= end && i < 60) {
        out.push({ key: b.id + '@' + d, billId: b.id, name: b.name, amount: b.amount, date: d, categoryId: b.categoryId, autopay: PAY_METHODS[billMethod(b)].auto, method: billMethod(b), first: i === 0, overdue: d < today });
        d = advance(d, b.frequency); i++;
      }
    }
    if (loan && loan.enabled && parseDate(loan.nextDue) && loan.balance > 0) {
      let d = loan.nextDue; let i = 0;
      while (d && d <= end && i < 60) {
        out.push({ key: 'loan@' + d, loan: true, name: loan.name || 'Home loan', amount: round2(loan.repayment + (loan.extra || 0)), date: d, categoryId: loan.categoryId, first: i === 0, overdue: d < today });
        d = advance(d, loan.frequency); i++;
      }
    }
    return out.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.name.localeCompare(b.name));
  }
  // A month laid out Monday to Sunday for the Bills calendar. Each day lists bills and loan repayments
  // (already paid from transactions, due or overdue from the bills) and paydays (money in that repeats).
  function monthCalendar(state, key, today) {
    const mb = monthBoundsKey(key);
    const first = parseDate(mb.from); const start = addDays(mb.from, -((first.getDay() + 6) % 7));
    const last = parseDate(mb.to); const end = addDays(mb.to, (7 - last.getDay()) % 7);
    const items = new Map(); const add = (d, it) => { if (d < start || d > end) return; if (!items.has(d)) items.set(d, []); items.get(d).push(it); };
    const billName = new Map(state.bills.map((b) => [b.id, b]));
    // Paid: bill payments and loan repayments already in your transactions.
    for (const t of state.transactions) {
      if (t.date < start || t.date > end || t.amount >= 0 || !(t.billId || t.loan)) continue;
      const b = t.billId && billName.get(t.billId);
      add(t.date, { kind: t.loan ? 'loan' : 'bill', paid: true, name: b ? b.name : t.loan ? (state.loan && state.loan.name) || 'Home loan' : t.description, amount: round2(-t.amount), billId: t.billId || null, categoryId: t.categoryId || (b && b.categoryId) || null, method: b ? billMethod(b) : null });
    }
    // Due (and overdue): from today, or from the earliest overdue bill, to the end of the grid.
    if (end >= today || state.bills.some((b) => b.nextDue && b.nextDue < today)) {
      for (const u of upcomingBills(state.bills, state.loan, today, Math.max(0, daysBetween(today, end)))) {
        if (u.date < start) continue;
        add(u.date, { kind: u.loan ? 'loan' : 'bill', paid: false, overdue: u.overdue, first: u.first, name: u.name, amount: u.amount, billId: u.billId || null, categoryId: u.categoryId || null, method: u.method || null });
      }
    }
    // Paydays: money in you've had, plus the next ones expected from regular income.
    const income = findRecurring(state, today, { income: true });
    for (const r of income) {
      for (const t of state.transactions) if (t.amount > 0 && t.date >= start && t.date <= end && merchantKey(t.description) === r.key) add(t.date, { kind: 'pay', paid: true, name: r.name, amount: round2(t.amount) });
      let d = r.nextDue; for (let i = 0; i < 60 && d && d <= end; i++) { if (d >= today && d >= start) add(d, { kind: 'pay', paid: false, name: r.name, amount: r.amount }); d = advance(d, r.frequency); }
    }
    const weeks = []; let outMonth = 0, inMonth = 0;
    for (let w = start; w <= end; w = addDays(w, 7)) {
      const days = []; let out = 0, inn = 0;
      for (let i = 0; i < 7; i++) {
        const d = addDays(w, i); const list = (items.get(d) || []).sort((a, b) => (a.kind === 'pay') - (b.kind === 'pay') || b.amount - a.amount);
        const own = d >= mb.from && d <= mb.to;
        for (const it of list) { if (it.kind === 'pay') { inn += it.amount; if (own) inMonth += it.amount; } else { out += it.amount; if (own) outMonth += it.amount; } }
        days.push({ date: d, inMonth: own, isToday: d === today, past: d < today, items: list });
      }
      weeks.push({ days, out: round2(out), in: round2(inn) });
    }
    return { key, label: parseDate(mb.from).toLocaleString('en-AU', { month: 'long', year: 'numeric' }), weeks, out: round2(outMonth), in: round2(inMonth) };
  }
  function billsMonthlyTotal(bills) { return round2(bills.reduce((s, b) => s + monthlyEquivalent(b.amount, b.frequency), 0)); }

  // ---- Home loan ----
  function periodRate(rate, freq) { return (Number(rate) || 0) / 100 / FREQS[freq].perYear; }
  function minRepayment(balance, rate, years, freq) {
    const n = Math.round(years * FREQS[freq].perYear); const r = periodRate(rate, freq);
    if (n <= 0 || balance <= 0) return Math.max(0, balance);
    if (r === 0) return round2(balance / n);
    return round2(balance * r / (1 - Math.pow(1 + r, -n)));
  }
  function periodInterest(balance, offset, rate, freq) { return Math.max(0, balance - Math.max(0, offset || 0)) * periodRate(rate, freq); }
  function applyRepayment(loan, amount) {
    const interest = round2(periodInterest(loan.balance, loan.offset, loan.rate, loan.frequency));
    const principal = round2(Math.min(loan.balance, amount - interest));
    return { interest, principal, balanceAfter: round2(loan.balance - principal) };
  }
  function projectLoan(loan, extraOverride) {
    const extra = extraOverride == null ? (loan.extra || 0) : extraOverride;
    const per = FREQS[loan.frequency].perYear; const pay = (loan.repayment || 0) + extra;
    let bal = loan.balance; let totalInterest = 0; let n = 0; let date = parseDate(loan.nextDue) ? loan.nextDue : null;
    const start = date || '2000-01-01';
    const points = [{ date: start, balance: round2(bal) }];
    const maxN = per * LOAN_MAX_YEARS;
    while (bal > 0.005 && n < maxN) {
      const i = periodInterest(bal, loan.offset, loan.rate, loan.frequency);
      if (pay <= i && n === 0) return { paysOff: false, periods: Infinity, totalInterest: Infinity, payoffDate: null, points };
      totalInterest += i; bal = bal + i - pay; n++;
      date = advance(date || start, loan.frequency);
      if (n % per === 0 || bal <= 0.005) points.push({ date, balance: round2(Math.max(0, bal)) });
    }
    const paysOff = bal <= 0.005;
    return { paysOff, periods: paysOff ? n : Infinity, totalInterest: paysOff ? round2(totalInterest) : Infinity, payoffDate: paysOff ? date : null, points };
  }

  // ---- Transactions & aggregates ----
  function inRange(t, from, to) { return t.date >= from && t.date <= to; }
  function totals(txns, from, to) {
    let moneyIn = 0, moneyOut = 0;
    for (const t of txns) if (inRange(t, from, to)) { if (t.amount >= 0) moneyIn += t.amount; else moneyOut -= t.amount; }
    return { moneyIn: round2(moneyIn), moneyOut: round2(moneyOut), net: round2(moneyIn - moneyOut) };
  }
  // ---- Subcategories: one level, `parentId` on the child. Totals roll children up into the parent. ----
  function topCatId(state, id) { const c = state.categories.find((x) => x.id === id); return c && c.parentId ? c.parentId : id; }
  function childCats(state, id) { return state.categories.filter((c) => c.parentId === id); }
  // A category and its subcategories (for filters and drill-through).
  function familyIds(state, ids) { const out = new Set(); for (const id of ids || []) { out.add(id); for (const c of childCats(state, id)) out.add(c.id); } return [...out]; }
  function rollUp(state, m) { const out = {}; for (const k of Object.keys(m)) { const top = topCatId(state, k); out[top] = round2((out[top] || 0) + m[k]); } return out; }
  // Budget total: a main category's budget covers its subcategories; a subcategory's own limit only counts when its parent has none.
  function budgetTotal(state) {
    const byId = new Map(state.categories.map((c) => [c.id, c]));
    return round2(state.categories.filter((c) => c.kind === 'spend' && c.limit > 0 && !(c.parentId && (byId.get(c.parentId) || {}).limit > 0)).reduce((a, c) => a + c.limit, 0));
  }
  function spendByCategory(txns, from, to, state) {
    if (state) return rollUp(state, spendByCategory(txns, from, to));
    const m = {};
    for (const t of txns) if (t.amount < 0 && inRange(t, from, to)) m[t.categoryId] = round2((m[t.categoryId] || 0) - t.amount);
    return m;
  }
  function cashflow(txns, today, months) {
    const out = [];
    for (let b = months - 1; b >= 0; b--) { const mb = monthBounds(today, b); out.push(Object.assign({ label: mb.label, key: mb.key }, totals(txns, mb.from, mb.to))); }
    return out;
  }
  function budgetStatus(spent, limit) {
    if (!limit) return 'none';
    const r = spent / limit; return r > 1 ? 'over' : r >= BUDGET_WARN ? 'close' : 'ok';
  }
  function summary(state, today, period) {
    const per = OVERVIEW_PERIODS[period] ? period : 'month';
    const mb = periodBounds(today, per); const t = totals(countable(state), mb.from, mb.to);
    const soonEnd = addDays(today, SOON_DAYS);
    const soon = upcomingBills(state.bills, state.loan, today, SOON_DAYS).filter((u) => u.date <= soonEnd);
    const loanMonthly = state.loan && state.loan.enabled ? monthlyEquivalent(state.loan.repayment + (state.loan.extra || 0), state.loan.frequency) : 0;
    const billsMonthly = billsMonthlyTotal(state.bills);
    const budgets = budgetTotal(state);
    const income = Number(state.settings.monthlyIncome) || 0;
    return Object.assign({}, t, { period: per, from: mb.from, to: mb.to, rangeLabel: mb.label, incomeForPeriod: perPeriod(income, per), soonTotal: round2(soon.reduce((s, u) => s + u.amount, 0)), soonCount: soon.length, loanMonthly, billsMonthly, budgets, income, unallocated: round2(income - loanMonthly - billsMonthly - budgets) });
  }

  // ---- Colour slots: fixed per category, never by rank ----
  function nextSlot(categories) {
    const used = new Set(categories.map((c) => c.slot));
    for (let s = 1; s <= SLOTS; s++) if (!used.has(s)) return s;
    return 0; // 0 = "Other" grey
  }

  // ---- Chart data builder: spec → labels + series (no DOM) ----
  const CHART_SOURCES = {
    cashflow: { label: 'Money in vs money out, by month', types: ['bar', 'line'], period: true },
    byCategory: { label: 'Spending by category', types: ['hbar', 'doughnut'], period: true, subs: true },
    categoryTrend: { label: 'Category spending over time', types: ['line', 'stacked'], period: true, subs: true },
    budgetVsActual: { label: 'Budget vs spent, this month', types: ['hbar'], period: false },
    billsByCategory: { label: 'Monthly cost of bills, by category', types: ['hbar', 'doughnut'], period: false, subs: true },
    loanForecast: { label: 'Home loan balance forecast', types: ['line'], period: false },
    superProjection: { label: 'Super projection to retirement (today’s dollars)', types: ['line'], period: false },
    superHistory: { label: 'Super balance from your statements', types: ['line', 'bar'], period: false },
    monthCompare: { label: 'This month vs last month, by category', types: ['hbar'], period: false },
    byShop: { label: 'Spending by shop', types: ['hbar', 'doughnut'], period: true },
  };
  function foldOther(rows) { // rows: [{name, value, slot}] sorted desc; slot 0 folds into Other
    const keep = rows.filter((r) => r.slot > 0); const other = rows.filter((r) => r.slot === 0).reduce((s, r) => s + r.value, 0);
    if (other > 0) keep.push({ name: 'Other', value: round2(other), slot: 0 });
    return keep;
  }
  function chartData(state, spec, today) {
    const src = CHART_SOURCES[spec.source]; if (!src) return null;
    const months = src.period ? Math.max(1, Math.min(24, spec.months || 6)) : 0;
    const cats = new Map(state.categories.map((c) => [c.id, c]));
    const catName = (id) => (cats.get(id) || { name: 'Uncategorised' }).name;
    // With spec.subs, subcategories get their own bars ("Groceries › Alcohol"), the main category keeps what
    // wasn't put in a subcategory, families stay together (biggest family first), and `shade` (0 = main,
    // 1, 2… = its subcategories) lets the page draw them as lighter steps of the family's colour.
    const subs = !!(spec.subs && src.subs && state.categories.some((c) => c.parentId && cats.has(c.parentId)));
    const fullName = (id) => { const c = cats.get(id); if (!c) return 'Uncategorised'; const p = c.parentId ? cats.get(c.parentId) : null; return p ? p.name + ' › ' + c.name : c.name; };
    const familyRows = (m) => {
      const fam = new Map();
      for (const id of Object.keys(m)) { if (!(m[id] > 0)) continue; const top = topCatId(state, id); const f = fam.get(top) || { total: 0, rows: [] }; f.total += m[id]; f.rows.push({ id, name: subs ? fullName(id) : catName(id), value: m[id], slot: catSlot(id), top: id === top }); fam.set(top, f); }
      const out = [];
      for (const f of [...fam.values()].sort((a, b) => b.total - a.total)) {
        f.rows.sort((a, b) => (b.top - a.top) || b.value - a.value);
        f.rows.forEach((r, i) => { r.shade = f.rows[0].top ? i : i + 1; out.push(r); });
      }
      return out;
    };
    const catSlot = (id) => (cats.get(id) ? cats.get(id).slot : 0);
    if (spec.source === 'cashflow') {
      const cf = cashflow(countable(state), today, months);
      const mbs = []; for (let b = months - 1; b >= 0; b--) mbs.push(monthBounds(today, b));
      return { drill: (si, i) => ({ from: mbs[i].from, to: mbs[i].to, dir: si === 0 ? 'in' : si === 1 ? 'out' : null, countable: true }),
        labels: cf.map((m) => m.label), series: [{ name: 'Money in', slot: 1, values: cf.map((m) => m.moneyIn) }, { name: 'Money out', slot: 2, values: cf.map((m) => m.moneyOut) }] };
    }
    if (spec.source === 'byCategory') {
      const from = periodFrom(today, months), to = monthBounds(today, 0).to;
      if (subs) {
        const raw = spendByCategory(countable(state), from, to);
        const rows = familyRows(raw);
        return { subs: true, drill: (si, i) => ({ from, to, dir: 'out', countable: true, catIds: [rows[i].id] }),
          labels: rows.map((r) => r.name), perPoint: rows.map((r) => r.slot), perPointShade: rows.map((r) => r.shade), series: [{ name: 'Spent', slot: 1, values: rows.map((r) => r.value) }] };
      }
      const m = spendByCategory(countable(state), from, to, state);
      const rows = foldOther(Object.keys(m).map((id) => ({ id, name: catName(id), value: m[id], slot: catSlot(id) })).sort((a, b) => b.value - a.value));
      const otherIds = Object.keys(m).filter((id) => !(catSlot(id) > 0));
      return { drill: (si, i) => ({ from, to, dir: 'out', countable: true, catIds: familyIds(state, rows[i].id ? [rows[i].id] : otherIds) }),
        labels: rows.map((r) => r.name), perPoint: rows.map((r) => r.slot), series: [{ name: 'Spent', slot: 1, values: rows.map((r) => r.value) }] };
    }
    if (spec.source === 'byShop') {
      const from = periodFrom(today, months), to = monthBounds(today, 0).to;
      const all = shopTotals(state, from, to); const top = all.slice(0, SHOP_CHART_TOP); const rest = all.slice(SHOP_CHART_TOP);
      const rows = top.map((x) => ({ key: x.key, name: x.name, value: x.total, slot: catSlot(x.categoryId) }));
      if (rest.length) rows.push({ key: null, name: rest.length + ' other ' + (rest.length === 1 ? 'shop' : 'shops'), value: round2(rest.reduce((n, x) => n + x.total, 0)), slot: 0 });
      return { drill: (si, i) => (rows[i].key ? { from, to, dir: 'out', countable: true, shop: rows[i].key } : { from, to, dir: 'out', countable: true }),
        labels: rows.map((r) => r.name), perPoint: rows.map((r) => r.slot), series: [{ name: 'Spent', slot: 1, values: rows.map((r) => r.value) }] };
    }
    if (spec.source === 'categoryTrend') {
      const mbs = []; for (let b = months - 1; b >= 0; b--) mbs.push(monthBounds(today, b));
      const total = spendByCategory(countable(state), mbs[0].from, mbs[mbs.length - 1].to, subs ? undefined : state);
      let ids = Object.keys(total).filter((id) => catSlot(id) > 0 && (cats.get(id) || {}).kind !== 'loan').sort((a, b) => total[b] - total[a]).slice(0, 5);
      const shade = {};
      if (subs) { const ordered = familyRows(Object.fromEntries(ids.map((id) => [id, total[id]]))); ids = ordered.map((r) => r.id); for (const r of ordered) shade[r.id] = r.shade; }
      else ids.sort((a, b) => catSlot(a) - catSlot(b));
      const per = mbs.map((mb) => spendByCategory(countable(state), mb.from, mb.to, subs ? undefined : state));
      return { subs, drill: (si, i) => ({ from: mbs[i].from, to: mbs[i].to, dir: 'out', countable: true, catIds: subs ? (si == null ? ids : [ids[si]]) : familyIds(state, si == null ? ids : [ids[si]]) }),
        labels: mbs.map((mb) => mb.label), series: ids.map((id) => ({ name: subs ? fullName(id) : catName(id), slot: catSlot(id), shade: shade[id] || 0, values: per.map((p) => p[id] || 0) })) };
    }
    if (spec.source === 'budgetVsActual') {
      const mb = monthBounds(today, 0); const m = spendByCategory(countable(state), mb.from, mb.to, state);
      const cs = state.categories.filter((c) => c.kind === 'spend' && c.limit > 0 && !c.parentId);
      return { drill: (si, i) => ({ from: mb.from, to: mb.to, dir: 'out', countable: true, catIds: familyIds(state, [cs[i].id]) }),
        labels: cs.map((c) => c.name), perPoint: cs.map((c) => c.slot), perPointSeries: 1, series: [{ name: 'Budget', slot: -1, values: cs.map((c) => c.limit) }, { name: 'Spent', slot: 1, values: cs.map((c) => m[c.id] || 0) }] };
    }
    if (spec.source === 'billsByCategory') {
      const m = {}; for (const b of state.bills) { const k = subs ? b.categoryId : topCatId(state, b.categoryId); m[k] = round2((m[k] || 0) + monthlyEquivalent(b.amount, b.frequency)); }
      if (subs) { const rows = familyRows(m); return { subs: true, labels: rows.map((r) => r.name), perPoint: rows.map((r) => r.slot), perPointShade: rows.map((r) => r.shade), series: [{ name: 'Per month', slot: 1, values: rows.map((r) => r.value) }] }; }
      const rows = foldOther(Object.keys(m).map((id) => ({ name: catName(id), value: m[id], slot: catSlot(id) })).sort((a, b) => b.value - a.value));
      return { labels: rows.map((r) => r.name), perPoint: rows.map((r) => r.slot), series: [{ name: 'Per month', slot: 1, values: rows.map((r) => r.value) }] };
    }
    if (spec.source === 'loanForecast') {
      const loan = state.loan; if (!loan || !loan.enabled || !(loan.balance > 0)) return { labels: [], series: [], empty: 'Add your home loan to see a forecast.' };
      const base = projectLoan(loan, 0); const withExtra = loan.extra > 0 ? projectLoan(loan) : null;
      if (!base.paysOff && !(withExtra && withExtra.paysOff)) return { labels: [], series: [], empty: 'Repayments don’t cover the interest, so the loan never pays off.' };
      const longest = base.points.length >= (withExtra ? withExtra.points.length : 0) ? base.points : withExtra.points;
      const labels = longest.map((p) => p.date.slice(0, 4));
      const pad0 = (pts) => longest.map((_, i) => (pts[i] ? pts[i].balance : null));
      const series = [{ name: withExtra ? 'Minimum repayments' : 'Balance', slot: 1, values: pad0(base.points) }];
      if (withExtra) series.push({ name: 'With extra repayments', slot: 3, values: pad0(withExtra.points) });
      return { labels, series };
    }
    if (spec.source === 'superProjection') {
      const sup = state.super; if (!sup || !sup.profile) return { labels: [], series: [], empty: 'Set up your super to see a projection.' };
      const real = spec.real !== false; const pick = (pr) => pr.rows.map((r) => (real ? r.real : r.balance));
      const mid = projectSuper(sup, today), lo = projectSuper(sup, today, { retDelta: -2 }), hi = projectSuper(sup, today, { retDelta: 2 });
      if (mid.years < 1) return { labels: [], series: [], empty: 'You’re at or past your retirement age, so there’s nothing to project.' };
      const asfa = (SUPER_FACTS.asfa[sup.profile.household] || SUPER_FACTS.asfa.single).lump;
      return { labels: mid.rows.map((r) => String(r.age)), xTitle: 'Age', series: [
        { name: 'Returns 2% lower', slot: -1, dash: true, values: pick(lo) },
        { name: 'Expected', slot: 3, fill: true, values: pick(mid) },
        { name: 'Returns 2% higher', slot: -1, dash: true, values: pick(hi) },
        { name: 'ASFA comfortable', slot: 4, dash: true, thin: true, values: mid.rows.map(() => (real ? asfa : null)) },
      ].filter((x) => x.values.some((v) => v != null)) };
    }
    if (spec.source === 'monthCompare') {
      const key = /^\d{4}-\d{2}$/.test(spec.month || '') ? spec.month : String(today).slice(0, 7);
      const ms = monthlySummary(state, key, today); const rows = ms.categories.slice(0, 10);
      const now = monthBoundsKey(key), was = monthBoundsKey(monthBounds(key + '-15', 1).key);
      return { drill: (si, i) => Object.assign({ dir: 'out', countable: true, catIds: rows[i].categoryId ? familyIds(state, [rows[i].categoryId]) : ['none'] }, si === 0 ? { from: was.from, to: was.to } : { from: now.from, to: now.to }),
        labels: rows.map((r) => r.name), perPoint: rows.map((r) => catSlot(r.categoryId)), perPointSeries: 1,
        series: [{ name: 'Month before', slot: -1, values: rows.map((r) => r.was) }, { name: 'This month', slot: 1, values: rows.map((r) => r.now) }] };
    }
    if (spec.source === 'superHistory') {
      const h = superHistory(state.super);
      if (h.length < 1) return { labels: [], series: [], empty: 'Add balances from your super statements to see them here.' };
      return { labels: h.map((x) => x.date), series: [{ name: 'Balance', slot: 3, fill: true, values: h.map((x) => x.balance) }] };
    }
    return null;
  }

  // ---- Superannuation (Australia) ----
  // Australian figures the super screen starts from. Each can be overridden in the app as things change.
  // Checked 18 Nov 2026. Update the values and `checked` here when the ATO, RBA or ABS publish new ones.
  const SUPER_FACTS = {
    checked: '2026-11-18',
    sg: { value: 12, label: 'Super guarantee (employer) rate', unit: '%', note: 'Since 1 July 2025; unchanged for 2026–27.', source: 'ATO', url: 'https://www.ato.gov.au/tax-rates-and-codes/key-superannuation-rates-and-thresholds/super-guarantee' },
    ccCap: { value: 32500, label: 'Concessional (before-tax) cap', unit: '$', note: '2026–27. Employer super + salary sacrifice count towards it.', source: 'ATO', url: 'https://www.ato.gov.au/tax-rates-and-codes/key-superannuation-rates-and-thresholds/contributions-caps' },
    nccCap: { value: 130000, label: 'Non-concessional (after-tax) cap', unit: '$', note: '2026–27.', source: 'ATO', url: 'https://www.ato.gov.au/tax-rates-and-codes/key-superannuation-rates-and-thresholds/contributions-caps' },
    maxBase: { value: 270830, label: 'Maximum contribution base', unit: '$', note: 'Employers don’t pay super on earnings above this in 2026–27.', source: 'ATO', url: 'https://www.ato.gov.au/tax-rates-and-codes/key-superannuation-rates-and-thresholds/super-guarantee' },
    ctax: { value: 15, label: 'Tax on before-tax contributions', unit: '%', note: 'An extra 15% (Division 293) applies above $250,000 of income.', source: 'ATO', url: 'https://www.ato.gov.au/individuals-and-families/super-for-individuals-and-families/super/growing-and-keeping-track-of-your-super/caps-limits-and-tax-on-super-contributions' },
    div293: { value: 250000, label: 'Division 293 income threshold', unit: '$', note: 'Not indexed.', source: 'ATO', url: 'https://www.ato.gov.au/individuals-and-families/super-for-individuals-and-families/super/growing-and-keeping-track-of-your-super/caps-limits-and-tax-on-super-contributions/division-293-tax-on-concessional-contributions-by-high-income-earners' },
    cashRate: { value: 4.85, label: 'RBA cash rate', unit: '%', note: 'Raised 3 Nov 2026. Roughly what a cash option earns before fees.', source: 'RBA', url: 'https://www.rba.gov.au/statistics/cash-rate/' },
    cpi: { value: 4.3, label: 'Inflation (CPI), year to Sep 2026', unit: '%', note: 'Above the RBA’s 2–3% target. Long-term projections usually use 2.5%.', source: 'ABS', url: 'https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia' },
    lastYear: { value: 9.4, label: 'Median balanced option, 2025–26', unit: '%', note: 'One good year; don’t project it forward.', source: 'SuperRatings', url: 'https://www.superratings.com.au/' },
    longRun: { value: 8.0, label: 'Median growth option a year since 1992', unit: '%', note: 'Chant West, 34 financial years.', source: 'Chant West', url: 'https://www.chantwest.com.au/' },
    asfa: { single: { lump: 630000, budget: 56166 }, couple: { lump: 730000, budget: 78998 }, label: 'ASFA comfortable retirement', note: 'Lump sum at 67 for homeowners (Feb 2026), assuming a part Age Pension. Yearly budget for ages 65–84 (June quarter 2026).', source: 'ASFA', url: 'https://www.superannuation.asn.au/consumers/retirement-standard/' },
    preservationAge: 60, pensionAge: 67,
  };
  // Long-term return assumptions (Moneysmart's superannuation calculator) plus two market reference points.
  const SUPER_RETURNS = {
    moderate: { label: 'Moderate (Moneysmart 5.7%)', value: 5.7 },
    balanced: { label: 'Balanced (Moneysmart 6.1%)', value: 6.1 },
    growth: { label: 'Growth (Moneysmart 6.4%)', value: 6.4 },
    highGrowth: { label: 'High growth (Moneysmart 6.8%)', value: 6.8 },
    longRun: { label: 'Long-run median growth fund (8.0%)', value: 8.0 },
  };
  // Rates the projection uses. Each starts at the Australian figure; a manual value overrides it.
  const SUPER_RATE_KEYS = {
    sg: { label: 'Employer super rate', unit: '%', min: 0, max: 30, def: () => SUPER_FACTS.sg.value, hint: 'Your employer may pay more than the 12% minimum.' },
    ret: { label: 'Expected return (after investment fees and tax)', unit: '%', min: -5, max: 20, def: (s) => (SUPER_RETURNS[s.returnPreset] || SUPER_RETURNS.balanced).value, hint: 'Long-term average a year. Your fund’s option sets this.' },
    infl: { label: 'Inflation, long term', unit: '%', min: -2, max: 15, def: () => 2.5, hint: 'For today’s dollars. 2.5% is the RBA target midpoint; current CPI is ' + SUPER_FACTS.cpi.value + '%.' },
    wage: { label: 'Pay rises a year', unit: '%', min: -2, max: 15, def: () => 3.7, hint: '3.7% is Moneysmart’s wage growth assumption.' },
    ctax: { label: 'Contributions tax', unit: '%', min: 0, max: 47, def: () => SUPER_FACTS.ctax.value, hint: 'On employer and salary sacrifice contributions.' },
    cap: { label: 'Concessional cap', unit: '$', min: 0, max: 1000000, def: () => SUPER_FACTS.ccCap.value, hint: '2026–27 cap. It rises with wages in $2,500 steps.' },
  };
  const SUPER_LIFE_TO = 92;   // ASFA assumes savings are drawn down to about age 92
  function superRates(sup) {
    const o = (sup && sup.overrides) || {}; const r = {};
    for (const k of Object.keys(SUPER_RATE_KEYS)) r[k] = Number.isFinite(o[k]) ? o[k] : SUPER_RATE_KEYS[k].def(sup || {});
    return r;
  }
  function superAge(p, today) { const y = parseDate(today).getFullYear(); return Math.max(0, y - p.birthYear); }
  // Year-by-year projection to retirement. Contributions arrive through the year, so they earn half a year's return.
  function projectSuper(sup, today, opts) {
    const p = sup && sup.profile; if (!p) return null;
    const o = opts || {}; const r = superRates(sup);
    const ret = (r.ret + (o.retDelta || 0)) / 100, infl = r.infl / 100, wage = r.wage / 100;
    const age0 = superAge(p, today); const years = Math.max(0, Math.round(p.retireAge - age0));
    const y0 = parseDate(today).getFullYear();
    let bal = p.balance, salary = p.salary, fixed = p.feeFixed + p.insurance, base = SUPER_FACTS.maxBase.value;
    const ss = p.salarySacrifice + (o.extraSS || 0), nc = p.afterTax;
    const t = { employer: 0, voluntary: 0, tax: 0, earnings: 0, fees: 0 };
    const rows = [{ age: age0, year: y0, balance: round2(bal), real: round2(bal) }];
    for (let y = 1; y <= years; y++) {
      const employer = Math.min(salary, base) * r.sg / 100;
      const conc = employer + ss;
      let tax = conc * r.ctax / 100;
      if (salary + conc > SUPER_FACTS.div293.value) tax += Math.min(conc, salary + conc - SUPER_FACTS.div293.value) * 0.15;
      const net = conc - tax + nc;
      const earn = (bal + net / 2) * ret;
      const fees = Math.max(0, bal) * p.feePct / 100 + fixed;
      bal = Math.max(0, bal + net + earn - fees);
      t.employer += employer; t.voluntary += ss + nc; t.tax += tax; t.earnings += earn; t.fees += fees;
      const real = bal / Math.pow(1 + infl, y);
      rows.push({ age: age0 + y, year: y0 + y, balance: round2(bal), real: round2(real), employer: round2(employer), voluntary: round2(ss + nc), tax: round2(tax), earnings: round2(earn), fees: round2(fees) });
      salary *= 1 + wage; fixed *= 1 + wage; base *= 1 + wage;
    }
    for (const k of Object.keys(t)) t[k] = round2(t[k]);
    const last = rows[rows.length - 1];
    return { rows, years, age0, final: last.balance, finalReal: last.real, totals: t, rates: r };
  }
  // Yearly income (in today's dollars) the balance could pay from retirement to SUPER_LIFE_TO, spending it all.
  function superIncome(realBalance, retireAge, rates) {
    const n = Math.max(1, SUPER_LIFE_TO - retireAge); const rr = (1 + rates.ret / 100) / (1 + rates.infl / 100) - 1;
    if (realBalance <= 0) return 0;
    return round2(Math.abs(rr) < 1e-9 ? realBalance / n : realBalance * rr / (1 - Math.pow(1 + rr, -n)));
  }
  function superCapCheck(sup) {
    const p = sup.profile; const r = superRates(sup);
    const employer = round2(Math.min(p.salary, SUPER_FACTS.maxBase.value) * r.sg / 100);
    const used = round2(employer + p.salarySacrifice);
    return { employer, used, cap: r.cap, room: round2(r.cap - used), over: used > r.cap, nccUsed: p.afterTax, nccCap: SUPER_FACTS.nccCap.value };
  }
  function superHistory(sup) { return (sup && Array.isArray(sup.history) ? sup.history.slice() : []).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); }
  function superChecks(sup, today) {
    const p = sup.profile; const proj = projectSuper(sup, today); const cap = superCapCheck(sup); const out = [];
    const asfa = SUPER_FACTS.asfa[p.household] || SUPER_FACTS.asfa.single;
    const pct = proj.finalReal / asfa.lump;
    out.push({ level: pct >= 1 ? 'ok' : pct >= 0.75 ? 'close' : 'over', title: pct >= 1 ? 'On track for a comfortable retirement' : 'Short of the comfortable benchmark',
      text: 'Projected ' + Math.round(pct * 100) + '% of ASFA’s comfortable lump sum for a ' + (p.household === 'couple' ? 'couple' : 'single person') + ', in today’s dollars.' });
    if (cap.over) out.push({ level: 'over', title: 'Over the concessional cap', text: 'Employer super plus salary sacrifice comes to more than the cap. The extra is taxed at your marginal rate.' });
    else out.push({ level: 'ok', title: 'Room under the concessional cap', text: 'You could add about {amount} more before tax this year without going over the cap.', amount: cap.room });
    if (p.balance < 500000) out.push({ level: 'info', title: 'Carry-forward may apply', text: 'With a balance under $500,000 you can use unused cap from up to five previous years.' });
    const feeNow = p.balance * p.feePct / 100 + p.feeFixed + p.insurance;
    if (p.balance > 0) out.push({ level: feeNow / p.balance > 0.01 ? 'close' : 'ok', title: 'Fees and insurance this year', text: 'About {amount} a year, ' + (feeNow / p.balance * 100).toFixed(2) + '% of your balance. Check your statement, and compare funds with the ATO’s YourSuper comparison tool.', amount: feeNow });
    if (proj.final > 3000000) out.push({ level: 'info', title: 'Above $3 million', text: 'Balances over $3 million pay extra tax on earnings (Division 296) from 2026–27.' });
    const hist = superHistory(sup); const lastDate = hist.length ? hist[hist.length - 1].date : null;
    if (!lastDate || daysBetween(lastDate, today) > 200) out.push({ level: 'info', title: 'Update your balance', text: lastDate ? 'Your last recorded balance is from {date}. Add your latest statement.' : 'Add a balance from your latest statement so you can track it.', date: lastDate });
    return out;
  }

  // ---- CSV import: parse, map columns, auto-categorise ----
  const IMPORT_MAX_ROWS = 5000;
  // Splits CSV text into rows of cells. Handles quotes, doubled quotes, CRLF, a BOM, and comma/semicolon/tab separators.
  function parseCSV(text) {
    let s = String(text || ''); if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    const firstLine = s.split(/\r?\n/, 1)[0] || '';
    const count = (ch) => firstLine.split(ch).length - 1;
    const sep = count('\t') > count(',') && count('\t') > count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
      if (c === '"' && cell.trim() === '') { q = true; cell = ''; }
      else if (c === sep) { row.push(cell.trim()); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell.trim()); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; if (rows.length > IMPORT_MAX_ROWS + 5) break; }
      else cell += c;
    }
    row.push(cell.trim()); if (row.some((x) => x !== '')) rows.push(row);
    return rows;
  }
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  // order: 'dmy' (Australian), 'mdy' or 'ymd'. Returns ISO or null.
  function parseBankDate(v, order) {
    const s = String(v || '').trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[ap]m)?$/i, '');
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
    let y, mo, d;
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) {
      y = +m[3]; if (y < 100) y += 2000;
      if (order === 'mdy') { mo = +m[1]; d = +m[2]; } else { d = +m[1]; mo = +m[2]; }
    } else if ((m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-](\d{2}|\d{4})$/.exec(s))) { d = +m[1]; mo = MONTHS[m[2].toLowerCase().slice(0, 4)] || MONTHS[m[2].toLowerCase().slice(0, 3)]; y = +m[3]; if (y < 100) y += 2000; }
    else if ((m = /^(\d{8})$/.exec(s))) { y = +s.slice(0, 4); mo = +s.slice(4, 6); d = +s.slice(6, 8); }
    else return null;
    if (!mo || mo > 12 || !d || d > 31 || y < 1990 || y > 2100) return null;
    const iso2 = y + '-' + pad(mo) + '-' + pad(d);
    return parseDate(iso2) ? iso2 : null;
  }
  function detectDateOrder(values) {
    let dmy = 0, mdy = 0;
    for (const v of values) { const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]/.exec(String(v).trim()); if (!m) continue; if (+m[1] > 12) dmy++; if (+m[2] > 12) mdy++; }
    return mdy > dmy ? 'mdy' : 'dmy';
  }
  // "$1,234.56", "-45.20", "(45.20)", "45.20 DR", "+1,234.56" → number, or NaN.
  function parseAmount(v) {
    let s = String(v == null ? '' : v).trim(); if (!s) return NaN;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (/\s*dr$/i.test(s)) { neg = true; s = s.replace(/\s*dr$/i, ''); } else s = s.replace(/\s*cr$/i, '');
    s = s.replace(/[$€£\s]/g, '').replace(/^aud/i, '');
    // A comma followed by exactly one or two digits is a decimal comma (e.g. "13,99"); otherwise commas group thousands.
    if (/^[+-]?\d{1,3}(\.\d{3})*,\d{1,2}$/.test(s) || /^[+-]?\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,/g, '');
    if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return NaN;
    const n = Number(s); return neg ? -n : n;
  }
  const isDateCell = (v) => parseBankDate(v, 'dmy') !== null || parseBankDate(v, 'mdy') !== null;
  // Works out which column is which. Returns a mapping the review screen lets you change.
  function guessMapping(rows) {
    const sample = rows.slice(0, 40); const width = Math.max(0, ...sample.map((r) => r.length));
    const hasHeader = rows.length > 0 && rows[0].some((c) => /[a-z]/i.test(c)) && !rows[0].some(isDateCell) && !rows[0].some((c) => Number.isFinite(parseAmount(c)) && /\d/.test(c));
    const head = hasHeader ? rows[0].map((h) => h.toLowerCase()) : [];
    const body = (hasHeader ? rows.slice(1) : rows).slice(0, 40);
    const score = (fn) => { const out = []; for (let c = 0; c < width; c++) out.push(body.filter((r) => fn(r[c] || '')).length / Math.max(1, body.length)); return out; };
    const dateS = score(isDateCell);
    const numS = score((v) => Number.isFinite(parseAmount(v)) && /\d/.test(v));
    const textS = []; for (let c = 0; c < width; c++) textS.push(body.reduce((s, r) => s + (/[a-z]{3}/i.test(r[c] || '') ? String(r[c]).length : 0), 0) / Math.max(1, body.length));
    const byName = (re) => head.findIndex((h) => re.test(h));
    let date = byName(/^(transaction )?date|date$/); if (date < 0) date = dateS.indexOf(Math.max(...dateS));
    let desc = byName(/narrative|description|details|transaction details|memo|payee|merchant name|particulars/);
    if (desc < 0) { let best = -1; for (let c = 0; c < width; c++) if (c !== date && (best < 0 || textS[c] > textS[best])) best = c; desc = best; }
    let debit = byName(/debit|withdrawal|money out|paid out/), credit = byName(/credit|deposit|money in|paid in/);
    let amount = byName(/^amount|amount$|^value$/);
    const balanceCol = byName(/balance/);
    let mode = 'single';
    if (debit >= 0 && credit >= 0 && debit !== credit) mode = 'split';
    if (mode === 'single' && amount < 0) {
      // Headerless (e.g. CommBank: date, amount, description, balance): the first numeric column after the date, skipping a running balance.
      for (let c = 0; c < width; c++) if (c !== date && c !== desc && c !== balanceCol && numS[c] > 0.8) { amount = c; break; }
    }
    const order = date >= 0 ? detectDateOrder(body.map((r) => r[date])) : 'dmy';
    const outPositive = mode === 'single' && amount >= 0 && /debit|withdrawal|spent/.test(head[amount] || '');
    return { hasHeader, date, desc, amount, debit, credit, mode, order, outPositive, width, headers: hasHeader ? rows[0].slice() : null };
  }
  function rowsToItems(rows, map) {
    const items = [], errors = [];
    const body = map.hasHeader ? rows.slice(1) : rows;
    body.slice(0, IMPORT_MAX_ROWS).forEach((r, i) => {
      const line = i + (map.hasHeader ? 2 : 1);
      const date = parseBankDate(r[map.date], map.order);
      let amount;
      if (map.mode === 'split') {
        const out = parseAmount(r[map.debit]), inn = parseAmount(r[map.credit]);
        amount = (Number.isFinite(inn) ? Math.abs(inn) : 0) - (Number.isFinite(out) ? Math.abs(out) : 0);
        if (!Number.isFinite(out) && !Number.isFinite(inn)) amount = NaN;
      } else { amount = parseAmount(r[map.amount]); if (map.outPositive) amount = -amount; }
      const description = String(r[map.desc] == null ? '' : r[map.desc]).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!date) errors.push({ line, reason: 'Date not recognised: “' + String(r[map.date] || '').slice(0, 20) + '”' });
      else if (!Number.isFinite(amount)) errors.push({ line, reason: 'Amount not recognised' });
      else if (amount === 0) errors.push({ line, reason: 'Amount is zero' });
      else items.push({ line, date, description: description || (amount > 0 ? 'Money in' : 'Money out'), amount: round2(amount) });
    });
    if (body.length > IMPORT_MAX_ROWS) errors.push({ line: IMPORT_MAX_ROWS + 1, reason: 'Only the first ' + IMPORT_MAX_ROWS + ' rows are read.' });
    return { items, errors };
  }
  // A short, stable name for a merchant: "WOOLWORTHS 1234 SYDNEY NSW Card xx1234" → "woolworths sydney".
  const NOISE = /\b(visa|mastercard|eftpos|debit|credit|card|purchase|pos|direct|dd|tfr|transfer|payment|osko|bpay|value|date|pty|ltd|aus|au|australia|nsw|vic|qld|wa|sa|tas|act|nt|ref|receipt|online|internet|banking|from|to|xx)\b/g;
  // The shop part of a description, remembered per description (it's asked for many times over the same rows).
  const merchantCache = new Map();
  function merchantKey(desc) {
    const k = String(desc || ''); let v = merchantCache.get(k);
    if (v === undefined) { if (merchantCache.size > 20000) merchantCache.clear(); v = merchantKeyOf(k); merchantCache.set(k, v); }
    return v;
  }
  function merchantKeyOf(desc) {
    return desc.toLowerCase()
      .replace(/\b\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?\b/g, ' ').replace(/x{2,}\d+/g, ' ').replace(/#\S*/g, ' ').replace(/\*/g, ' ')
      .replace(/[^a-z& ]+/g, ' ').replace(NOISE, ' ').replace(/\s+/g, ' ').trim().split(' ').filter((w) => w.length > 1).slice(0, 3).join(' ');
  }
  // The pattern a remembered rule uses: the merchant's first word, or first two when the first is short.
  function rulePatternFor(desc) {
    const w = merchantKey(desc).split(' ').filter(Boolean);
    if (!w.length) return '';
    // Names that cover several kinds of spending keep their second word ("uber eats" vs "uber trip").
    const broad = ['uber', 'apple', 'google', 'amazon', 'paypal', 'square', 'the', 'microsoft', 'ebay'];
    return (w[0].length >= 4 && !broad.includes(w[0])) || w.length === 1 ? w[0] : w.slice(0, 2).join(' ');
  }
  // ---- Shops ----
  // Which shop a transaction is from, as a short key: a rule whose pattern starts the shop's name wins ("body fit",
  // "uber eats"); otherwise the same key a remembered rule would use ("woolworths", "uber trip", "the winston").
  // Payment services in front of the name ("SQ *", "PAYPAL *") are skipped. A rule that names a place
  // ("kingston") doesn't count, because it doesn't start the shop's name.
  const SHOP_BROAD = ['uber', 'apple', 'google', 'amazon', 'microsoft', 'ebay', 'the', 'big', 'st', 'mr', 'dr', 'my', 'go'];
  const PAY_PREFIX = ['sq', 'square', 'paypal', 'pp', 'sp', 'zlr', 'tst', 'ls', 'ezi', 'smp', 'cba', 'nab'];
  const SHOP_NOISE = ['com', 'net', 'org', 'www', 'help', 'pending', 'bill', 'au'];
  function shopWords(desc) {
    const w = merchantKey(desc).split(' ').filter((x) => x && !SHOP_NOISE.includes(x));
    while (w.length > 1 && PAY_PREFIX.includes(w[0])) w.shift();
    return w;
  }
  function shopKey(state, desc) {
    const w = shopWords(desc);
    const name = w.join(' ');
    let best = '';
    for (const r of state.rules || []) { const p = r.pattern; if (p.length > best.length && (name === p || name.startsWith(p + ' '))) best = p; }
    if (best) return best;
    // One word names the shop, unless it's a name that covers several (Uber Eats / Uber Trip, The …) or very short.
    return w.length > 1 && (SHOP_BROAD.includes(w[0]) || w[0].length <= 2) ? w.slice(0, 2).join(' ') : (w[0] || '');
  }
  // How to show a shop's key: the casing seen in a description that isn't all capitals ("Kip", "Body Fit"),
  // otherwise capitalised words, with short names in capitals ("BWS", "KFC").
  const SMALL_WORDS = ['the', 'and', 'of', 'at', 'on', 'in', 'by', 'for'];
  function shopName(key, descriptions) {
    let words = key.split(' ');
    // Several different descriptions that all share more words than the key name the shop better ("chemist" seen
    // as "Chemist Warehouse Kingston" and "Chemist Warehouse Hobart" is "Chemist Warehouse").
    const distinct = [...new Set(descriptions)];
    if (distinct.length > 1) {
      const lists = distinct.map(shopWords); let n = 0;
      while (lists.every((l) => l[n] !== undefined && l[n] === lists[0][n])) n++;
      if (n > words.length && lists[0].slice(0, words.length).join(' ') === key) words = lists[0].slice(0, n);
    }
    for (const d of descriptions) {
      if (d === d.toUpperCase()) continue;
      const m = new RegExp('\\b' + words.map((x) => x.replace(/[^a-z0-9&]/g, '')).join('\\W+(?:\\w+\\W+)?') + '\\b', 'i').exec(d);
      if (m) return m[0].replace(/[^A-Za-z0-9&'’-]+/g, ' ').trim();
    }
    // Short names banks write in capitals (BWS, KFC, IGA) stay in capitals; everyday words don't.
    return words.map((x) => (x.length <= 3 && !SMALL_WORDS.includes(x) && !SHOP_BROAD.includes(x) && /^[a-z]+$/.test(x) ? x.toUpperCase() : x[0].toUpperCase() + x.slice(1))).join(' ');
  }
  // Spending by shop between two dates (inclusive): transfers between your accounts, home loan repayments and
  // income are left out; a refund from a shop takes it off. Biggest first. Each shop has its name, total,
  // number of purchases and its most common category.
  function shopTotals(state, from, to) {
    const cats = new Map(state.categories.map((c) => [c.id, c])); const by = new Map();
    // Names come from all of a shop's transactions, so a shop is called the same thing whatever the period.
    const keyOf = new Map(); const names = new Map();
    const key = (d) => { let k = keyOf.get(d); if (k === undefined) { k = shopKey(state, d); keyOf.set(d, k); const a = names.get(k) || []; if (a.length < 8) a.push(d); names.set(k, a); } return k; };
    for (const t of countable(state)) {
      if (t.loan) continue;
      const c = cats.get(t.categoryId); if (c && (c.kind === 'income' || c.kind === 'loan')) continue;
      if (t.amount > 0 && !c) continue;
      const k = key(t.description); if (!k || t.date < from || t.date > to) continue;
      let g = by.get(k); if (!g) by.set(k, (g = { key: k, total: 0, count: 0, cats: {} }));
      g.total -= t.amount; if (t.amount < 0) g.count++;
      if (t.categoryId) g.cats[t.categoryId] = (g.cats[t.categoryId] || 0) + 1;
    }
    return [...by.values()].filter((g) => g.total > 0.004).map((g) => ({ key: g.key, name: shopName(g.key, names.get(g.key) || []), total: round2(g.total), count: g.count,
      categoryId: Object.keys(g.cats).sort((a, b) => g.cats[b] - g.cats[a])[0] || null })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }
  // Totals for a set of transactions (say, a search) over this week, fortnight, month and year, plus a monthly
  // average over the last 12 months (or since the first one, if that's sooner). Money out is net of refunds.
  function periodTotals(rows, today) {
    const out = {};
    for (const per of Object.keys(OVERVIEW_PERIODS)) {
      const b = periodBounds(today, per); let spent = 0, got = 0, n = 0;
      for (const t of rows) if (t.date >= b.from && t.date <= b.to) { n++; if (t.amount < 0) spent -= t.amount; else got += t.amount; }
      out[per] = { from: b.from, to: b.to, label: b.label, out: round2(spent), in: round2(got), count: n };
    }
    const yearAgo = addDays(addMonths(today, -12), 1); let first = null, net = 0, gotY = 0;
    for (const t of rows) if (t.date >= yearAgo && t.date <= today) { if (!first || t.date < first) first = t.date; if (t.amount < 0) net -= t.amount; else gotY += t.amount; }
    const months = first ? Math.max(1, Math.min(12, Math.round(daysBetween(first, today) / 30.44) || 1)) : 0;
    out.avg = months ? { months, out: round2(net / months), in: round2(gotY / months) } : null;
    return out;
  }
  // Descriptions are matched as " word word " text. The cleaned-up form of each description is remembered, because
  // rules are checked against the same descriptions over and over (imports, the rules card, broad-rule checks).
  const normCache = new Map();
  function normWords(text) {
    const k = String(text); let t = normCache.get(k);
    if (t === undefined) { if (normCache.size > 20000) normCache.clear(); t = ' ' + k.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ') + ' '; normCache.set(k, t); }
    return t;
  }
  const patCache = new Map();
  function patForms(pat) {
    let f = patCache.get(pat);
    if (!f) { if (patCache.size > 2000) patCache.clear(); const p = pat.toLowerCase().trim(); f = { whole: ' ' + p + ' ', start: pat.length >= 5 ? ' ' + p : null }; patCache.set(pat, f); }
    return f;
  }
  const wordHas = (text, pat) => { if (!pat) return false; const t = normWords(text), f = patForms(pat); return t.includes(f.whole) || (f.start !== null && t.includes(f.start)); };
  // Common Australian merchants → the app's default categories. Only used when that category still exists.
  const MERCHANT_WORDS = [
    ['loan', ['home loan', 'mortgage', 'loan repayment']],
    ['groceries', ['woolworths', 'woolies', 'coles', 'aldi', 'iga', 'foodworks', 'harris farm', 'costco', 'drakes', 'spudshed', 'supa iga', 'friendly grocer', 'foodland', 'ritchies', 'romeos', 'butcher', 'fruit market', 'farmers market', 'grocer', 'supermarket']],
    ['eating', ['uber eats', 'menulog', 'doordash', 'mcdonalds', 'mcdonald', 'kfc', 'hungry jacks', 'dominos', 'domino', 'guzman', 'subway', 'grill d', 'red rooster', 'nandos', 'oporto', 'zambrero', 'sushi', 'pizza', 'cafe', 'coffee', 'restaurant', 'bakery', 'starbucks', 'boost juice', 'gyg', 'grill', 'bistro', 'kebab', 'burger', 'noodle', 'thai', 'tavern', 'hotel', 'pub', 'brewery', 'roll', 'chicken', 'donut', 'doughnut', 'gelato', 'espresso', 'eatery', 'dining', 'takeaway', 'carls jr', 'taco bell', 'pie face', 'muffin break', 'gloria jeans', 'mad mex', 'schnitz']],
    ['transport', ['ampol', 'caltex', 'shell', 'bp', 'united petroleum', 'liberty', 'puma energy', 'metro petroleum', 'opal', 'myki', 'go card', 'translink', 'linkt', 'transurban', 'etoll', 'citylink', 'uber trip', 'didi', 'ola', '13cabs', 'parking', 'secure parking', 'wilson parking', 'qantas', 'virgin australia', 'jetstar', 'service nsw', 'vicroads', 'rego', '7 eleven', '7-eleven', 'eg fuel', 'astron', 'automobiles', 'automotive', 'mechanic', 'motors', 'tyres', 'tyre', 'car wash', 'carwash', 'repco', 'supercheap', 'autobarn', 'ultra tune', 'midas', 'bob jane', 'beaurepaires', 'mycar', 'smash repair', 'transport for nsw', 'department of transport', 'tolls', 'e toll']],
    ['utilities', ['agl', 'origin', 'energyaustralia', 'red energy', 'alinta', 'simply energy', 'powershop', 'telstra', 'optus', 'vodafone', 'tpg', 'iinet', 'aussie broadband', 'superloop', 'belong', 'amaysim', 'boost mobile', 'dodo', 'lumo', 'momentum energy', 'globird', 'ovo energy', 'tango energy', 'kogan mobile', 'felix mobile', 'circles life', 'exetel', 'leaptel', 'launtel', 'synergy', 'ergon', 'energex', 'jemena', 'actewagl', 'aurora energy', 'sydney water', 'yarra valley water', 'sa water', 'urban utilities', 'council', 'water']],
    ['subs', ['netflix', 'spotify', 'disney plus', 'disney', 'stan', 'binge', 'kayo', 'foxtel', 'paramount', 'apple com bill', 'apple com', 'itunes', 'google', 'youtube', 'amazon prime', 'prime video', 'microsoft', 'adobe', 'audible', 'patreon', 'chatgpt', 'openai', 'claude ai', 'anthropic', 'dropbox', 'icloud', 'crunchyroll', 'hbo', 'nintendo', 'playstation', 'xbox', 'canva', 'linkedin', 'duolingo']],
    ['insurance', ['nrma', 'aami', 'budget direct', 'allianz', 'medibank', 'bupa', 'hcf', 'nib', 'ahm', 'racv', 'racq', 'rac', 'suncorp', 'youi', 'gio', 'qbe', 'real insurance', 'tal', 'insurance']],
    ['health', ['chemist warehouse', 'priceline', 'terry white', 'pharmacy', 'chemist', 'medical', 'medicare', 'dental', 'dentist', 'physio', 'pathology', 'hospital', 'optometrist', 'specsavers', 'anytime fitness', 'fitness first', 'gym', 'snap fitness', 'jetts', 'clinic', 'doctor', 'medical centre', 'radiology', 'chiro', 'podiatr', 'psycholog', 'blooms the chemist', 'amcal', 'discount drug', 'healthengine', 'hotdoc']],
    ['income', ['salary', 'payroll', 'wages', 'pay ', 'ato refund', 'tax refund', 'centrelink', 'dividend', 'interest credit', 'interest paid']],
  ];
  function categoriseContext(state) {
    const hist = new Map();
    for (const t of state.transactions) {
      if (!t.categoryId) continue; const k = merchantKey(t.description); if (!k) continue;
      const m = hist.get(k) || {}; m[t.categoryId] = (m[t.categoryId] || 0) + 1; hist.set(k, m);
    }
    const catIds = new Set(state.categories.map((c) => c.id));
    const rules = (state.rules || []).filter((r) => catIds.has(r.categoryId)).slice().sort((a, b) => b.pattern.length - a.pattern.length);
    return { hist, catIds, rules };
  }
  // The rule that decides a description: the longest pattern it contains (the same one an import would use).
  function ruleFor(state, description) {
    let best = null; for (const r of state.rules || []) if (wordHas(description, r.pattern) && (!best || r.pattern.length > best.pattern.length)) best = r;
    return best;
  }
  // Puts existing transactions into their rule's category. Only rows a rule decides (the longest matching pattern);
  // home loan repayments are left alone. `onlyRuleId` limits it to one rule. Returns how many changed.
  function applyRules(state, onlyRuleId) {
    const catIds = new Set(state.categories.map((c) => c.id)); let n = 0;
    for (const t of state.transactions) {
      if (t.loan) continue;
      const r = ruleFor(state, t.description);
      if (!r || !catIds.has(r.categoryId) || (onlyRuleId && r.id !== onlyRuleId) || t.categoryId === r.categoryId) continue;
      t.categoryId = r.categoryId; n++;
    }
    return n;
  }
  // Rules that also catch shops you've put somewhere else: the rule decides a transaction (longest matching
  // pattern) but that transaction sits in a different category. Each result says which shops are in the rule's
  // category and which are elsewhere, plus a tighter pattern (more words of a shop the rule is meant for) that
  // still catches that shop but none of the others, or, when nothing it catches is in its category, the
  // category those transactions are in. A rule you chose to keep (`keep` equals its pattern) isn't listed.
  function broadRules(state) {
    const cats = new Set(state.categories.map((c) => c.id)); const out = [];
    // Which rule decides each transaction, worked out once (a rule only decides rows it matches).
    const decided = new Map();
    if ((state.rules || []).length) for (const t of state.transactions) {
      if (t.loan || !t.categoryId || !cats.has(t.categoryId)) continue;
      const r = ruleFor(state, t.description); if (!r) continue;
      let a = decided.get(r.id); if (!a) decided.set(r.id, (a = [])); a.push(t);
    }
    const shops = (rows) => { const m = new Map(); for (const t of rows) { const k = merchantKey(t.description) || String(t.description).toLowerCase(); const g = m.get(k) || { key: k, example: t.description, categoryId: t.categoryId, count: 0 }; g.count++; m.set(k, g); } return [...m.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)); };
    for (const r of state.rules || []) {
      if (!cats.has(r.categoryId) || r.keep === r.pattern) continue;
      const rows = decided.get(r.id) || [];
      const on = rows.filter((t) => t.categoryId === r.categoryId), off = rows.filter((t) => t.categoryId !== r.categoryId);
      if (!off.length) continue;
      let pattern = null;
      const taken = new Set((state.rules || []).filter((x) => x.id !== r.id).map((x) => x.pattern));
      for (const g of shops(on)) {
        const words = g.key.split(' ').filter(Boolean);
        for (let i = 1; i <= words.length && !pattern; i++) {
          const cand = words.slice(0, i).join(' ');
          if (cand.length <= r.pattern.length || !cand.includes(r.pattern.split(' ')[0])) continue;
          if (on.some((t) => wordHas(t.description, cand)) && !off.some((t) => wordHas(t.description, cand))) pattern = cand;
        }
        if (pattern) break;
      }
      let categoryId = null;
      if (!on.length) { const n = {}; for (const t of off) n[t.categoryId] = (n[t.categoryId] || 0) + 1; const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0]; if (best && n[best] === off.length) categoryId = best; }
      out.push({ rule: r, matched: rows.length, on: shops(on), off: shops(off), pattern, patternTaken: !!pattern && taken.has(pattern), categoryId });
    }
    return out.sort((a, b) => b.off.reduce((n, g) => n + g.count, 0) - a.off.reduce((n, g) => n + g.count, 0) || a.rule.pattern.localeCompare(b.rule.pattern));
  }
  // Picks a category for one row. Order: your rules, your bills, what you chose before, common merchants, then money in = Income.
  function categorise(state, ctx, description, amount) {
    for (const r of ctx.rules) if (wordHas(description, r.pattern)) return { categoryId: r.categoryId, source: 'rule', why: 'Your rule: “' + r.pattern + '”' };
    if (amount < 0) for (const b of state.bills) if (b.categoryId && ctx.catIds.has(b.categoryId) && b.name.length >= 3 && wordHas(description, merchantKey(b.name).split(' ')[0] || '')) return { categoryId: b.categoryId, source: 'bill', why: 'Matches your bill “' + b.name + '”' };
    const k = merchantKey(description); const h = k && ctx.hist.get(k);
    if (h) { const best = Object.keys(h).filter((id) => ctx.catIds.has(id)).sort((a, b) => h[b] - h[a])[0]; if (best) return { categoryId: best, source: 'history', why: 'You used this before' }; }
    for (const [cat, words] of MERCHANT_WORDS) {
      if (!ctx.catIds.has(cat)) continue;
      if (cat === 'income' && amount < 0) continue;
      if (cat !== 'income' && amount > 0 && cat !== 'loan') continue;
      if (cat === 'transport' && /uber eats/i.test(description)) continue;
      for (const w of words) if (wordHas(description, w.trim())) return { categoryId: cat, source: 'keyword', why: 'Looks like ' + w.trim() };
    }
    if (amount > 0 && ctx.catIds.has('income')) return { categoryId: 'income', source: 'keyword', why: 'Money in' };
    return { categoryId: null, source: 'none', why: 'Not sure' };
  }
  // ---- Transfers between your own accounts ----
  // Transactions in a "transfer" category (default: Transfers) are left out of money in/out, spending, budgets and charts.
  function transferIds(state) { return new Set(state.categories.filter((c) => c.kind === 'transfer').map((c) => c.id)); }
  function countable(state) { const ids = transferIds(state); return ids.size ? state.transactions.filter((t) => !ids.has(t.categoryId)) : state.transactions; }
  // Clear signs of moving money between your own accounts or paying off your own card.
  const TRANSFER_STRONG = ['own account', 'to savings', 'from savings', 'savings transfer', 'to offset', 'from offset', 'credit card payment', 'card repayment',
    'payment received thank you', 'payment thank you', 'thank you payment', 'payment received', 'cc payment', 'linked account', 'initial transfer', 'sweep', 'round up', 'roundup', 'bonus saver'];
  // "Transfer to …" alone is often paying someone else, so it only counts with an account sign or a matching amount on the other side.
  const TRANSFER_WEAK = ['transfer to', 'transfer from', 'tfr to', 'tfr from', 'internet transfer', 'online transfer', 'netbank transfer', 'mobile transfer', 'osko to', 'osko from'];
  const accountSign = (desc) => /\bx{2,}\d{3,}\b|\bsavings\b|\boffset\b|\baccount\b|\bacc\b|\bbsb\b/i.test(String(desc));
  const looksLikeTransfer = (desc) => TRANSFER_STRONG.some((w) => wordHas(desc, w)) || (TRANSFER_WEAK.some((w) => wordHas(desc, w)) && accountSign(desc));
  const mentionsTransfer = (desc) => looksLikeTransfer(desc) || TRANSFER_WEAK.some((w) => wordHas(desc, w));
  // The person named in "Transfer to Jane Citizen …" / "Osko from Jane Citizen": first two words after the phrase.
  const NOT_NAMES = new Set(['other', 'another', 'bank', 'account', 'acc', 'savings', 'offset', 'netbank', 'commbank', 'app', 'mobile', 'internet', 'online', 'the', 'my', 'a', 'card', 'loan', 'credit', 'everyday', 'xx', 'ref']);
  function transferName(desc) {
    const m = /\b(?:transfer|tfr|osko|payid|pay id|fast transfer)\s+(to|from)\s+([a-z][a-z'-]*)(?:\s+([a-z][a-z'-]*))?/i.exec(String(desc || ''));
    if (!m) return null;
    const a = m[2].toLowerCase(), b = (m[3] || '').toLowerCase();
    if (NOT_NAMES.has(a) || a.length < 2) return null;
    return { dir: m[1].toLowerCase(), name: b && !NOT_NAMES.has(b) ? a + ' ' + b : a };
  }
  // Names that are probably yours: money goes both to and from them, or you've already put their transfers in a transfer category.
  function ownNames(state, descs) {
    const to = new Set(), from = new Set(), own = new Set();
    const tIds = transferIds(state);
    for (const t of state.transactions) { const n = transferName(t.description); if (!n) continue; (n.dir === 'to' ? to : from).add(n.name); if (tIds.has(t.categoryId)) own.add(n.name); }
    for (const d of descs) { const n = transferName(d); if (n) (n.dir === 'to' ? to : from).add(n.name); }
    for (const n of to) if (from.has(n) && n.includes(' ')) own.add(n);
    return own;
  }
  const TRANSFER_DAYS = 3;   // a matching opposite amount within this many days counts as the other side of a transfer

  // ---- Matching imported rows to bills and loan repayments ----
  const BILL_WINDOW_DAYS = 10;   // how early or late a bill payment can be and still match (3 days for weekly bills)
  function billWords(b) { return [rulePatternFor(b.name)].filter((w) => w && w.length >= 3); }
  function amountClose(a, b, pct, min) { return Math.abs(Math.abs(a) - Math.abs(b)) <= Math.max(min, Math.abs(b) * pct); }

  // ---- Remembered CSV layouts ----
  // A file's "signature": its heading row, or for files without headings, the number and kind of columns.
  function csvSignature(rows, map) {
    if (map.hasHeader && rows.length) return ('h:' + rows[0].map((h) => String(h).toLowerCase().replace(/\s+/g, ' ').trim()).join('|')).slice(0, 500);
    const body = rows.slice(0, 10); const kinds = [];
    for (let c = 0; c < map.width; c++) {
      const vals = body.map((r) => r[c] || '');
      const k = vals.filter((v) => isDateCell(v)).length > vals.length / 2 ? 'D' : vals.filter((v) => Number.isFinite(parseAmount(v)) && /\d/.test(v)).length > vals.length / 2 ? 'N' : vals.filter((v) => v === '').length > vals.length / 2 ? 'E' : 'T';
      kinds.push(k);
    }
    return 'n:' + map.width + ':' + kinds.join('');
  }
  function findProfile(state, signature) { return (state.importProfiles || []).find((p) => p.signature === signature) || null; }
  const MAP_KEYS = ['hasHeader', 'date', 'desc', 'amount', 'debit', 'credit', 'mode', 'order', 'outPositive', 'width'];
  function cleanMap(m) {
    const n = (v) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= -1 && x < 200 ? x : -1; };
    return { hasHeader: !!m.hasHeader, date: Math.max(0, n(m.date)), desc: Math.max(0, n(m.desc)), amount: n(m.amount), debit: n(m.debit), credit: n(m.credit),
      mode: m.mode === 'split' ? 'split' : 'single', order: m.order === 'mdy' ? 'mdy' : 'dmy', outPositive: !!m.outPositive, width: Math.max(1, Math.min(200, n(m.width))) };
  }

  // Builds the review list: a category for every row, duplicates and transfers flagged, and bill or loan payments matched.
  function prepareImport(state, items) {
    const ctx = categoriseContext(state);
    const tIds = transferIds(state); const transferCat = [...tIds][0] || null;
    const mine = transferCat ? ownNames(state, items.map((it) => it.description)) : new Set();
    const existing = new Set(state.transactions.map((t) => t.date + '|' + round2(t.amount).toFixed(2) + '|' + merchantKey(t.description)));
    const rows = items.map((it, i) => {
      const c = categorise(state, ctx, it.description, it.amount);
      const dup = existing.has(it.date + '|' + it.amount.toFixed(2) + '|' + merchantKey(it.description));
      const row = Object.assign({ key: 'r' + i, merchant: merchantKey(it.description), include: !dup, duplicate: dup, manual: false }, it, c);
      if (transferCat && c.source !== 'rule' && looksLikeTransfer(it.description)) Object.assign(row, { categoryId: transferCat, source: 'transfer', why: 'Looks like a transfer between your accounts' });
      else if (transferCat && c.source !== 'rule' && c.source !== 'history') {
        const n = transferName(it.description);
        if (n && mine.has(n.name)) Object.assign(row, { categoryId: transferCat, source: 'transfer', why: 'Moved ' + n.dir + ' your own account (' + n.name.replace(/\b[a-z]/g, (c) => c.toUpperCase()) + ')' });
      }
      return row;
    });
    if (transferCat) {
      // Pair a transfer-looking row with the opposite amount within a few days, in this file or already saved.
      const pool = rows.filter((r) => !r.duplicate).map((r) => ({ row: r, date: r.date, amount: r.amount, desc: r.description }))
        .concat(state.transactions.map((t) => ({ tx: t, date: t.date, amount: t.amount, desc: t.description })));
      for (const r of rows) {
        if (r.duplicate || r.source === 'rule') continue;
        const mate = pool.find((p) => p.row !== r && round2(p.amount + r.amount) === 0 && Math.abs(daysBetween(p.date, r.date)) <= TRANSFER_DAYS && (mentionsTransfer(r.description) || mentionsTransfer(p.desc)) && !(p.tx && p.tx.billId) && !(p.tx && p.tx.loan));
        if (!mate) continue;
        Object.assign(r, { categoryId: transferCat, source: 'transfer', why: 'Transfer: matches ' + (r.amount < 0 ? 'money in' : 'money out') + ' of the same amount on ' + mate.date });
        if (mate.row && mate.row.source !== 'rule' && mate.row.source !== 'transfer') Object.assign(mate.row, { categoryId: transferCat, source: 'transfer', why: 'Transfer: matches the other side on ' + r.date });
        if (mate.tx && !tIds.has(mate.tx.categoryId)) r.pairTxId = mate.tx.id;
      }
    }
    // Bills and the home loan: walk money-out rows in date order, moving each bill's due date on as it's matched.
    const due = new Map(state.bills.filter((b) => parseDate(b.nextDue)).map((b) => [b.id, b.nextDue]));
    let loanDue = state.loan && state.loan.enabled && parseDate(state.loan.nextDue) ? state.loan.nextDue : null;
    const order = rows.filter((r) => !r.duplicate && r.amount < 0 && r.source !== 'transfer').sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (const r of order) {
      if (loanDue && state.loan.repayment > 0) {
        const l = state.loan; const pay = l.repayment + (l.extra || 0);
        const named = l.categoryId && (r.categoryId === l.categoryId || wordHas(r.description, 'home loan') || wordHas(r.description, 'mortgage') || wordHas(r.description, 'loan repayment'));
        if (named && amountClose(r.amount, pay, 0.02, 5) && Math.abs(daysBetween(loanDue, r.date)) <= 7) {
          Object.assign(r, { loanPayment: true, payLoan: true, loanDue, categoryId: l.categoryId, source: r.source === 'rule' || r.source === 'manual' ? r.source : 'bill', why: 'Home loan repayment due ' + loanDue });
          loanDue = advance(loanDue, l.frequency); continue;
        }
      }
      let best = null;
      for (const b of state.bills) {
        let d = due.get(b.id); if (!d) continue;
        const win = b.frequency === 'weekly' ? 3 : BILL_WINDOW_DAYS;
        for (let i = 0; i < 24 && d && daysBetween(d, r.date) > win && b.frequency !== 'once'; i++) d = advance(d, b.frequency);  // bills not marked paid for a while
        if (!d || Math.abs(daysBetween(d, r.date)) > win) continue;
        const byName = billWords(b).some((w) => wordHas(r.description, w));
        const byCat = !byName && b.categoryId && r.categoryId === b.categoryId && amountClose(r.amount, b.amount, 0.05, 2);
        if (!(byName && amountClose(r.amount, b.amount, 0.15, 5)) && !byCat) continue;
        const score = (byName ? 2 : 1) - Math.abs(Math.abs(r.amount) - b.amount) / Math.max(1, b.amount) - Math.abs(daysBetween(d, r.date)) / 100;
        if (!best || score > best.score) best = { b, d, score };
      }
      if (!best) continue;
      const keepCat = r.source === 'rule' || r.source === 'manual';
      Object.assign(r, { billId: best.b.id, billName: best.b.name, billDue: best.d, payBill: true, categoryId: keepCat ? r.categoryId : (best.b.categoryId || r.categoryId), source: keepCat ? r.source : 'bill', why: 'Pays your bill “' + best.b.name + '” due ' + best.d });
      due.set(best.b.id, best.b.frequency === 'once' ? null : advance(best.d, best.b.frequency));
    }
    return rows;
  }

  // Saves a reviewed import: adds the ticked rows, marks matched bills and loan repayments paid, links transfer pairs, saves rules and the layout.
  function applyImport(state, rows, opts) {
    const o = opts || {}; const newId = o.newId || ((p) => p + Math.random().toString(36).slice(2, 10));
    const tIds = transferIds(state); const transferCat = [...tIds][0] || null;
    const out = { added: 0, billsPaid: 0, loanPaid: 0, transfers: 0, rules: 0 };
    const take = rows.filter((r) => r.include).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let acct = null;
    if (o.layout && o.layout.signature) {
      state.importProfiles = state.importProfiles || [];
      const ex = state.importProfiles.find((p) => p.signature === o.layout.signature);
      acct = ex ? ex.id : newId('p');
      if (!ex) state.importProfiles.push({ id: acct, signature: o.layout.signature, name: String(o.layout.name || 'Bank file').slice(0, 40), map: cleanMap(o.layout.map), lastUsed: o.today || null });
    }
    for (const r of take) {
      const t = { id: newId('t'), date: r.date, description: r.description, amount: r.amount, categoryId: r.categoryId || null };
      if (acct) t.acct = acct;
      if (r.payBill && r.billId) {
        const b = state.bills.find((x) => x.id === r.billId);
        if (b) { t.billId = b.id; const next = b.frequency === 'once' ? null : advance(r.billDue, b.frequency); if (!b.nextDue || (next && next > b.nextDue)) b.nextDue = next; out.billsPaid++; }
      }
      if (r.payLoan && r.loanPayment && state.loan && state.loan.enabled) {
        const p = applyRepayment(state.loan, -r.amount);
        t.loan = { interest: p.interest, principal: p.principal }; state.loan.balance = p.balanceAfter;
        const next = advance(r.loanDue, state.loan.frequency); if (!state.loan.nextDue || next > state.loan.nextDue) state.loan.nextDue = next; out.loanPaid++;
      }
      if (tIds.has(t.categoryId)) out.transfers++;
      if (r.pairTxId && transferCat && tIds.has(t.categoryId)) { const mate = state.transactions.find((x) => x.id === r.pairTxId); if (mate) mate.categoryId = transferCat; }
      state.transactions.push(t); out.added++;
    }
    state.bills = state.bills.filter((b) => b.frequency !== 'once' || b.nextDue);
    state.rules = state.rules || [];
    for (const r of o.rules || []) { const ex = state.rules.find((x) => x.pattern === r.pattern); if (ex) ex.categoryId = r.categoryId; else state.rules.push({ id: newId('r'), pattern: r.pattern, categoryId: r.categoryId }); out.rules++; }
    if (o.layout && o.layout.signature) {
      state.importProfiles = state.importProfiles || [];
      const ex = state.importProfiles.find((p) => p.signature === o.layout.signature);
      const prof = { signature: o.layout.signature, name: String(o.layout.name || 'Bank file').slice(0, 40), map: cleanMap(o.layout.map), lastUsed: o.today || null };
      if (ex) Object.assign(ex, prof); else state.importProfiles.push(Object.assign({ id: newId('p') }, prof));
    }
    state.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return out;
  }

  // ---- Regular payments that aren't bills yet ----
  const RECUR = [
    { freq: 'weekly', min: 6, max: 8, need: 4 }, { freq: 'fortnightly', min: 13, max: 15, need: 4 }, { freq: 'monthly', min: 27, max: 33, need: 3 },
    { freq: 'quarterly', min: 85, max: 96, need: 3 }, { freq: 'yearly', min: 355, max: 375, need: 2 },
  ];
  // Regular payments out that aren't bills yet; with { income: true }, regular money coming in instead (salary, Centrelink…).
  // { all: true } keeps bills' and dismissed shops too (the bank-switch checklist wants everything).
  function findRecurring(state, today, opts) {
    const o = opts || {}; const income = !!o.income;
    const skipCats = income ? transferIds(state) : new Set(state.categories.filter((c) => c.kind !== 'spend').map((c) => c.id));
    const dismissed = new Set(income || o.all ? [] : (state.dismissed && state.dismissed.recurring) || []);
    const billKeys = new Set(income || o.all ? [] : state.transactions.filter((t) => t.billId).map((t) => merchantKey(t.description)));
    const groups = new Map();
    for (const t of state.transactions) {
      if ((income ? t.amount <= 0 : t.amount >= 0) || (!o.all && t.billId) || t.loan || skipCats.has(t.categoryId)) continue;
      const k = merchantKey(t.description); if (!k || billKeys.has(k) || dismissed.has(k)) continue;
      if (!income && !o.all && state.bills.some((b) => billWords(b).some((w) => wordHas(t.description, w)))) continue;
      if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t);
    }
    const out = [];
    for (const [k, list] of groups) {
      const byDay = new Map(); for (const t of list) if (!byDay.has(t.date)) byDay.set(t.date, t);
      const txs = [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1)); if (txs.length < 2) continue;
      const gaps = []; for (let i = 1; i < txs.length; i++) gaps.push(daysBetween(txs[i - 1].date, txs[i].date));
      const sorted = gaps.slice().sort((a, b) => a - b); const med = sorted[Math.floor(sorted.length / 2)];
      const kind = RECUR.find((r) => med >= r.min && med <= r.max); if (!kind || txs.length < kind.need) continue;
      if (gaps.filter((g) => Math.abs(g - med) <= Math.max(2, med * 0.25)).length < gaps.length * 0.8) continue;
      const amts = txs.map((t) => Math.abs(t.amount)); const lo = Math.min(...amts), hi = Math.max(...amts); if (hi / lo > 1.25) continue;
      const last = txs[txs.length - 1];
      if (daysBetween(last.date, today) > med * 1.6 + 7) continue;   // stopped
      const cats = {}; for (const t of txs) if (t.categoryId) cats[t.categoryId] = (cats[t.categoryId] || 0) + 1;
      const amount = round2(Math.abs(last.amount));
      let next = advance(last.date, kind.freq); for (let i = 0; i < 60 && next < today; i++) next = advance(next, kind.freq);
      out.push({ key: k, name: prettyName(last.description), amount, frequency: kind.freq, nextDue: next, lastDate: last.date, count: txs.length,
        categoryId: Object.keys(cats).sort((a, b) => cats[b] - cats[a])[0] || null, monthly: monthlyEquivalent(amount, kind.freq), txIds: txs.map((t) => t.id) });
    }
    return out.sort((a, b) => b.monthly - a.monthly);
  }
  // A bill filled in from one transaction and the same shop's other payments out: how often (from the usual gap),
  // the latest amount, the next due date and the past payments to link. Works with a single payment too (monthly).
  function billPresetFor(state, t, today) {
    const key = merchantKey(t.description); const word = rulePatternFor(t.description);
    const same = (x) => x.amount < 0 && !x.loan && !x.billId && (x.id === t.id || (key && merchantKey(x.description) === key) || (word.length >= 4 && rulePatternFor(x.description) === word));
    const byDay = new Map(); for (const x of state.transactions) if (same(x) && !byDay.has(x.date)) byDay.set(x.date, x);
    const txs = [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    let freq = 'monthly';
    if (txs.length >= 2) {
      const gaps = []; for (let i = 1; i < txs.length; i++) gaps.push(daysBetween(txs[i - 1].date, txs[i].date));
      const med = gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
      const near = [['weekly', 7], ['fortnightly', 14], ['monthly', 30.4], ['quarterly', 91], ['yearly', 365]].sort((a, b) => Math.abs(Math.log(med / a[1])) - Math.abs(Math.log(med / b[1])))[0];
      if (Math.abs(Math.log(med / near[1])) < 0.35) freq = near[0];
    }
    const last = txs.length ? txs[txs.length - 1] : t;
    let next = advance(last.date, freq); for (let i = 0; i < 400 && next < today; i++) next = advance(next, freq);
    const cats = {}; for (const x of txs) if (x.categoryId) cats[x.categoryId] = (cats[x.categoryId] || 0) + 1;
    // Keep the shop's own spelling ("Zap Fitness (Kingston)" → "Zap Fitness"); all-capitals bank text gets tidied instead.
    const plain = String(t.description || '').replace(/\([^)]*\)/g, ' ').replace(/\b(card|xx\d+|value date|aus?|nsw|vic|qld|tas|wa|sa|act|nt)\b.*$/i, ' ').replace(/[*#]+/g, ' ').replace(/\s+/g, ' ').trim();
    const name = /[a-z]/.test(plain) && plain.length >= 3 ? plain.slice(0, 40) : prettyName(t.description);
    const hk = payHint((txs.length ? txs : [t]).map((x) => x.description), 'out').kind;
    return { key, name, method: METHOD_HINTS[hk] ? hk : 'manual', amount: round2(Math.abs(last.amount)), frequency: freq, nextDue: next, count: txs.length,
      categoryId: t.categoryId || Object.keys(cats).sort((a, b) => cats[b] - cats[a])[0] || null, txIds: txs.map((x) => x.id) };
  }
  // A new bill joins a running bank-switch checklist. If the checklist already has that shop as a regular payment,
  // that line becomes the bill and keeps its tick.
  // Keeps checklist items in step with the bills and loan they came from: name, amount, how often and how it's
  // paid are copied from the bill each time anything changes, so editing a bill updates the checklist. Ticks
  // are kept. Returns how many items changed.
  function syncSwitchItems(state) {
    const sw = state.switch; if (!sw || !Array.isArray(sw.items)) return 0;
    let n = 0;
    for (const it of sw.items) {
      let next = null;
      if (it.billId) {
        const b = state.bills.find((x) => x.id === it.billId); if (!b) continue;
        const m = billMethod(b);
        next = { name: b.name, amount: round2(b.amount), frequency: b.frequency, hint: METHOD_HINTS[m] ? { kind: m, text: METHOD_HINTS[m] } : (it.hint && !METHOD_HINTS[it.hint.kind] ? it.hint : payHint(state.transactions.filter((t) => t.billId === b.id).map((t) => t.description), 'out')) };
      } else if (it.loan && state.loan) {
        next = { name: state.loan.name || 'Home loan', amount: round2(state.loan.repayment + (state.loan.extra || 0)), frequency: state.loan.frequency };
      }
      if (!next) continue;
      let changed = false;
      for (const k of Object.keys(next)) if (JSON.stringify(it[k]) !== JSON.stringify(next[k])) { it[k] = next[k]; changed = true; }
      if (changed) n++;
    }
    return n;
  }
  function switchAddBill(state, billId) {
    const sw = state.switch; const b = state.bills.find((x) => x.id === billId);
    if (!sw || !b || b.frequency === 'once' || sw.items.some((i) => i.billId === billId)) return false;
    const paid = state.transactions.filter((t) => t.billId === billId);
    const key = paid.length ? merchantKey(paid[paid.length - 1].description) : merchantKey(b.name);
    const item = { id: 'b-' + billId.replace(/[^A-Za-z0-9-]/g, '').toLowerCase().slice(0, 50), key: key || '', billId, name: b.name, amount: round2(b.amount), frequency: b.frequency, dir: 'out', hint: payHint(paid.map((t) => t.description), 'out') };
    const m = billMethod(b); if (METHOD_HINTS[m]) item.hint = { kind: m, text: METHOD_HINTS[m] };
    const old = key ? sw.items.findIndex((i) => !i.billId && i.dir === 'out' && i.key === key) : -1;
    if (old >= 0) { const was = sw.items[old].id; if (sw.status[was]) { sw.status[item.id] = sw.status[was]; delete sw.status[was]; } sw.items[old] = item; }
    else sw.items.push(item);
    return true;
  }
  // ---- Switching banks: a checklist of what to move, built from your own payments ----
  // perPerson: on a joint checklist each account holder ticks it separately; the job is done when both have.
  // joint / jointNote: wording for two people.
  const SWITCH_TASKS = [
    { id: 'list', text: 'Ask your new bank to get the 13-month regular payments list from your old bank', note: 'Your old bank has to provide it when your new bank asks. It covers direct debits and direct credits, not card payments or BPAY.' },
    { id: 'compare', text: 'Check that list against the payments below', note: 'The list can miss things and can include arrangements you’ve already cancelled.' },
    { id: 'login', perPerson: true, text: 'Set up online banking and the app for the new account', note: 'Check you can log in and see the account before moving payments.', jointNote: 'Each of you signs in with your own details, so you can both see and pay from the account.' },
    { id: 'pay', perPerson: true, text: 'Give your employer your new BSB and account number', note: 'Ask which pay run it will start from.', joint: 'Give your employers your new BSB and account number', jointNote: 'Each of you, with your own employer. Ask which pay run it will start from.' },
    { id: 'ato', perPerson: true, text: 'Update your bank details with the ATO in myGov', note: 'So tax refunds go to the new account.', jointNote: 'Each of you in your own myGov, so both your tax refunds go to the new account.' },
    { id: 'govt', perPerson: true, text: 'Update Centrelink and Medicare in myGov', note: 'Skip if you don’t get payments or Medicare refunds.', jointNote: 'Each of you in your own myGov. Mark someone “not needed” if they don’t get payments or refunds.' },
    { id: 'health', text: 'Update your health fund’s refund account', note: 'And its direct debit for premiums, if it comes out of this account.', jointNote: 'On a couples or family policy one of you can usually do this for both. Its premium direct debit too.' },
    { id: 'payid', perPerson: true, text: 'Move your PayID to the new account', note: 'Close it at the old bank first, then register it at the new one.', joint: 'Move your PayIDs to the new account', jointNote: 'A PayID belongs to one person’s phone number or email, so each of you moves your own: close it at the old bank first, then register it at the new one.' },
    { id: 'bpay', text: 'Set up your BPAY billers and saved payees again', note: 'They don’t move with the switching service.' },
    { id: 'scheduled', text: 'Set up scheduled transfers again', note: 'Savings, rent, pocket money: anything you set up to repeat.' },
    { id: 'wallet', perPerson: true, text: 'Add your new card to Apple Pay or Google Pay, PayPal and online shops', note: 'Card payments aren’t part of the switching service; each company needs your new card.', joint: 'Add your new cards to Apple Pay or Google Pay, PayPal and online shops', jointNote: 'You each have your own card, so each of you updates the shops and subscriptions on your card.' },
    { id: 'loan', text: 'Check where your home loan repayments come from', note: 'And whether your offset account is linked to the old bank.', needsLoan: true },
    { id: 'buffer', text: 'Leave enough in the old account to cover a couple of months of payments', note: 'So a late direct debit doesn’t bounce and cost you a fee.' },
    { id: 'statements', text: 'Download your old account’s statements', note: 'Keep them for tax records; you lose online access once it’s closed.' },
    { id: 'close', text: 'Close the old account once nothing has come out of it for a month or two', note: 'Move the last of the money across first.', jointNote: 'Move the last of the money across first. Banks usually need both of you to agree to close a joint account.' },
  ];
  function switchPeople(sw) { return sw && Array.isArray(sw.people) && sw.people.length === 2 ? sw.people.map((n, i) => n || 'Person ' + (i + 1)) : []; }
  // A task's status: 'na' for the whole job, else per person on joint per-person jobs (done when everyone is done or not needed).
  function switchTaskState(sw, t) {
    const people = switchPeople(sw); const joint = people.length === 2;
    const whole = sw.tasks[t.id];
    const view = { id: t.id, text: joint && t.joint ? t.joint : t.text, note: joint && t.jointNote ? t.jointNote : t.note, parts: [] };
    if (whole === 'na') return Object.assign(view, { status: 'na' });
    if (!joint || !t.perPerson) return Object.assign(view, { status: whole === 'done' || (t.perPerson && sw.tasks[t.id + ':0'] === 'done') ? 'done' : 'todo' });
    view.parts = people.map((name, i) => ({ key: t.id + ':' + i, name, status: whole === 'done' ? 'done' : sw.tasks[t.id + ':' + i] || 'todo' }));
    const left = view.parts.filter((x) => x.status === 'todo').length;
    view.status = left ? 'todo' : 'done'; view.started = left < view.parts.length;
    return view;
  }
  function payHint(descs, dir) {
    if (dir === 'in') return { kind: 'in', text: 'Money in · give them your new BSB and account number' };
    const d = descs.join(' ').toLowerCase();
    if (/\bbpay\b/.test(d)) return { kind: 'bpay', text: 'BPAY · add the biller in your new bank’s app' };
    if (/direct debit|\bdd\b|\bdebit\b/.test(d)) return { kind: 'dd', text: 'Direct debit · should be on the 13-month list; switch it, or give them your new account details' };
    if (/\b(card|visa|mastercard|eftpos|xx\d{4})\b|\.com\b|\bmelbourne au\b|\bsydney au\b|\bau\b/.test(d)) return { kind: 'card', text: 'Card · give them your new card (not covered by the switching service)' };
    if (/\b(transfer|tfr|osko|payid)\b/.test(d)) return { kind: 'transfer', text: 'Transfer · set it up again in your new bank’s app' };
    return { kind: 'unknown', text: 'Check your statement to see whether it’s a card, direct debit or BPAY payment' };
  }
  // The payments to move: bills, regular payments out, regular money in and the home loan.
  function buildSwitchItems(state, today) {
    const items = []; const seen = new Set();
    const descsFor = (pred) => state.transactions.filter(pred).slice(-6).map((t) => t.description);
    for (const b of state.bills) {
      if (b.frequency === 'once') continue;
      const paid = state.transactions.filter((t) => t.billId === b.id);
      const key = paid.length ? merchantKey(paid[paid.length - 1].description) : merchantKey(b.name);
      if (key) seen.add(key);
      items.push({ id: 'b-' + b.id.replace(/[^A-Za-z0-9-]/g, '').toLowerCase().slice(0, 50), key: key || '', billId: b.id, name: b.name, amount: round2(b.amount), frequency: b.frequency, dir: 'out', hint: METHOD_HINTS[billMethod(b)] ? { kind: billMethod(b), text: METHOD_HINTS[billMethod(b)] } : payHint(paid.map((t) => t.description), 'out') });
    }
    for (const [dir, list] of [['out', findRecurring(state, today, { all: true })], ['in', findRecurring(state, today, { income: true })]]) {
      for (const r of list) {
        if (seen.has(r.key)) continue; seen.add(r.key);
        items.push({ id: (dir === 'in' ? 'i-' : 'r-') + r.key.replace(/[^a-z0-9]+/g, '-').slice(0, 40), key: r.key, name: r.name, amount: r.amount, frequency: r.frequency, dir,
          hint: payHint(descsFor((t) => merchantKey(t.description) === r.key), dir) });
      }
    }
    if (state.loan && state.loan.enabled) items.push({ id: 'loan', key: '', loan: true, name: state.loan.name || 'Home loan', amount: round2(state.loan.repayment + (state.loan.extra || 0)), frequency: state.loan.frequency, dir: 'out', hint: { kind: 'loan', text: 'Loan · ask your lender to take repayments from the new account' } });
    return items;
  }
  function startSwitch(state, opts) {
    const o = opts || {};
    return { started: parseDate(o.started) ? o.started : o.today, people: Array.isArray(o.people) && o.people.length === 2 ? o.people.map((n) => String(n || '').trim().slice(0, 30)) : [], oldName: String(o.oldName || '').slice(0, 40), newName: String(o.newName || '').slice(0, 40),
      newAcct: null, knownAccts: (state.importProfiles || []).map((p) => p.id), items: buildSwitchItems(state, o.today), status: {}, tasks: {} };
  }
  // Adds payments found since the checklist was made; keeps everything you've already ticked.
  function rescanSwitch(state, today) {
    const sw = state.switch; const have = new Set(sw.items.map((i) => i.id)); let added = 0;
    for (const it of buildSwitchItems(state, today)) if (!have.has(it.id)) { sw.items.push(it); added++; }
    return added;
  }
  // Which import layout is the new bank: the one you picked, or the first new layout imported since you started.
  function switchNewAcct(state) {
    const sw = state.switch; if (!sw) return null;
    const profiles = state.importProfiles || [];
    if (sw.newAcct && profiles.some((p) => p.id === sw.newAcct)) return sw.newAcct;
    const fresh = profiles.filter((p) => !sw.knownAccts.includes(p.id));
    return fresh.length ? fresh.sort((a, b) => String(a.lastUsed || '').localeCompare(String(b.lastUsed || '')))[0].id : null;
  }
  function itemMatches(it, t) {
    if (it.loan) return !!t.loan;
    if (it.billId && t.billId === it.billId) return true;
    if (!it.key) return false;
    if ((it.dir === 'in') !== (t.amount > 0)) return false;
    const k = merchantKey(t.description); if (k === it.key) return true;
    const w = rulePatternFor(t.description); return w.length >= 4 && w === rulePatternFor(it.key);
  }
  // For each item: last seen on the new account, last seen anywhere else since you started, and its status.
  function switchProgress(state) {
    const sw = state.switch; if (!sw) return null;
    const acct = switchNewAcct(state); const out = []; let done = 0, open = 0;
    const after = state.transactions.filter((t) => t.date >= sw.started);
    const billById = new Map(state.bills.map((b) => [b.id, b]));
    for (const it0 of sw.items) {
      const bill = it0.billId && billById.get(it0.billId); const m = bill && billMethod(bill);
      const it = m && METHOD_HINTS[m] ? Object.assign({}, it0, { hint: { kind: m, text: METHOD_HINTS[m] } }) : it0;
      let onNew = null, onOld = null;
      for (const t of after) if (itemMatches(it, t)) { if (acct && t.acct === acct) { if (!onNew || t.date > onNew) onNew = t.date; } else if (!onOld || t.date > onOld) onOld = t.date; }
      const set = sw.status[it.id];
      const status = set || (onNew ? 'done' : 'todo');
      if (status === 'todo') open++; else done++;
      out.push({ item: it, onNew, onOld, status, auto: !set && !!onNew });
    }
    const tasks = SWITCH_TASKS.filter((t) => !t.needsLoan || (state.loan && state.loan.enabled)).map((t) => switchTaskState(sw, t));
    const tasksDone = tasks.filter((t) => t.status !== 'todo').length;
    return { acct, rows: out, done, open, tasks, tasksDone, total: out.length + tasks.length, totalDone: done + tasksDone };
  }

  function prettyName(desc) {
    const words = (rulePatternFor(desc) || merchantKey(desc)).split(' ').filter(Boolean);
    return words.map((w) => (w.length <= 3 && w !== 'the' ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ').slice(0, 60) || 'Regular payment';
  }

  // ---- Monthly summary ----
  function monthBoundsKey(key) { const d = parseDate(key + '-01'); const end = new Date(d.getFullYear(), d.getMonth() + 1, 0); return { from: key + '-01', to: iso(end), key }; }
  function shiftMonth(key, n) { return addMonths(key + '-01', n).slice(0, 7); }
  function monthlySummary(state, key, today) {
    const mb = monthBoundsKey(key); const prev = monthBoundsKey(shiftMonth(key, -1));
    const txs = countable(state); const tIds = transferIds(state);
    const cur = totals(txs, mb.from, mb.to), before = totals(txs, prev.from, prev.to);
    const spend = spendByCategory(txs, mb.from, mb.to, state), spendPrev = spendByCategory(txs, prev.from, prev.to, state);
    const avg = {}; for (let i = 1; i <= 3; i++) { const b = monthBoundsKey(shiftMonth(key, -i)); const s = spendByCategory(txs, b.from, b.to, state); for (const k of Object.keys(s)) avg[k] = (avg[k] || 0) + s[k] / 3; }
    const cats = new Map(state.categories.map((c) => [c.id, c]));
    const ids = new Set([...Object.keys(spend), ...Object.keys(spendPrev)]);
    const categories = [...ids].map((id) => { const c = cats.get(id); const now = spend[id] || 0, was = spendPrev[id] || 0;
      return { categoryId: id === 'null' || id === 'undefined' ? null : id, name: c ? c.name : 'Uncategorised', now, was, change: round2(now - was), avg3: round2(avg[id] || 0), limit: c && c.kind === 'spend' ? c.limit || 0 : 0, status: c && c.kind === 'spend' ? budgetStatus(now, c.limit) : 'none' };
    }).filter((r) => r.now > 0 || r.was > 0).sort((a, b) => b.now - a.now || b.was - a.was);
    const changes = categories.filter((r) => (!r.categoryId || (cats.get(r.categoryId) || {}).kind === 'spend') && Math.abs(r.now - r.avg3) >= 20 && r.avg3 > 0).map((r) => Object.assign({ vsAvg: round2(r.now - r.avg3), pct: r.avg3 ? (r.now - r.avg3) / r.avg3 : 0 }, r)).sort((a, b) => Math.abs(b.vsAvg) - Math.abs(a.vsAvg)).slice(0, 4);
    const inMonth = (t) => t.date >= mb.from && t.date <= mb.to;
    const largest = txs.filter((t) => inMonth(t) && t.amount < 0 && !t.loan).sort((a, b) => a.amount - b.amount).slice(0, 5);
    const billsPaid = state.transactions.filter((t) => inMonth(t) && t.billId).map((t) => ({ id: t.id, date: t.date, name: (state.bills.find((b) => b.id === t.billId) || { name: t.description }).name, amount: -t.amount }));
    const stillDue = upcomingBills(state.bills, null, mb.from, daysBetween(mb.from, mb.to)).filter((u) => u.date >= mb.from && u.date <= mb.to && u.first && (!today || u.date <= today || key >= String(today).slice(0, 7)));
    const loanTx = state.transactions.filter((t) => inMonth(t) && t.loan);
    const loan = { paid: round2(loanTx.reduce((s, t) => s - t.amount, 0)), principal: round2(loanTx.reduce((s, t) => s + t.loan.principal, 0)), interest: round2(loanTx.reduce((s, t) => s + t.loan.interest, 0)), count: loanTx.length };
    const tr = state.transactions.filter((t) => inMonth(t) && tIds.has(t.categoryId) && t.amount < 0);
    const uncategorised = state.transactions.filter((t) => inMonth(t) && !t.categoryId).length;
    const hist = superHistory(state.super).filter((h) => h.date <= mb.to);
    const superNow = hist.length ? hist[hist.length - 1] : null; const superBefore = hist.filter((h) => h.date < mb.from).pop() || null;
    return { key, from: mb.from, to: mb.to, totals: cur, previous: before, savingsRate: cur.moneyIn > 0 ? cur.net / cur.moneyIn : null, categories, changes, largest, billsPaid, stillDue, loan,
      transfers: { count: tr.length, amount: round2(tr.reduce((s, t) => s - t.amount, 0)) }, uncategorised, count: txs.filter(inMonth).length,
      super: superNow && superBefore && superNow.date >= mb.from ? { from: superBefore.balance, to: superNow.balance, change: round2(superNow.balance - superBefore.balance) } : null };
  }
  function monthsWithData(state) { return [...new Set(state.transactions.map((t) => t.date.slice(0, 7)))].sort().reverse(); }

  // ---- Update check ----
  // Compares version strings like "0.8.0" and "v0.10.1". Returns 1 if a is newer, -1 if older, 0 if the same.
  function compareVersions(a, b) {
    const p = (v) => String(v || '').replace(/^v/, '').split('-')[0].split('.').map((x) => parseInt(x, 10) || 0);
    const x = p(a), y = p(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) > (y[i] || 0)) return 1; if ((x[i] || 0) < (y[i] || 0)) return -1; } return 0;
  }

  function normaliseRules(list, catIds) {
    const seen = new Set();
    return (Array.isArray(list) ? list : []).filter((r) => r && idOk(r.id) && typeof r.pattern === 'string' && catIds.has(r.categoryId)).map((r) => { const x = { id: r.id, pattern: r.pattern.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), categoryId: r.categoryId }; if (typeof r.keep === 'string' && r.keep === x.pattern) x.keep = x.pattern; return x; })
      .filter((r) => r.pattern.length >= 2 && !seen.has(r.pattern) && seen.add(r.pattern)).slice(0, 1000);
  }

  // ---- Validate anything loaded or imported ----
  const str = (v, max = 80) => String(v == null ? '' : v).slice(0, max);
  const num = (v, lo = -1e9, hi = 1e9) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0; };
  // A house photo is only ever a JPEG, PNG or WebP image as a data: URL, so nothing else can sneak in through it.
  const validPhoto = (v) => typeof v === 'string' && v.length <= PHOTO_MAX_CHARS && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);
  const idOk = (v) => /^[A-Za-z0-9_-]{1,40}$/.test(String(v));
  // Dashboard layouts: per page, widgets in order with a width in twelfths (3, 4, 6, 8, 9 or 12),
  // a height in 40px steps (0 = fit the content) and whether it's hidden.
  const LAYOUT_WIDTHS = [3, 4, 6, 8, 9, 12];
  function normaliseLayouts(l) {
    const out = {}; if (!l || typeof l !== 'object') return out;
    for (const page of ['overview']) {
      if (!Array.isArray(l[page])) continue; const seen = new Set();
      out[page] = l[page].filter((x) => x && typeof x.id === 'string' && /^[a-z]+(:[A-Za-z0-9_-]{1,40})?$/.test(x.id) && !seen.has(x.id) && seen.add(x.id)).slice(0, 60)
        .map((x) => ({ id: x.id, w: LAYOUT_WIDTHS.includes(x.w) ? x.w : 6, h: Number.isInteger(x.h) && x.h >= 3 && x.h <= 30 ? x.h : 0, hidden: !!x.hidden }));
    }
    return out;
  }
  function normaliseSwitch(sw, profiles) {
    if (!sw || typeof sw !== 'object' || !parseDate(sw.started)) return null;
    const txt = (v, n) => String(v == null ? '' : v).slice(0, n);
    const ids = new Set(profiles.map((p) => p.id)); const okStatus = (v) => v === 'done' || v === 'na' || v === 'todo';
    const items = (Array.isArray(sw.items) ? sw.items : []).filter((i) => i && typeof i.id === 'string' && /^[a-z0-9-]{1,60}$/.test(i.id)).slice(0, 300).map((i) => {
      const r = { id: i.id, key: typeof i.key === 'string' && /^[a-z0-9& ]{0,60}$/.test(i.key) ? i.key : '', name: txt(i.name, 60), amount: round2(Math.abs(Number(i.amount) || 0)),
        frequency: FREQS[i.frequency] ? i.frequency : 'monthly', dir: i.dir === 'in' ? 'in' : 'out',
        hint: { kind: txt(i.hint && i.hint.kind, 12), text: txt(i.hint && i.hint.text, 160) } };
      if (typeof i.billId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(i.billId)) r.billId = i.billId;
      if (i.loan) r.loan = true; if (i.manual) r.manual = true;
      return r;
    });
    const map = (m, keys, keepTodo) => { const out = {}; if (m && typeof m === 'object') for (const k of Object.keys(m)) if (keys.has(k) && okStatus(m[k]) && (keepTodo || m[k] !== 'todo')) out[k] = m[k]; return out; };
    return { started: sw.started, oldName: txt(sw.oldName, 40), newName: txt(sw.newName, 40), newAcct: ids.has(sw.newAcct) ? sw.newAcct : null,
      knownAccts: (Array.isArray(sw.knownAccts) ? sw.knownAccts : []).filter((x) => typeof x === 'string').slice(0, 30),
      people: Array.isArray(sw.people) && sw.people.length === 2 ? sw.people.map((n) => txt(n, 30)) : [],
      items, status: map(sw.status, new Set(items.map((i) => i.id)), true),
      tasks: map(sw.tasks, new Set(SWITCH_TASKS.flatMap((t) => (t.perPerson ? [t.id, t.id + ':0', t.id + ':1'] : [t.id])))) };
  }
  function normaliseState(o) {
    if (!o || typeof o !== 'object') throw new Error('That file isn’t a Budget Board backup.');
    const s = o.settings || {};
    const settings = { currency: /^[A-Z]{3}$/.test(s.currency) ? s.currency : 'AUD', monthlyIncome: num(s.monthlyIncome, 0), overviewPeriod: OVERVIEW_PERIODS[s.overviewPeriod] ? s.overviewPeriod : 'month', billView: s.billView === 'month' ? 'month' : 'list', layouts: normaliseLayouts(s.layouts) };
    const categories = (Array.isArray(o.categories) ? o.categories : []).filter((c) => c && idOk(c.id)).slice(0, 60).map((c) => ({
      id: c.id, name: str(c.name, 40) || 'Unnamed', kind: ['spend', 'income', 'loan', 'transfer'].includes(c.kind) ? c.kind : 'spend', limit: num(c.limit, 0), slot: Math.round(num(c.slot, 0, SLOTS)),
      parentId: typeof c.parentId === 'string' ? c.parentId : null,
    }));
    // Subcategories: one level deep, same kind as the parent (spending or income only), same colour as the parent.
    { const byId = new Map(categories.map((c) => [c.id, c]));
      for (const c of categories) {
        const p = c.parentId && byId.get(c.parentId);
        if (!p || p.id === c.id || p.parentId && byId.get(p.parentId) || !['spend', 'income'].includes(c.kind) || p.kind !== c.kind) c.parentId = null;
      }
      for (const c of categories) { if (c.parentId) { const p = byId.get(c.parentId); if (p.parentId) c.parentId = null; else c.slot = p.slot; } if (!c.parentId) delete c.parentId; } }
    // 0.8.0 added a Transfers category; older data gets one.
    if (!categories.some((c) => c.kind === 'transfer') && !categories.some((c) => c.id === 'transfer')) categories.push({ id: 'transfer', name: 'Transfers', kind: 'transfer', limit: 0, slot: 0 });
    const catIds = new Set(categories.map((c) => c.id));
    const bills = (Array.isArray(o.bills) ? o.bills : []).filter((b) => b && idOk(b.id)).slice(0, 200).map((b) => ({
      id: b.id, name: str(b.name, 60) || 'Bill', amount: num(b.amount, 0), frequency: FREQS[b.frequency] ? b.frequency : 'monthly',
      nextDue: parseDate(b.nextDue) ? b.nextDue : null, categoryId: catIds.has(b.categoryId) ? b.categoryId : null, method: billMethod(b), autopay: PAY_METHODS[billMethod(b)].auto,
    }));
    const l = o.loan || {};
    const loan = { enabled: !!l.enabled, name: str(l.name, 60) || 'Home loan', balance: num(l.balance, 0), originalBalance: num(l.originalBalance, 0), rate: num(l.rate, 0, 30),
      frequency: LOAN_FREQS.includes(l.frequency) ? l.frequency : 'monthly', repayment: num(l.repayment, 0), offset: num(l.offset, 0), extra: num(l.extra, 0),
      nextDue: parseDate(l.nextDue) ? l.nextDue : null, categoryId: catIds.has(l.categoryId) ? l.categoryId : null, photo: validPhoto(l.photo) ? l.photo : null };
    const transactions = (Array.isArray(o.transactions) ? o.transactions : []).filter((t) => t && idOk(t.id) && parseDate(t.date)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, MAX_TRANSACTIONS).map((t) => {
      const r = { id: t.id, date: t.date, description: str(t.description, 80), amount: round2(num(t.amount)), categoryId: catIds.has(t.categoryId) ? t.categoryId : null };
      if (t.billId && idOk(t.billId)) r.billId = t.billId;
      if (t.acct && idOk(t.acct)) r.acct = t.acct;
      if (t.loan && typeof t.loan === 'object') r.loan = { interest: round2(num(t.loan.interest)), principal: round2(num(t.loan.principal)) };
      return r;
    });
    const charts = (Array.isArray(o.charts) ? o.charts : []).filter((c) => c && idOk(c.id) && CHART_SOURCES[c.source]).slice(0, 24).map((c) => ({
      id: c.id, title: str(c.title, 60), source: c.source, real: c.real !== false, type: CHART_SOURCES[c.source].types.includes(c.type) ? c.type : CHART_SOURCES[c.source].types[0], months: Math.round(num(c.months, 1, 24)) || 6, subs: c.subs === true && !!CHART_SOURCES[c.source].subs,
    }));
    const su = o.super && typeof o.super === 'object' ? o.super : {};
    const sp = su.profile && typeof su.profile === 'object' ? su.profile : null;
    const thisYear = new Date().getFullYear();
    const profile = sp ? {
      birthYear: Math.round(num(sp.birthYear, 1920, thisYear - 14)) || thisYear - 35, retireAge: Math.round(num(sp.retireAge, 40, 80)) || 67,
      balance: round2(num(sp.balance, 0, 1e9)), balanceDate: parseDate(sp.balanceDate) ? sp.balanceDate : null,
      salary: round2(num(sp.salary, 0, 1e8)), salarySacrifice: round2(num(sp.salarySacrifice, 0, 1e7)), afterTax: round2(num(sp.afterTax, 0, 1e7)),
      feePct: num(sp.feePct, 0, 5), feeFixed: round2(num(sp.feeFixed, 0, 100000)), insurance: round2(num(sp.insurance, 0, 100000)),
      household: sp.household === 'couple' ? 'couple' : 'single', fund: str(sp.fund, 60),
    } : null;
    const ov = {}; const so = su.overrides && typeof su.overrides === 'object' ? su.overrides : {};
    for (const k of Object.keys(SUPER_RATE_KEYS)) { const v = Number(so[k]); if (so[k] !== null && so[k] !== '' && Number.isFinite(v) && v >= SUPER_RATE_KEYS[k].min && v <= SUPER_RATE_KEYS[k].max) ov[k] = v; }
    const history = (Array.isArray(su.history) ? su.history : []).filter((h) => h && idOk(h.id) && parseDate(h.date)).slice(0, 600)
      .map((h) => ({ id: h.id, date: h.date, balance: round2(num(h.balance, 0, 1e9)), note: str(h.note, 60) }));
    const superState = { profile, overrides: ov, history, returnPreset: SUPER_RETURNS[su.returnPreset] ? su.returnPreset : 'balanced' };
    const rules = normaliseRules(o.rules, catIds);
    const importProfiles = (Array.isArray(o.importProfiles) ? o.importProfiles : []).filter((p) => p && idOk(p.id) && typeof p.signature === 'string' && p.map && typeof p.map === 'object').slice(0, 30)
      .map((p) => ({ id: p.id, signature: p.signature.slice(0, 500), name: str(p.name, 40) || 'Bank file', map: cleanMap(p.map), lastUsed: parseDate(p.lastUsed) ? p.lastUsed : null }));
    const dz = o.dismissed && typeof o.dismissed === 'object' ? o.dismissed : {};
    const dismissed = { recurring: (Array.isArray(dz.recurring) ? dz.recurring : []).filter((k) => typeof k === 'string' && /^[a-z& ]{1,60}$/.test(k)).slice(0, 500) };
    const switchState = normaliseSwitch(o.switch, importProfiles);
    const out = { version: 1, settings, categories, bills, loan, transactions, charts, super: superState, rules, importProfiles, dismissed, switch: switchState, isExample: !!o.isExample };
    syncSwitchItems(out);
    return out;
  }

  // ---- Example data (deterministic for a given date) ----
  function rng(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }
  function defaultCategories() {
    return [
      { id: 'loan', name: 'Home loan', kind: 'loan', limit: 0, slot: 1 },
      { id: 'groceries', name: 'Groceries', kind: 'spend', limit: 0, slot: 2 },
      { id: 'utilities', name: 'Bills & utilities', kind: 'spend', limit: 0, slot: 3 },
      { id: 'transport', name: 'Transport', kind: 'spend', limit: 0, slot: 4 },
      { id: 'eating', name: 'Eating out', kind: 'spend', limit: 0, slot: 5 },
      { id: 'subs', name: 'Subscriptions', kind: 'spend', limit: 0, slot: 6 },
      { id: 'insurance', name: 'Insurance', kind: 'spend', limit: 0, slot: 7 },
      { id: 'health', name: 'Health', kind: 'spend', limit: 0, slot: 8 },
      { id: 'income', name: 'Income', kind: 'income', limit: 0, slot: 0 },
      { id: 'transfer', name: 'Transfers', kind: 'transfer', limit: 0, slot: 0 },
    ];
  }
  function defaultCharts() {
    return [
      { id: 'c1', title: 'Money in vs money out', source: 'cashflow', type: 'bar', months: 6 },
      { id: 'c2', title: 'Where the money went this month', source: 'byCategory', type: 'hbar', months: 1 },
      { id: 'c3', title: 'Home loan balance forecast', source: 'loanForecast', type: 'line', months: 0 },
      { id: 'c4', title: 'Super at retirement', source: 'superProjection', type: 'line', months: 0 },
    ];
  }
  function emptyState() {
    return { version: 1, settings: { currency: 'AUD', monthlyIncome: 0, overviewPeriod: 'month' }, categories: defaultCategories(), bills: [],
      loan: { enabled: false, name: 'Home loan', balance: 0, originalBalance: 0, rate: 6, frequency: 'fortnightly', repayment: 0, offset: 0, extra: 0, nextDue: null, categoryId: 'loan', photo: null },
      transactions: [], charts: defaultCharts(), super: { profile: null, overrides: {}, history: [], returnPreset: 'balanced' }, rules: [], importProfiles: [], dismissed: { recurring: [] }, switch: null, isExample: false };
  }
  const EXAMPLE_LIMITS = { groceries: 900, transport: 350, eating: 300, health: 150 };
  function exampleState(today) {
    const st = emptyState(); st.isExample = true; st.settings.monthlyIncome = 8340;
    for (const c of st.categories) c.limit = EXAMPLE_LIMITS[c.id] || 0;
    const rand = rng(42); const start = monthBounds(today, 5).from; let n = 0;
    const tx = (date, description, amount, categoryId, extra) => { if (date <= today) st.transactions.push(Object.assign({ id: 't' + (++n), date, description, amount: round2(amount), categoryId }, extra || {})); };
    // Salary, fortnightly
    for (let d = addDays(start, 3); d <= today; d = addDays(d, 14)) tx(d, 'Salary — Brightwater Pty Ltd', 3850, 'income');
    // Monthly transfer to savings (left out of spending) and a subscription that isn't set up as a bill yet
    for (let d = addDays(start, 4); d <= today; d = addMonths(d, 1)) { tx(d, 'Transfer to Savings xx4421', -600, 'transfer'); tx(d, 'Transfer from Everyday xx1187', 600, 'transfer'); }
    for (let d = addDays(start, 17); d <= today; d = addMonths(d, 1)) tx(d, 'SPOTIFY P1A2B3 SYDNEY', -13.99, 'subs');
    // Weekly-ish spending
    for (let d = start; d <= today; d = addDays(d, 1)) {
      const dow = parseDate(d).getDay();
      if (dow === 6) tx(d, ['Woolworths', 'Coles', 'Aldi'][Math.floor(rand() * 3)], -(150 + rand() * 70), 'groceries');
      if (dow === 3 && rand() < 0.6) tx(d, 'Local grocer', -(25 + rand() * 30), 'groceries');
      if (dow === 1) tx(d, 'Fuel — Ampol', -(62 + rand() * 22), 'transport');
      if (dow === 5 && rand() < 0.7) tx(d, ['Thai Garden', 'Pizza night', 'Café Rosso', 'Sushi Train'][Math.floor(rand() * 4)], -(38 + rand() * 60), 'eating');
      if (dow === 2 && rand() < 0.25) tx(d, 'Pharmacy', -(18 + rand() * 40), 'health');
      if (dow === 4 && rand() < 0.3) tx(d, 'Opal top-up', -40, 'transport');
    }
    // Bills
    const bills = [
      { id: 'b1', name: 'Electricity', amount: 312.4, frequency: 'quarterly', categoryId: 'utilities', autopay: false, offset: 9 },
      { id: 'b2', name: 'Internet', amount: 85, frequency: 'monthly', categoryId: 'utilities', autopay: true, offset: 12 },
      { id: 'b3', name: 'Mobile phones', amount: 70, frequency: 'monthly', categoryId: 'utilities', autopay: true, offset: 20 },
      { id: 'b4', name: 'Water', amount: 198.6, frequency: 'quarterly', categoryId: 'utilities', autopay: false, offset: 40 },
      { id: 'b5', name: 'Streaming', amount: 26.99, frequency: 'monthly', categoryId: 'subs', autopay: true, method: 'card', offset: 5 },
      { id: 'b6', name: 'Gym membership', amount: 24.95, frequency: 'weekly', categoryId: 'health', autopay: true, offset: 2 },
      { id: 'b7', name: 'Car insurance', amount: 1146, frequency: 'yearly', categoryId: 'insurance', autopay: false, offset: 150 },
      { id: 'b8', name: 'Health insurance', amount: 268.3, frequency: 'monthly', categoryId: 'insurance', autopay: true, offset: 15 },
      { id: 'b9', name: 'Council rates', amount: 485, frequency: 'quarterly', categoryId: 'utilities', autopay: false, offset: 75 },
    ];
    for (const b of bills) {
      let d = addDays(start, b.offset % 28);
      while (d <= today) { if (b.frequency !== 'yearly') tx(d, b.name, -b.amount, b.categoryId, { billId: b.id }); d = advance(d, b.frequency); }
      if (b.frequency === 'yearly') d = addDays(today, b.offset);
      st.bills.push({ id: b.id, name: b.name, amount: b.amount, frequency: b.frequency, nextDue: d, categoryId: b.categoryId, method: b.method || (b.autopay ? 'dd' : 'manual'), autopay: b.autopay });
    }
    // Home loan: fortnightly repayments, offset account
    const loan = Object.assign(st.loan, { enabled: true, name: 'Home loan — variable', balance: 548000, originalBalance: 620000, rate: 6.09, frequency: 'fortnightly', offset: 18500, extra: 0, categoryId: 'loan' });
    loan.repayment = minRepayment(loan.balance, loan.rate, 26.5, 'fortnightly');
    let d = addDays(start, 6);
    while (d <= today) { const p = applyRepayment(loan, loan.repayment); tx(d, 'Home loan repayment', -loan.repayment, 'loan', { loan: { interest: p.interest, principal: p.principal } }); loan.balance = p.balanceAfter; d = addDays(d, 14); }
    loan.nextDue = d;
    // Super: a 35-year-old on $105,000 in a balanced option, with statement balances every six months.
    const y = parseDate(today).getFullYear();
    st.super = { returnPreset: 'balanced', overrides: {}, history: [], profile: { birthYear: y - 35, retireAge: 67, balance: 98400, balanceDate: monthBounds(today, 1).to, salary: 105000, salarySacrifice: 0, afterTax: 0, feePct: 0.10, feeFixed: 78, insurance: 290, household: 'single', fund: 'Example Super Fund' } };
    const hist = [[24, 62100], [18, 70300], [12, 78950], [6, 88600], [1, 98400]];
    hist.forEach(([back, bal], i) => st.super.history.push({ id: 'sh' + i, date: monthBounds(today, back).to, balance: bal, note: 'Statement' }));
    st.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return st;
  }

  function toCSV(state) {
    const cats = new Map(state.categories.map((c) => [c.id, c.name]));
    const q = (v) => { const s = String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const rows = [['Date', 'Description', 'Category', 'Amount']];
    for (const t of state.transactions) rows.push([t.date, t.description, cats.get(t.categoryId) || '', t.amount.toFixed(2)]);
    return rows.map((r, i) => r.map((v, j) => (i > 0 && j === 3 ? v : q(v))).join(',')).join('\n');
  }

  return { shopKey, shopName, shopTotals, periodTotals, syncSwitchItems, broadRules, stepBack, removeRepayment, LAYOUT_WIDTHS, normaliseLayouts, monthCalendar, PAY_METHODS, billMethod, ruleFor, applyRules, billPresetFor, switchAddBill, familyIds, rollUp, budgetTotal, switchPeople, startSwitch, rescanSwitch, switchProgress, OVERVIEW_PERIODS, periodBounds, perPeriod, shortRange, FREQS, LOAN_FREQS, CHART_SOURCES, UPCOMING_DAYS, SOON_DAYS, parseDate, iso, addDays, addMonths, daysBetween, advance, monthKey, monthBounds, round2, monthlyEquivalent, upcomingBills, billsMonthlyTotal, minRepayment, periodInterest, applyRepayment, projectLoan, totals, spendByCategory, budgetStatus, summary, nextSlot, chartData, transferIds, countable, looksLikeTransfer, csvSignature, findProfile, applyImport, findRecurring, prettyName, monthlySummary, monthsWithData, shiftMonth, compareVersions, parseCSV, parseBankDate, parseAmount, guessMapping, rowsToItems, merchantKey, rulePatternFor, categoriseContext, categorise, prepareImport, SUPER_FACTS, SUPER_RETURNS, SUPER_RATE_KEYS, projectSuper, superIncome, superCapCheck, superHistory, superChecks, validPhoto, PHOTO_MAX_CHARS, normaliseState, emptyState, exampleState, toCSV };
})();
if (typeof module !== 'undefined') module.exports = BudgetLogic;
