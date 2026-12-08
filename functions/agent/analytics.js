'use strict';

const repo = require('./repo');
const { israelDayKey } = require('./hours');
const { short, callNumberOf } = require('./format');

/**
 * Read-only business data for the owner chat: every call of the owner,
 * filtered and aggregated here (the model gets totals, not raw rows to add
 * up). Money fields, as the app stores them:
 *   amount  = extraPayment  (as the app's income screen counts it)
 *   profit  = extraPayment − parts cost (as the app's client screen shows it)
 */

const num = (v) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;

function profitOf(call) {
  const parts = Array.isArray(call.products) ? call.products.reduce((a, p) => a + num(p && p.price), 0) : 0;
  return num(call.extraPayment) - parts;
}

/** All calls of `uid` as compact rows. Walks clients (no collection-group index needed). */
async function loadAllCalls(db, uid) {
  const clients = await repo.clientsCol(db, uid).get();
  const rows = [];
  for (const c of clients.docs) {
    const client = c.data();
    const calls = await c.ref.collection('calls').get();
    for (const d of calls.docs) {
      const x = d.data();
      const ts = num(x.timestamp);
      rows.push({
        callNumber: callNumberOf(x),
        clientId: c.id,
        client: typeof client.name === 'string' ? client.name : x.clientName || '',
        details: typeof x.call === 'string' ? x.call : '',
        serviceType: typeof x.type === 'string' ? x.type : '',
        status: x.done === true ? 'done' : x.inProgress === true ? 'in_progress' : 'open',
        paid: x.paid === true,
        amount: num(x.extraPayment),
        profit: profitOf(x),
        day: ts > 0 ? israelDayKey(new Date(ts)) : null,
        source: x.source === 'whatsapp' ? 'whatsapp' : 'app',
      });
    }
  }
  return rows;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Apply the tool's filters. Unknown / malformed filters are ignored, not guessed. */
function filterCalls(rows, f = {}) {
  const status = ['open', 'in_progress', 'done', 'not_done'].includes(f.status) ? f.status : 'all';
  const client = typeof f.client === 'string' ? f.client.trim().toLowerCase() : '';
  const from = typeof f.fromDate === 'string' && DAY_RE.test(f.fromDate) ? f.fromDate : null;
  const to = typeof f.toDate === 'string' && DAY_RE.test(f.toDate) ? f.toDate : null;
  return rows.filter((r) => {
    if (status === 'not_done' ? r.status === 'done' : status !== 'all' && r.status !== status) return false;
    if (f.paid === true && !r.paid) return false;
    if (f.paid === false && r.paid) return false;
    if (client && !r.client.toLowerCase().includes(client)) return false;
    if (typeof f.serviceType === 'string' && f.serviceType && r.serviceType !== f.serviceType) return false;
    if (f.source === 'whatsapp' && r.source !== 'whatsapp') return false;
    if ((from || to) && !r.day) return false;
    if (from && r.day < from) return false;
    if (to && r.day > to) return false;
    return true;
  });
}

function totals(rows) {
  const amount = rows.reduce((a, r) => a + r.amount, 0);
  const unpaid = rows.filter((r) => !r.paid);
  return {
    count: rows.length,
    amount: round2(amount),
    avgAmount: rows.length ? round2(amount / rows.length) : 0,
    paidCount: rows.length - unpaid.length,
    paidAmount: round2(rows.filter((r) => r.paid).reduce((a, r) => a + r.amount, 0)),
    unpaidCount: unpaid.length,
    unpaidAmount: round2(unpaid.reduce((a, r) => a + r.amount, 0)),
    profit: round2(rows.reduce((a, r) => a + r.profit, 0)),
    byStatus: {
      open: rows.filter((r) => r.status === 'open').length,
      in_progress: rows.filter((r) => r.status === 'in_progress').length,
      done: rows.filter((r) => r.status === 'done').length,
    },
  };
}

const GROUP_KEYS = {
  month: (r) => (r.day ? r.day.slice(0, 7) : 'ללא תאריך'),
  client: (r) => r.client || 'ללא שם',
  serviceType: (r) => r.serviceType || 'לא צוין',
  status: (r) => r.status,
};

const MAX_GROUPS = 40;
const MAX_LIST = 30;

/**
 * Report for the owner: totals, optional groups (largest first, or by month
 * order), and a short list of matching calls (newest first).
 */
function buildReport(rows, args = {}) {
  const matched = filterCalls(rows, args);
  const report = { filters: args, totals: totals(matched), firstCallDay: null, lastCallDay: null };
  const days = matched.map((r) => r.day).filter(Boolean).sort();
  if (days.length) {
    report.firstCallDay = days[0];
    report.lastCallDay = days[days.length - 1];
  }
  const keyOf = GROUP_KEYS[args.groupBy];
  if (keyOf) {
    const groups = new Map();
    for (const r of matched) {
      const k = keyOf(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    let list = [...groups.entries()].map(([key, rs]) => {
      const t = totals(rs);
      return { key, count: t.count, amount: t.amount, avgAmount: t.avgAmount, unpaidCount: t.unpaidCount, unpaidAmount: t.unpaidAmount, profit: t.profit };
    });
    list.sort(args.groupBy === 'month' ? (a, b) => a.key.localeCompare(b.key) : (a, b) => b.count - a.count || b.amount - a.amount);
    report.groupCount = list.length;
    if (list.length > MAX_GROUPS) list = args.groupBy === 'month' ? list.slice(-MAX_GROUPS) : list.slice(0, MAX_GROUPS);
    report.groups = list;
  }
  if (args.includeCalls === true) {
    report.calls = matched
      .slice()
      .sort((a, b) => (b.day || '').localeCompare(a.day || ''))
      .slice(0, MAX_LIST)
      .map((r) => ({
        callNumber: r.callNumber,
        client: short(r.client, 30),
        details: short(r.details, 80),
        status: r.status,
        paid: r.paid,
        amount: r.amount,
        day: r.day,
      }));
    report.callsTruncated = matched.length > MAX_LIST;
  }
  return report;
}

/** Clients matching a name/phone search, with their call stats. */
async function findClients(db, uid, query) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const digits = q.replace(/\D/g, '');
  const snap = await repo.clientsCol(db, uid).get();
  const matches = snap.docs.filter((d) => {
    const c = d.data();
    if (!q) return true;
    const name = typeof c.name === 'string' ? c.name.toLowerCase() : '';
    const phone = String(c.phone ?? '').replace(/\D/g, '');
    return name.includes(q) || (digits.length >= 4 && phone.includes(digits));
  });
  const out = [];
  for (const d of matches.slice(0, 15)) {
    const c = d.data();
    const calls = (await d.ref.collection('calls').get()).docs.map((x) => x.data());
    const unpaid = calls.filter((x) => x.paid !== true);
    const lastTs = calls.reduce((m, x) => Math.max(m, num(x.timestamp)), 0);
    out.push({
      name: c.name || '',
      phone: c.phone || '',
      email: c.email || '',
      address: c.address || '',
      calls: calls.length,
      openCalls: calls.filter((x) => x.done !== true).length,
      unpaidCount: unpaid.length,
      unpaidAmount: round2(unpaid.reduce((a, x) => a + num(x.extraPayment), 0)),
      lastCallDay: lastTs > 0 ? israelDayKey(new Date(lastTs)) : null,
    });
  }
  return { total: matches.length, clients: out, truncated: matches.length > out.length };
}

module.exports = { loadAllCalls, filterCalls, totals, buildReport, findClients, profitOf };
