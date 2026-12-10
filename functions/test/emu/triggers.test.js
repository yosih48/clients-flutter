'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Timestamp } = require('firebase-admin/firestore');
const { getDb, cleanup, makeSender } = require('./helpers');
const { handleCallUpdated, handleClientWritten } = require('../../agent/triggers');
const { runRemindersFor } = require('../../agent/reminders');
const { handleWebhook } = require('../../agent/webhook');
const { getSessionConfig } = require('../../agent/config');
const repo = require('../../agent/repo');

const UID = 'trg-owner';
const SESSION = 'trg-session';
const PHONE = '972501234567';
// 08:00 Israel time on Tuesday 2026-12-08 (UTC+2).
const T0 = new Date('2026-12-08T06:00:00Z');

let db, sender;
before(() => {
  db = getDb();
});
after(() => cleanup(db, UID, SESSION));
beforeEach(async () => {
  await cleanup(db, UID, SESSION);
  sender = makeSender();
  await db.collection('wahaSessions').doc(SESSION).set({ uid: UID, ownerPhones: ['0521111111'], paymentLink: 'https://pay.example/me', paymentLabel: 'פייבוקס' });
  await db.collection('users').doc(UID).collection('user_data').doc('c1').set({ name: 'דני', phone: '050-1234567' });
});

// The customer wrote to the business number, and has an app-created call (no callNumber yet).
const wrote = async () => {
  await db.collection('users').doc(UID).collection('user_data').doc('c1').collection('calls').doc('k1').set({ id: 'k1', call: 'מדפסת', done: false, userRef: UID });
  await wroteOnly();
};
const wroteOnly = () => db.collection('whatsappContacts').doc(`${UID}_${PHONE}`).set({ uid: UID, phone: PHONE, chatId: '123@lid', lastInboundAt: Timestamp.fromDate(T0) });
const deps = { now: () => T0, getSender: () => sender };
const update = (before, after) => handleCallUpdated(db, { uid: UID, clientId: 'c1', callId: 'k1', before, after }, deps);

test('done: client gets the update with amount and payment link, once', async () => {
  await wrote();
  const r = await update({ done: false }, { done: true, call: 'מדפסת', payment: 250, paid: false });
  assert.deepEqual(r, { event: 'done', delivered: true });
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].to, '123@lid');
  // The call had no number: it gets the first one, and the message uses it.
  assert.equal(sender.sent[0].text, 'עדכון: קריאה מספר 101 טופלה ונסגרה. תודה!\nלתשלום 250 ₪ בפייבוקס: https://pay.example/me');
  assert.equal((await update({ done: false }, { done: true, call: 'מדפסת', payment: 250 })).reason, 'already_sent');
  assert.equal(sender.sent.length, 1);
});

test('in progress is sent; nothing for people who never wrote, opted out, or agent off', async () => {
  assert.equal((await update({ inProgress: false }, { inProgress: true, call: 'x' })).reason, 'never_wrote');
  await wrote();
  await db.collection('wahaSessions').doc(SESSION).update({ enabled: false });
  assert.equal((await update({ inProgress: false }, { inProgress: true, call: 'x' })).reason, 'agent_off');
  await db.collection('wahaSessions').doc(SESSION).update({ enabled: true });
  await db.collection('whatsappContacts').doc(`${UID}_${PHONE}`).update({ optOut: true });
  assert.equal((await update({ inProgress: false }, { inProgress: true, call: 'x' })).reason, 'opt_out');
  await db.collection('whatsappContacts').doc(`${UID}_${PHONE}`).update({ optOut: false });
  assert.equal((await update({ inProgress: false }, { inProgress: true, call: 'x' })).delivered, true);
  assert.match(sender.sent[0].text, /בטיפול/);
  assert.equal(await update({ inProgress: true }, { inProgress: true }), null);
});

