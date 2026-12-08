'use strict';

const { Timestamp, FieldValue } = require('firebase-admin/firestore');
const { LIMITS, MESSAGE_ROLES, DEFAULT_SERVICE_TYPE } = require('./constants');
const { normalizePhone } = require('./phone');

const CONVERSATIONS = 'agentConversations';
const ts = (d) => Timestamp.fromDate(d);
const expireAtFrom = (now) => ts(new Date(now.getTime() + LIMITS.RETENTION_MS));
const convRef = (db, id) => db.collection(CONVERSATIONS).doc(id);

// ---------- app data: users/{uid}/user_data/{clientId}/calls/{callId} ----------

const clientsCol = (db, uid) => db.collection('users').doc(uid).collection('user_data');
const callsCol = (db, uid, clientId) => clientsCol(db, uid).doc(clientId).collection('calls');

/**
 * Clients of `uid` whose phone matches. Uses `phoneNormalized` (kept by the
 * onClientWrittenNormalizePhone trigger); falls back to a scan for clients
 * written before the trigger existed, and backfills them.
 */
async function findClientsByPhone(db, uid, phone) {
  const fast = await clientsCol(db, uid).where('phoneNormalized', '==', phone).get();
  if (!fast.empty) return fast.docs.map((d) => ({ id: d.id, ...d.data() }));
  const all = await clientsCol(db, uid).get();
  const found = [];
  for (const d of all.docs) {
    const data = d.data();
    if (data.phoneNormalized !== undefined) continue; // already normalized and not a match
    const n = normalizePhone(typeof data.phone === 'string' ? data.phone : String(data.phone ?? ''));
    await d.ref.update({ phoneNormalized: n || null });
    if (n === phone) found.push({ id: d.id, ...data });
  }
  return found;
}

async function getClient(db, uid, clientId) {
  const doc = await clientsCol(db, uid).doc(clientId).get();
  return doc.exists ? { id: doc.id, ...doc.data() } : null;
}

/** `972501234567` -> `0501234567` (the way phones are typed in the app). */
function localPhone(phone) {
  return phone.startsWith('972') ? `0${phone.slice(3)}` : phone;
}

async function createClient(db, uid, { name, phone }) {
  const ref = clientsCol(db, uid).doc();
  await ref.set({ name, phone: localPhone(phone), phoneNormalized: phone, email: '', address: '', source: 'whatsapp' });
  return ref.id;
}

// ---------- call numbers ----------

/** Per-owner call counter (server-only): agentCounters/{uid} {next}. */
const FIRST_CALL_NUMBER = 101;
const counterRef = (db, uid) => db.collection('agentCounters').doc(uid);

/** Reserve the next call number inside `tx` (reads must precede writes in the caller). */
async function reserveCallNumber(tx, db, uid) {
  const snap = await tx.get(counterRef(db, uid));
  const next = Number.isInteger(snap.data()?.next) ? snap.data().next : FIRST_CALL_NUMBER;
  tx.set(counterRef(db, uid), { next: next + 1 }, { merge: true });
  return next;
}

/**
 * Give an existing call a number if it has none (calls opened in the app,
 * or before numbering existed). Returns the call's number, or null if the
 * call no longer exists.
 */
async function ensureCallNumber(db, uid, callRef) {
  return db.runTransaction(async (tx) => {
    const call = await tx.get(callRef);
    if (!call.exists) return null;
    if (Number.isInteger(call.data().callNumber)) return call.data().callNumber;
    const n = await reserveCallNumber(tx, db, uid);
    tx.update(callRef, { callNumber: n });
    return n;
  });
}

/**
 * A new call in the exact shape the app writes (lib/screens/actions.dart
 * addCall), plus a call number. Returns {id, callNumber}.
 */
