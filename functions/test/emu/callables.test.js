'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { getDb, cleanup } = require('./helpers');
const { getAgentSettingsFor, updateAgentSettingsFor } = require('../../agent/callables');

const UID = 'cal-owner';
const OTHER = 'cal-other';
const SESSION = 'cal-session';

let db;
before(() => {
  db = getDb();
});
after(() => cleanup(db, UID, SESSION));
beforeEach(async () => {
  await cleanup(db, UID, SESSION);
  await db.collection('wahaSessions').doc(SESSION).set({ uid: UID, ownerPhones: ['972521111111'], businessName: 'עסק', paymentLink: 'https://pay.example/me' });
});

test('owner reads own settings; others see not connected', async () => {
  const mine = await getAgentSettingsFor(db, UID);
  assert.equal(mine.connected, true);
  assert.equal(mine.ownerPhone, '0521111111');
  assert.equal(mine.paymentLabel, 'ביט');
  assert.equal(mine.summaryHour, 8);
  assert.equal(mine.maxCallsPerDay, 5);
  assert.equal(mine.maxMessagesPerDay, 60);
  assert.deepEqual(await getAgentSettingsFor(db, OTHER), { connected: false });
});

test('update writes only allowed fields of the own config', async () => {
  const res = await updateAgentSettingsFor(db, UID, { enabled: false, ownerPhone: '053-2222222', paymentLabel: 'פייבוקס', stuckDays: 5, uid: OTHER });
  assert.equal(res.enabled, false);
  assert.equal(res.ownerPhone, '0532222222');
  const doc = (await db.collection('wahaSessions').doc(SESSION).get()).data();
  assert.equal(doc.uid, UID);
  assert.deepEqual(doc.ownerPhones, ['972532222222']);
  assert.equal(doc.paymentLabel, 'פייבוקס');
  assert.equal(doc.stuckDays, 5);
  const more = await updateAgentSettingsFor(db, UID, { notifyNewCalls: false, extraInstructions: '  שאל אם יש אחריות  ' });
  assert.equal(more.notifyNewCalls, false);
  assert.equal(more.extraInstructions, 'שאל אם יש אחריות');
  await assert.rejects(updateAgentSettingsFor(db, UID, { extraInstructions: 'x'.repeat(501) }), /invalid_extraInstructions/);
  const lim = await updateAgentSettingsFor(db, UID, { maxCallsPerDay: 2, maxMessagesPerDay: 30 });
  assert.equal(lim.maxCallsPerDay, 2);
  assert.equal(lim.maxMessagesPerDay, 30);
  await assert.rejects(updateAgentSettingsFor(db, UID, { maxCallsPerDay: 51 }), /invalid_maxCallsPerDay/);
  await assert.rejects(updateAgentSettingsFor(db, UID, { maxMessagesPerDay: 5 }), /invalid_maxMessagesPerDay/);
});

test('update rejects bad input and unconnected users', async () => {
  await assert.rejects(updateAgentSettingsFor(db, UID, { paymentLink: 'http://insecure' }), /invalid_paymentLink/);
  await assert.rejects(updateAgentSettingsFor(db, UID, { summaryHour: 25 }), /invalid_summaryHour/);
  await assert.rejects(updateAgentSettingsFor(db, OTHER, { enabled: true }), /not_connected/);
});