test('paid: the client gets a payment confirmation, once', async () => {
  await wrote();
  const r = await update({ done: true, paid: false }, { done: true, paid: true, call: 'מדפסת', payment: 250 });
  assert.deepEqual(r, { event: 'paid', delivered: true });
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].text, 'אישור: התקבל תשלום של 250 ₪ עבור קריאה מספר 101. תודה!');
  // Unmarked and marked again: no second confirmation.
  assert.equal((await update({ done: true, paid: false }, { done: true, paid: true, payment: 250 })).reason, 'already_sent');
  assert.equal(sender.sent.length, 1);
});

test('closed and paid together: one message, no later payment confirmation', async () => {
  await wrote();
  assert.equal((await update({ done: false, paid: false }, { done: true, paid: true, call: 'מדפסת', payment: 250 })).delivered, true);
  assert.equal(sender.sent[0].text, 'עדכון: קריאה מספר 101 טופלה ונסגרה. תודה!\nהתשלום התקבל, תודה.');
  assert.equal((await update({ done: true, paid: false }, { done: true, paid: true, payment: 250 })).reason, 'already_sent');
  assert.equal(sender.sent.length, 1);
});

test('client phone normalization trigger handler', async () => {
  const ref = db.collection('users').doc(UID).collection('user_data').doc('c1');
  assert.equal(await handleClientWritten(ref, (await ref.get()).data()), true);
  assert.equal((await ref.get()).data().phoneNormalized, PHONE);
  assert.equal(await handleClientWritten(ref, (await ref.get()).data()), false);
});

test('reminders: morning summary once a day, stuck alert once per call', async () => {
  const calls = db.collection('users').doc(UID).collection('user_data').doc('c1').collection('calls');
  await calls.doc('old').set({ id: 'old', call: 'מחשב איטי', done: false, inProgress: false, userRef: UID, clientName: 'דני', timestamp: T0.getTime() - 5 * 86400000 });
  await calls.doc('new').set({ id: 'new', call: 'מדפסת', done: false, inProgress: true, userRef: UID, clientName: 'דני', timestamp: T0.getTime() });
  let config = await getSessionConfig(db, SESSION);
  const r1 = await runRemindersFor(db, config, { now: () => T0, sender });
  assert.deepEqual(r1, { summary: true, stuck: 1 });
  assert.ok(sender.sent.every((s) => s.to === '972521111111'));
  assert.match(sender.sent[0].text, /בוקר טוב! יש 2 קריאות/);
  assert.match(sender.sent[1].text, /מחשב איטי/);

  config = await getSessionConfig(db, SESSION);
  assert.deepEqual(await runRemindersFor(db, config, { now: () => T0, sender }), { summary: false, stuck: 0 });
  // Not summary hour: no summary.
  assert.equal((await runRemindersFor(db, config, { now: () => new Date(T0.getTime() + 3 * 3600000), sender })).summary, false);
});

test('reminders do nothing when the agent is off', async () => {
  await db.collection('wahaSessions').doc(SESSION).update({ enabled: false });
  const config = await getSessionConfig(db, SESSION);
  assert.deepEqual(await runRemindersFor(db, config, { now: () => T0, sender }), { summary: false, stuck: 0 });
  assert.equal(sender.sent.length, 0);
});

// ---------- webhook ----------

const KEY = 'hmac-test-key';
function req(body, { key = KEY, ts = T0.getTime() } = {}) {
  const raw = Buffer.from(JSON.stringify(body));
  return {
    method: 'POST',
    rawBody: raw,
    body,
    headers: {
      'x-webhook-hmac': crypto.createHmac('sha512', key).update(raw).digest('hex'),
      'x-webhook-hmac-algorithm': 'sha512',
      'x-webhook-timestamp': String(ts),
    },
  };
}
const event = (from, id = 'false_x_AAA') => ({ event: 'message', session: SESSION, payload: { id, from, fromMe: false, body: 'שלום', hasMedia: false, _data: {} } });
const wdeps = (lidPhone = null) => ({ db, hmacKey: KEY, now: () => T0, getSender: () => ({ phoneForLid: async () => lidPhone }) });