async function createCall(db, uid, client, { details, serviceType, windowsLicense = null, officeLicense = null, conversationId, now }) {
  const ref = callsCol(db, uid, client.id).doc();
  const callNumber = await db.runTransaction((tx) => reserveCallNumber(tx, db, uid));
  await ref.set({
    id: ref.id,
    callNumber,
    call: details,
    paid: false,
    type: serviceType || DEFAULT_SERVICE_TYPE,
    timestamp: now.getTime(),
    hour: '0:00',
    payment: 0,
    done: false,
    userRef: uid,
    clientName: client.name || '',
    clientRef: client.id,
    extraPayment: 0,
    products: [],
    partsPaid: false,
    computerProduct: null,
    quantity: null,
    officeVersion: null,
    windowsLicense,
    officeLicense,
    inProgress: false,
    // Agent fields (ignored by the app).
    source: 'whatsapp',
    agentConversationId: conversationId,
  });
  return { id: ref.id, callNumber };
}

async function listClientOpenCalls(db, uid, clientId) {
  const snap = await callsCol(db, uid, clientId).where('done', '==', false).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

/** Not-done calls of the owner, oldest first (same query/index as the app's todo tab). */
async function listOwnerOpenCalls(db, uid) {
  const snap = await db.collectionGroup('calls').where('done', '==', false).where('userRef', '==', uid).get();
  return snap.docs
    .map((d) => ({ id: d.id, path: d.ref.path, ...d.data() }))
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

async function countClientCallsSince(db, uid, clientId, sinceMs) {
  const snap = await callsCol(db, uid, clientId).where('timestamp', '>=', sinceMs).get();
  return snap.docs.filter((d) => d.data().source === 'whatsapp').length;
}

/**
 * Keep users/{uid}/user_data/{clientId}.lastCallAt (epoch ms of the client's
 * newest call); the app sorts the client list by it. Only moves forward.
 */
async function touchClientLastCall(db, uid, clientId, timestampMs) {
  const ref = clientsCol(db, uid).doc(clientId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const current = Number(snap.data().lastCallAt) || 0;
    if (timestampMs > current) tx.update(ref, { lastCallAt: timestampMs });
  });
}

// ---------- conversations ----------

/** Open conversation of this phone (last inbound within the window), newest first. */
async function findOpenConversation(db, uid, phone, now, tx) {
  const query = db.collection(CONVERSATIONS).where('uid', '==', uid).where('phone', '==', phone);
  const snap = await (tx ? tx.get(query) : query.get());
  const cutoff = now.getTime() - LIMITS.CONVERSATION_OPEN_WINDOW_MS;
  const open = snap.docs
    .filter((d) => d.data().status !== 'closed' && d.data().lastInboundAt && d.data().lastInboundAt.toMillis() >= cutoff)
    .sort((a, b) => b.data().lastInboundAt.toMillis() - a.data().lastInboundAt.toMillis());
  return open.length ? { id: open[0].id, data: open[0].data() } : null;
}

/** Newest conversation of this phone regardless of age, or null. */
async function findLatestConversation(db, uid, phone) {
  const snap = await db.collection(CONVERSATIONS).where('uid', '==', uid).where('phone', '==', phone).get();
  const docs = snap.docs.sort((a, b) => (b.data().lastMessageAt?.toMillis() || 0) - (a.data().lastMessageAt?.toMillis() || 0));
  return docs.length ? { id: docs[0].id, data: docs[0].data() } : null;
}

async function createConversation(db, { uid, session, phone, chatId, role, clientId, channel, now, tx }) {
  const ref = db.collection(CONVERSATIONS).doc();
  const doc = {
    uid,
    session,
    phone,
    chatId: chatId || null,
    role,
    channel,
    clientId: clientId || null,
    status: 'active',
    createdCallIds: [],
    createdAt: ts(now),
    lastMessageAt: ts(now),
    lastInboundAt: null,
    lock: null,
    expireAt: expireAtFrom(now),
  };
  if (tx) tx.set(ref, doc);
  else await ref.set(doc);
  return ref.id;
}

// ---------- messages ----------

async function appendMessage(db, conversationId, { role, text, payload, handled, now = new Date() }) {
  if (!MESSAGE_ROLES.includes(role)) throw new Error(`invalid message role: ${role}`);
  const cRef = convRef(db, conversationId);
  const mRef = cRef.collection('messages').doc();
  const expireAt = expireAtFrom(now);
  const message = { role, text: text ?? '', handled: handled ?? false, createdAt: ts(now), expireAt };
  if (payload !== undefined) message.payload = payload;
  const convUpdate = { lastMessageAt: ts(now), expireAt };
  if (role === 'customer') convUpdate.lastInboundAt = ts(now);
  await db.runTransaction(async (tx) => {
    const seq = ((await tx.get(cRef)).data()?.messageSeq || 0) + 1;
    tx.set(mRef, { ...message, seq });
    tx.update(cRef, { ...convUpdate, messageSeq: seq });
  });
  return mRef.id;
}

async function listMessages(db, conversationId, limit = LIMITS.HISTORY_WINDOW) {
  const snap = await convRef(db, conversationId).collection('messages').orderBy('seq', 'desc').limit(limit).get();
  return snap.docs.reverse().map((d) => ({ id: d.id, ...d.data() }));
}

async function listUnhandledInbound(db, conversationId) {
  const snap = await convRef(db, conversationId)
    .collection('messages')
    .where('role', '==', 'customer')
    .where('handled', '==', false)
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.seq - b.seq);
}

