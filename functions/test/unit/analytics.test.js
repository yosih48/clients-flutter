'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, filterCalls, profitOf } = require('../../agent/analytics');

const row = (o) => ({ callNumber: null, clientId: 'c', client: 'דני', details: 'x', serviceType: 'טיפול מרחוק', status: 'done', paid: false, amount: 0, profit: 0, day: '2026-12-01', source: 'app', ...o });
const rows = [
  row({ callNumber: 101, client: 'דני כהן', status: 'done', paid: false, amount: 300, profit: 250, day: '2026-11-10' }),
  row({ callNumber: 102, client: 'דני כהן', status: 'done', paid: true, amount: 200, profit: 200, day: '2026-12-02' }),
  row({ callNumber: 103, client: 'רותי לוי', status: 'open', paid: false, amount: 0, day: '2026-12-05', source: 'whatsapp', serviceType: 'בית הלקוח' }),
  row({ callNumber: 104, client: 'רותי לוי', status: 'done', paid: false, amount: 150.5, profit: 100, day: '2026-12-06' }),
  row({ callNumber: 105, client: 'משה', status: 'in_progress', paid: false, amount: 0, day: null }),
];

test('debts: done and unpaid', () => {
  const r = buildReport(rows, { status: 'done', paid: false });
  assert.equal(r.totals.count, 2);
  assert.equal(r.totals.unpaidAmount, 450.5);
});

test('totals, averages and status counts over everything', () => {
  const t = buildReport(rows, {}).totals;
  assert.equal(t.count, 5);
  assert.equal(t.amount, 650.5);
  assert.equal(t.avgAmount, 130.1);
  assert.equal(t.paidAmount, 200);
  assert.deepEqual(t.byStatus, { open: 1, in_progress: 1, done: 3 });
  assert.equal(t.profit, 550);
});

test('date range is inclusive and skips calls without a date', () => {
  const r = buildReport(rows, { fromDate: '2026-12-01', toDate: '2026-12-05' });
  assert.deepEqual(filterCalls(rows, { fromDate: '2026-12-01', toDate: '2026-12-05' }).map((x) => x.callNumber), [102, 103]);
  assert.equal(r.firstCallDay, '2026-12-02');
  assert.equal(r.lastCallDay, '2026-12-05');
  // Malformed dates are ignored, not guessed.
  assert.equal(filterCalls(rows, { fromDate: 'last month' }).length, 5);
});

test('grouping by month (chronological) and by client (largest first)', () => {
  const byMonth = buildReport(rows, { groupBy: 'month' }).groups;
  assert.deepEqual(byMonth.map((g) => [g.key, g.count]), [['2026-11', 1], ['2026-12', 3], ['ללא תאריך', 1]]);
  const byClient = buildReport(rows, { groupBy: 'client', status: 'done', paid: false }).groups;
  assert.deepEqual(byClient.map((g) => [g.key, g.unpaidAmount]), [['דני כהן', 300], ['רותי לוי', 150.5]]);
});

test('other filters and the call list', () => {
  assert.equal(buildReport(rows, { client: 'רותי' }).totals.count, 2);
  assert.equal(buildReport(rows, { source: 'whatsapp' }).totals.count, 1);
  assert.equal(buildReport(rows, { serviceType: 'בית הלקוח' }).totals.count, 1);
  assert.equal(buildReport(rows, { status: 'not_done' }).totals.count, 2);
  const r = buildReport(rows, { includeCalls: true, status: 'done' });
  assert.deepEqual(r.calls.map((c) => c.callNumber), [104, 102, 101]);
  assert.equal(r.callsTruncated, false);
  assert.equal(buildReport(rows, {}).calls, undefined);
});

test('profit = extraPayment minus parts cost', () => {
  assert.equal(profitOf({ extraPayment: 400, products: [{ price: 120 }, { price: '30' }] }), 250);
  assert.equal(profitOf({}), 0);
});
