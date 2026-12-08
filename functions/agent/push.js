'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

/**
 * Push notifications to the owner's app. Device tokens live in the server-only
 * `pushTokens/{token}` collection ({uid, platform, updatedAt}); the app
 * registers them through the callables below, never by writing directly.
 */
const COLLECTION = 'pushTokens';
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

const validToken = (t) => typeof t === 'string' && t.length >= 20 && t.length <= 4096 && !t.includes('/');

async function registerTokenFor(db, uid, data, now = new Date()) {
  const token = data && data.token;
  if (!validToken(token)) throw new HttpsError('invalid-argument', 'invalid_token');
  const platform = typeof data.platform === 'string' ? data.platform.slice(0, 20) : '';
  // A device that changed accounts moves to the new owner (doc id = token).
  await db.collection(COLLECTION).doc(token).set({ uid, platform, updatedAt: Timestamp.fromDate(now) });
  return { ok: true };
}

async function unregisterTokenFor(db, uid, data) {
  const token = data && data.token;
  if (!validToken(token)) throw new HttpsError('invalid-argument', 'invalid_token');
  const ref = db.collection(COLLECTION).doc(token);
  const snap = await ref.get();
  if (snap.exists && snap.data().uid === uid) await ref.delete();
  return { ok: true };
}

/**
 * Send {title, body, data} to every device of `uid`. Never throws: a push
 * failure must not break the WhatsApp conversation. Tokens the service reports
 * as dead are removed. Returns the number of devices it reached.
 */
async function sendPush(db, uid, { title, body, data = {} }, { messaging } = {}) {
  try {
    const snap = await db.collection(COLLECTION).where('uid', '==', uid).get();
    if (snap.empty) return 0;
    const tokens = snap.docs.map((d) => d.id);
    const res = await (messaging || getMessaging()).sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
      android: { priority: 'high', notification: { sound: 'default' } },
      apns: { payload: { aps: { sound: 'default' } } },
    });
    const dead = [];
    res.responses.forEach((r, i) => {
      if (!r.success && r.error && DEAD_TOKEN_CODES.has(r.error.code)) dead.push(tokens[i]);
    });
    await Promise.all(dead.map((t) => db.collection(COLLECTION).doc(t).delete()));
    return res.successCount;
  } catch (e) {
    console.error('push failed', e && e.code ? e.code : 'error');
    return 0;
  }
}

const requireUid = (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'sign_in_required');
  return uid;
};

const registerPushToken = onCall({ region: 'us-central1' }, async (request) =>
  registerTokenFor(getFirestore(), requireUid(request), request.data),
);
const unregisterPushToken = onCall({ region: 'us-central1' }, async (request) =>
  unregisterTokenFor(getFirestore(), requireUid(request), request.data),
);

module.exports = { COLLECTION, sendPush, registerTokenFor, unregisterTokenFor, registerPushToken, unregisterPushToken };