async function markHandled(db, conversationId, msgIds) {
  if (!msgIds || msgIds.length === 0) return;
  const batch = db.batch();
  for (const id of msgIds) batch.update(convRef(db, conversationId).collection('messages').doc(id), { handled: true });
  await batch.commit();
}

// ---------- lock ----------

async function tryAcquireLock(db, conversationId, holder, now) {
  const ref = convRef(db, conversationId);
  return db.runTransaction(async (tx) => {
    const lock = (await tx.get(ref)).data()?.lock;
    if (lock && lock.until.toMillis() >= now.getTime()) return false;
    tx.update(ref, { lock: { holder, until: ts(new Date(now.getTime() + LIMITS.LOCK_LEASE_MS)) } });
    return true;
  });
}

async function renewLock(db, conversationId, holder, now) {
  const ref = convRef(db, conversationId);
  return db.runTransaction(async (tx) => {
    const lock = (await tx.get(ref)).data()?.lock;
    if (!lock || lock.holder !== holder) return false;
    tx.update(ref, { lock: { holder, until: ts(new Date(now.getTime() + LIMITS.LOCK_LEASE_MS)) } });
    return true;
  });
}

async function releaseLock(db, conversationId, holder) {
  const ref = convRef(db, conversationId);
  await db.runTransaction(async (tx) => {
    const lock = (await tx.get(ref)).data()?.lock;
    if (lock && lock.holder === holder) tx.update(ref, { lock: null });
  });
}

// ---------- once-only markers ----------

/**
 * Claim a one-time event (e.g. a status update for a call). True for the
 * first claimer only; later claims return false. Stored apart from the
 * app's call docs so the app data is never touched for bookkeeping.
 */
async function claimOnce(db, key, now) {
  try {
    await db.collection('agentNotified').doc(key).create({ at: ts(now) });
    return true;
  } catch (e) {
    if (e && (e.code === 6 || e.code === 'already-exists')) return false;
    throw e;
  }
}

module.exports = {
  CONVERSATIONS,
  clientsCol,
  callsCol,
  findClientsByPhone,
  getClient,
  localPhone,
  createClient,
  createCall,
  ensureCallNumber,
  FIRST_CALL_NUMBER,
  listClientOpenCalls,
  listOwnerOpenCalls,
  countClientCallsSince,
  touchClientLastCall,
  findOpenConversation,
  findLatestConversation,
  createConversation,
  appendMessage,
  listMessages,
  listUnhandledInbound,
  markHandled,
  tryAcquireLock,
  renewLock,
  releaseLock,
  claimOnce,
  FieldValue,
};
