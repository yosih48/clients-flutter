'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { getFirestore } = require('firebase-admin/firestore');
const { COLLECTION, EXTRA_MAX, CALLS_PER_DAY_MAX, MESSAGES_PER_DAY_MIN, MESSAGES_PER_DAY_MAX, shape } = require('./config');
const { normalizePhone } = require('./phone');
const repo = require('./repo');

/**
 * The app's agent-settings screen. The config doc stays server-only; the
 * signed-in owner reads and edits only their own (matched by uid), and only
 * the fields below. uid and the session name are never editable from the app.
 */

async function findOwnDoc(db, uid) {
  const snap = await db.collection(COLLECTION).where('uid', '==', uid).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

function view(doc) {
  const c = shape(doc.id, doc.data());
  return {
    connected: true,
    session: c.session,
    enabled: c.enabled,
    ownerPhone: c.ownerPhones.length ? repo.localPhone(c.ownerPhones[0]) : '',
    businessName: c.businessName,
    paymentLink: c.paymentLink,
    paymentLabel: c.paymentLabel,
    summaryHour: c.summaryHour,
    stuckDays: c.stuckDays,
    notifyNewCalls: c.notifyNewCalls,
    maxCallsPerDay: c.maxCallsPerDay,
    maxMessagesPerDay: c.maxMessagesPerDay,
    extraInstructions: c.extraInstructions,
  };
}

async function getAgentSettingsFor(db, uid) {
  const doc = await findOwnDoc(db, uid);
  return doc ? view(doc) : { connected: false };
}

/** Validate a partial update; throws HttpsError('invalid-argument') on bad input. */
function validateUpdate(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpsError('invalid-argument', 'bad_request');
  const bad = (field) => {
    throw new HttpsError('invalid-argument', `invalid_${field}`);
  };
  const out = {};
  if ('enabled' in data) {
    if (typeof data.enabled !== 'boolean') bad('enabled');
    out.enabled = data.enabled;
  }
  if ('ownerPhone' in data) {
    const n = normalizePhone(typeof data.ownerPhone === 'string' ? data.ownerPhone : '');
    if (!n) bad('ownerPhone');
    out.ownerPhones = [n];
  }
  if ('businessName' in data) {
    if (typeof data.businessName !== 'string' || data.businessName.length > 60) bad('businessName');
    out.businessName = data.businessName.trim();
  }
  if ('paymentLink' in data) {
    const v = typeof data.paymentLink === 'string' ? data.paymentLink.trim() : null;
    if (v === null || (v !== '' && (!/^https:\/\/\S+$/.test(v) || v.length > 300))) bad('paymentLink');
    out.paymentLink = v;
  }
  if ('paymentLabel' in data) {
    if (typeof data.paymentLabel !== 'string' || !data.paymentLabel.trim() || data.paymentLabel.length > 20) bad('paymentLabel');
    out.paymentLabel = data.paymentLabel.trim();
  }
  if ('summaryHour' in data) {
    if (!Number.isInteger(data.summaryHour) || data.summaryHour < 0 || data.summaryHour > 23) bad('summaryHour');
    out.summaryHour = data.summaryHour;
  }
  if ('stuckDays' in data) {
    if (!Number.isInteger(data.stuckDays) || data.stuckDays < 1 || data.stuckDays > 60) bad('stuckDays');
    out.stuckDays = data.stuckDays;
  }
  if ('notifyNewCalls' in data) {
    if (typeof data.notifyNewCalls !== 'boolean') bad('notifyNewCalls');
    out.notifyNewCalls = data.notifyNewCalls;
  }
  if ('maxCallsPerDay' in data) {
    if (!Number.isInteger(data.maxCallsPerDay) || data.maxCallsPerDay < 0 || data.maxCallsPerDay > CALLS_PER_DAY_MAX) bad('maxCallsPerDay');
    out.maxCallsPerDay = data.maxCallsPerDay;
  }
  if ('maxMessagesPerDay' in data) {
    const v = data.maxMessagesPerDay;
    if (!Number.isInteger(v) || v < MESSAGES_PER_DAY_MIN || v > MESSAGES_PER_DAY_MAX) bad('maxMessagesPerDay');
    out.maxMessagesPerDay = v;
  }
  if ('extraInstructions' in data) {
    if (typeof data.extraInstructions !== 'string' || data.extraInstructions.length > EXTRA_MAX) bad('extraInstructions');
    out.extraInstructions = data.extraInstructions.trim();
  }
  if (Object.keys(out).length === 0) throw new HttpsError('invalid-argument', 'nothing_to_update');
  return out;
}

async function updateAgentSettingsFor(db, uid, data) {
  const update = validateUpdate(data);
  const doc = await findOwnDoc(db, uid);
  if (!doc) throw new HttpsError('failed-precondition', 'not_connected');
  await doc.ref.update(update);
  return view(await doc.ref.get());
}

const requireUid = (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'sign_in_required');
  return uid;
};

const getAgentSettings = onCall({ region: 'us-central1' }, async (request) => getAgentSettingsFor(getFirestore(), requireUid(request)));

const updateAgentSettings = onCall({ region: 'us-central1' }, async (request) =>
  updateAgentSettingsFor(getFirestore(), requireUid(request), request.data),
);

module.exports = { getAgentSettingsFor, updateAgentSettingsFor, validateUpdate, getAgentSettings, updateAgentSettings };
