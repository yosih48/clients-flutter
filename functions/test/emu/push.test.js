'use strict';

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { getDb } = require('./helpers');
const { sendPush, registerTokenFor, unregisterTokenFor, COLLECTION } = require('../../agent/push');

const UID = 'push-owner';
const TOK = (n) => `token-${n}-${'x'.repeat(30)}`;
const db = getDb();
const clear = async () => {
  const snap = await db.collection(COLLECTION).where('uid', 'in', [UID, 'other']).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
};
beforeEach(clear);
after(clear);

function fakeMessaging(failures = {}) {
  const sent = [];
  return {
    sent,
    async sendEachForMulticast(msg) {
      sent.push(msg);
      const responses = msg.tokens.map((t) => (failures[t] ? { success: false, error: { code: failures[t] } } : { success: true }));
      return { successCount: responses.filter((r) => r.success).length, responses };
    },
  };
}

test('register, send to every device of the owner only, drop dead tokens', async () => {
  await registerTokenFor(db, UID, { token: TOK(1), platform: 'android' });
  await registerTokenFor(db, UID, { token: TOK(2), platform: 'android' });
  await registerTokenFor(db, 'other', { token: TOK(3) });
  const messaging = fakeMessaging({ [TOK(2)]: 'messaging/registration-token-not-registered' });
  const n = await sendPush(db, UID, { title: 'קריאה חדשה', body: 'דני', data: { callId: 'k1', n: 5 } }, { messaging });
  assert.equal(n, 1);
  assert.deepEqual(messaging.sent[0].tokens.sort(), [TOK(1), TOK(2)]);
  assert.deepEqual(messaging.sent[0].data, { callId: 'k1', n: '5' });
  assert.equal((await db.collection(COLLECTION).doc(TOK(2)).get()).exists, false);
  assert.equal((await db.collection(COLLECTION).doc(TOK(1)).get()).exists, true);
});

test('no devices: nothing sent; a send error never throws', async () => {
  const messaging = fakeMessaging();
  assert.equal(await sendPush(db, UID, { title: 't', body: 'b' }, { messaging }), 0);
  assert.equal(messaging.sent.length, 0);
  await registerTokenFor(db, UID, { token: TOK(1) });
  const broken = { sendEachForMulticast: async () => { throw Object.assign(new Error('x'), { code: 'app/network' }); } };
  assert.equal(await sendPush(db, UID, { title: 't', body: 'b' }, { messaging: broken }), 0);
});

test('bad tokens are refused; only the owner of a token can remove it', async () => {
  await assert.rejects(registerTokenFor(db, UID, { token: 'short' }), /invalid_token/);
  await assert.rejects(registerTokenFor(db, UID, { token: `a/${'x'.repeat(30)}` }), /invalid_token/);
  await registerTokenFor(db, UID, { token: TOK(1) });
  await unregisterTokenFor(db, 'other', { token: TOK(1) });
  assert.equal((await db.collection(COLLECTION).doc(TOK(1)).get()).exists, true);
  await unregisterTokenFor(db, UID, { token: TOK(1) });
  assert.equal((await db.collection(COLLECTION).doc(TOK(1)).get()).exists, false);
});
