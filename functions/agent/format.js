'use strict';

const { MESSAGES, LIMITS } = require('./constants');

const DAY_MS = 24 * 60 * 60 * 1000;

/** One line, at most `n` chars (with an ellipsis). */
function short(text, n = 50) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1).trim()}…` : s;
}

/** 350 -> '350', 99.5 -> '99.50'. Null for non-positive / non-numbers. */
function formatAmount(v) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function daysOpen(call, now) {
  const t = Number(call.timestamp);
  if (!Number.isFinite(t) || t <= 0) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

function ageLabel(days) {
  if (days === null) return '';
  if (days === 0) return 'היום';
  if (days === 1) return 'יום אחד';
  return `${days} ימים`;
}

const statusLabel = (call) => (call.inProgress === true ? 'בעבודה' : 'פתוחה');

const callNumberOf = (call) => (Number.isInteger(call && call.callNumber) ? call.callNumber : null);

/** How the customer is told which call: 'קריאה מספר 101'. */
function customerCallLabel(call) {
  const n = callNumberOf(call);
  return n ? `קריאה מספר ${n}` : 'הקריאה שלך';
}

/**
 * Customer status-update text; `done` adds the payment request when unpaid,
 * or the payment confirmation when already paid.
 */
function proactiveText(event, call, config) {
  const label = customerCallLabel(call);
  if (event === 'in_progress') return MESSAGES.PROACTIVE_IN_PROGRESS.replace('{call}', label);
  if (event === 'paid') {
    const paidAmount = formatAmount(call.payment);
    return MESSAGES.PROACTIVE_PAID.replace('{amount}', paidAmount ? ` של ${paidAmount} ₪` : '').replace('{call}', label);
  }
  const lines = [MESSAGES.PROACTIVE_DONE.replace('{call}', label)];
  if (call.paid === true) lines.push(MESSAGES.PAID_WITH_DONE);
  const amount = call.paid === true ? null : formatAmount(call.payment);
  if (amount) {
    lines.push(
      config.paymentLink
        ? MESSAGES.PAYMENT_WITH_LINK.replace('{amount}', amount).replace('{label}', config.paymentLabel).replace('{link}', config.paymentLink)
        : MESSAGES.PAYMENT_NO_LINK.replace('{amount}', amount),
    );
  }
  return lines.join('\n');
}

/** '• דני כהן — המדפסת לא מדפיסה (3 ימים)' */
function callLine(call, now) {
  const age = ageLabel(daysOpen(call, now));
  const n = callNumberOf(call);
  return `• ${n ? `#${n} ` : ''}${short(call.clientName, 25) || 'ללא שם'} — ${short(call.call, 50)}${age ? ` (${age})` : ''}`;
}

/** Morning summary for the owner. */
function summaryText(calls, now) {
  if (calls.length === 0) return 'בוקר טוב! אין קריאות פתוחות היום.';
  const inProgress = calls.filter((c) => c.inProgress === true);
  const open = calls.filter((c) => c.inProgress !== true);
  const lines = [`בוקר טוב! יש ${calls.length} קריאות שלא הסתיימו.`];
  let budget = LIMITS.MAX_LISTED_CALLS;
  const section = (title, list) => {
    if (list.length === 0) return;
    lines.push('', `*${title} (${list.length}):*`);
    for (const c of list.slice(0, Math.max(0, budget))) lines.push(callLine(c, now));
    if (list.length > budget) lines.push(`ועוד ${list.length - Math.max(0, budget)}…`);
    budget -= list.length;
  };
  section('בעבודה', inProgress);
  section('פתוחות', open);
  return lines.join('\n');
}

function stuckText(calls, now, stuckDays) {
  const lines = [`תזכורת: ${calls.length === 1 ? 'קריאה פתוחה' : `${calls.length} קריאות פתוחות`} יותר מ־${stuckDays} ימים:`];
  for (const c of calls.slice(0, LIMITS.MAX_LISTED_CALLS)) lines.push(callLine(c, now));
  if (calls.length > LIMITS.MAX_LISTED_CALLS) lines.push(`ועוד ${calls.length - LIMITS.MAX_LISTED_CALLS}…`);
  return lines.join('\n');
}

module.exports = { callNumberOf, customerCallLabel, short, formatAmount, daysOpen, ageLabel, statusLabel, proactiveText, callLine, summaryText, stuckText, DAY_MS };