test('webhook: stores a signed message once, rejects bad signatures and stale deliveries', async () => {
  assert.equal((await handleWebhook(req(event(`${PHONE}@c.us`), { key: 'wrong' }), wdeps())).status, 401);
  assert.equal((await handleWebhook(req(event(`${PHONE}@c.us`), { ts: T0.getTime() - 3600000 }), wdeps())).outcome, 'stale');
  assert.equal((await handleWebhook(req(event(`${PHONE}@c.us`)), wdeps())).outcome, 'stored');
  assert.equal((await handleWebhook(req(event(`${PHONE}@c.us`)), wdeps())).outcome, 'duplicate');
  const docs = (await db.collection('whatsappInbound').where('session', '==', SESSION).get()).docs.map((d) => d.data());
  assert.equal(docs.length, 1);
  assert.equal(docs[0].fromPhone, PHONE);
  assert.equal(docs[0].channel, 'waha');
  assert.equal((await handleWebhook({ ...req(event(`${PHONE}@c.us`)), method: 'GET' }, wdeps())).status, 405);
});

test('webhook: resolves @lid through WAHA and caches it; skips groups and unknown sessions', async () => {
  assert.equal((await handleWebhook(req(event('555@lid', 'id-lid')), wdeps(PHONE))).outcome, 'stored');
  const doc = (await db.collection('whatsappInbound').where('session', '==', SESSION).get()).docs[0].data();
  assert.equal(doc.fromPhone, PHONE);
  assert.equal(doc.chatId, '555@lid');
  assert.equal((await db.collection('wahaLids').doc(`${SESSION}_555@lid`).get()).data().phone, PHONE);
  await db.collection('wahaLids').doc(`${SESSION}_555@lid`).delete();

  assert.equal((await handleWebhook(req(event('1203@g.us', 'id-g')), wdeps())).outcome, 'skip_not_direct');
  assert.equal((await handleWebhook(req({ ...event(`${PHONE}@c.us`, 'id-u'), session: 'nope' }), wdeps())).outcome, 'unknown_session');
  assert.equal((await handleWebhook(req({ event: 'session.status', session: SESSION, payload: { status: 'WORKING' } }), wdeps())).outcome, 'session_status');
});

test('findClientsByPhone backfills phoneNormalized for old clients', async () => {
  const found = await repo.findClientsByPhone(db, UID, PHONE);
  assert.deepEqual(found.map((c) => c.id), ['c1']);
  const d = (await db.collection('users').doc(UID).collection('user_data').doc('c1').get()).data();
  assert.equal(d.phoneNormalized, PHONE);
});

test('new call: gets a number and moves the client\'s lastCallAt forward only', async () => {
  const { handleCallCreated } = require('../../agent/triggers');
  const client = db.collection('users').doc(UID).collection('user_data').doc('c1');
  const call = client.collection('calls').doc('n1');
  await call.set({ id: 'n1', call: 'x', done: false, userRef: UID, timestamp: 5000 });
  await handleCallCreated(db, { uid: UID, clientId: 'c1', ref: call, data: (await call.get()).data() });
  assert.equal((await call.get()).data().callNumber, 101);
  assert.equal((await client.get()).data().lastCallAt, 5000);
  // An older call (e.g. back-dated) does not move it back.
  const old = client.collection('calls').doc('n0');
  await old.set({ id: 'n0', callNumber: 150, call: 'y', done: true, userRef: UID, timestamp: 1000 });
  await handleCallCreated(db, { uid: UID, clientId: 'c1', ref: old, data: (await old.get()).data() });
  assert.equal((await client.get()).data().lastCallAt, 5000);
  assert.equal((await old.get()).data().callNumber, 150);
});
