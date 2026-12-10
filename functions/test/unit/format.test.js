'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { proactiveText, summaryText, stuckText, formatAmount, short } = require('../../agent/format');
const { decideCallEvent } = require('../../agent/triggers');
const { shape, agentActive, isOwnerPhone } = require('../../agent/config');
const { israelParts, israelDayStartMs } = require('../../agent/hours');

const config = { paymentLink: 'https://pay.example/me', paymentLabel: 'ביט' };
const NOW = new Date('2026-12-08T08:00:00Z');
const daysAgo = (n) => NOW.getTime() - n * 24 * 3600 * 1000;

test('decideCallEvent', () => {
  assert.equal(decideCallEvent({ inProgress: false, done: false }, { inProgress: true, done: false }), 'in_progress');
  assert.equal(decideCallEvent({ inProgress: true, done: false }, { inProgress: false, done: true }), 'done');
  assert.equal(decideCallEvent({ done: false }, { done: true, inProgress: true }), 'done');
  assert.equal(decideCallEvent({ inProgress: true }, { inProgress: true }), null);
  assert.equal(decideCallEvent({ done: true }, { done: true, paid: true }), 'paid');
  assert.equal(decideCallEvent({ done: false, paid: false }, { done: true, paid: true }), 'done');
  assert.equal(decideCallEvent({ paid: true }, { paid: true }), null);
  assert.equal(decideCallEvent({ paid: true }, { paid: false }), null);
  assert.equal(decideCallEvent({ done: true, inProgress: false }, { done: true, inProgress: true }), null);
  assert.equal(decideCallEvent(undefined, { done: true }), null);
});

test('done text carries amount and link when unpaid', () => {
  const t = proactiveText('done', { call: 'המחשב לא נדלק\n[וואטסאפ] עוד פרט', callNumber: 101, payment: 350, paid: false }, config);
  assert.match(t, /^עדכון: קריאה מספר 101 טופלה ונסגרה/);
  assert.doesNotMatch(t, /וואטסאפ|המחשב/);
  assert.match(t, /לתשלום 350 ₪ בביט: https:\/\/pay\.example\/me/);
});

test('done text: no payment line when paid or zero; amount only without link', () => {
  assert.doesNotMatch(proactiveText('done', { call: 'x', payment: 350, paid: true }, config), /לתשלום/);
  assert.doesNotMatch(proactiveText('done', { call: 'x', payment: 0 }, config), /תשלום/);
  assert.match(proactiveText('done', { call: 'x', payment: 99.5 }, { paymentLink: '' }), /סכום לתשלום: 99\.50 ₪/);
});

test('paid text, and done text when already paid', () => {
  assert.equal(proactiveText('paid', { call: 'x', callNumber: 101, payment: 250 }, config), 'אישור: התקבל תשלום של 250 ₪ עבור קריאה מספר 101. תודה!');
  assert.equal(proactiveText('paid', { call: 'x' }, config), 'אישור: התקבל תשלום עבור הקריאה שלך. תודה!');
  assert.equal(proactiveText('done', { call: 'x', callNumber: 101, payment: 250, paid: true }, config), 'עדכון: קריאה מספר 101 טופלה ונסגרה. תודה!\nהתשלום התקבל, תודה.');
});

test('in-progress text', () => {
  assert.equal(proactiveText('in_progress', { call: 'מדפסת', callNumber: 102 }, config), 'עדכון: קריאה מספר 102 בטיפול עכשיו.');
  assert.equal(proactiveText('in_progress', { call: 'מדפסת' }, config), 'עדכון: הקריאה שלך בטיפול עכשיו.');
});

test('formatAmount and short', () => {
  assert.equal(formatAmount('120'), '120');
  assert.equal(formatAmount(-5), null);
  assert.equal(formatAmount('abc'), null);
  assert.equal(short('a'.repeat(100), 10).length, 10);
});

test('summaryText groups in-progress and open calls', () => {
  const t = summaryText(
    [
      { clientName: 'דני', call: 'מדפסת', inProgress: true, timestamp: daysAgo(2) },
      { clientName: 'רותי', call: 'וירוס', inProgress: false, timestamp: daysAgo(0) },
    ],
    NOW,
  );
  assert.match(t, /2 קריאות/);
  assert.match(t, /\*בעבודה \(1\):\*\n• דני — מדפסת \(2 ימים\)/);
  assert.match(t, /\*פתוחות \(1\):\*\n• רותי — וירוס \(היום\)/);
  assert.match(summaryText([], NOW), /אין קריאות פתוחות/);
});

test('stuckText', () => {
  assert.match(stuckText([{ clientName: 'דני', call: 'מדפסת', timestamp: daysAgo(5) }], NOW, 3), /יותר מ־3 ימים[\s\S]*דני/);
});

test('config shape, agentActive and owner phones', () => {
  const c = shape('default', { uid: 'u1', ownerPhones: ['050-123-4567'], paymentLink: 'http://insecure', summaryHour: 30 });
  assert.equal(c.paymentLink, '');
  assert.equal(c.summaryHour, 8);
  assert.deepEqual(c.summaryDays, [0, 1, 2, 3, 4, 5]);
  assert.equal(isOwnerPhone(c, '972501234567'), true);
  assert.equal(agentActive(c), true);
  assert.equal(agentActive({ ...c, enabled: false }), false);
  assert.equal(agentActive(shape('x', { enabled: true })), false);
});

test('israel time helpers', () => {
  const p = israelParts(new Date('2026-12-08T06:30:00Z')); // 08:30 Israel (UTC+2), Tuesday
  assert.equal(p.hour, 8);
  assert.equal(p.weekday, 2);
  assert.equal(p.dayKey, '2026-12-08');
  assert.equal(new Date(israelDayStartMs(new Date('2026-12-08T06:30:45.123Z'))).toISOString(), '2026-12-07T22:00:00.000Z');
});
