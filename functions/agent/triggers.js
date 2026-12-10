'use strict';

const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { getFirestore } = require('firebase-admin/firestore');
const logger = require('firebase-functions/logger');
const repo = require('./repo');
const { normalizePhone } = require('./phone');
const { getConfigForUid, agentActive } = require('./config');
const { getSender, WAHA_API_KEY } = require('./channels');
const { proactiveText } = require('./format');

/**
 * 'done' | 'paid' | 'in_progress' | null for a call update. One message per
 * update: closing and marking paid together sends the closing message, which
 * then thanks for the payment instead of asking for it.
 */
function decideCallEvent(before, after) {
  if (!before || !after) return null;
  if (before.done !== true && after.done === true) return 'done';
  if (before.paid !== true && after.paid === true) return 'paid';
  if (before.inProgress !== true && after.inProgress === true && after.done !== true) return 'in_progress';
  return null;
}

/**
 * Tell the client that their call moved to "בעבודה" / "בוצע" (with a payment
 * request when unpaid), or that their payment was received. Only to people who already wrote to the business
 * number (anti-ban: no cold messages), never after opt-out, never while the
 * agent is switched off. Each event is sent at most once per call.
 * deps = {now, getSender}
 */
async function handleCallUpdated(db, { uid, clientId, callId, before, after }, deps = {}) {
  const event = decideCallEvent(before, after);
  if (!event) return null;
  const now = (deps.now || (() => new Date()))();

  const config = await getConfigForUid(db, uid);
  if (!agentActive(config)) {
    logger.info('call update skipped: agent off', { callId, event });
    return { event, delivered: false, reason: 'agent_off' };
  }
  const client = await repo.getClient(db, uid, clientId);
  const phone = client ? normalizePhone(typeof client.phone === 'string' ? client.phone : String(client.phone ?? '')) : null;
  if (!phone) return { event, delivered: false, reason: 'no_phone' };

  const contact = await db.collection('whatsappContacts').doc(`${uid}_${phone}`).get();
  if (!contact.exists || !contact.data().lastInboundAt) {
    return { event, delivered: false, reason: 'never_wrote' };
  }
  if (contact.data().optOut === true) return { event, delivered: false, reason: 'opt_out' };

  // Claim first: a re-delivered trigger or a quick toggle never sends twice.
  if (!(await repo.claimOnce(db, `${uid}_${callId}_${event}`, now))) {
    return { event, delivered: false, reason: 'already_sent' };
  }
  // The closing message already confirmed the payment: no second message later.
  if (event === 'done' && after.paid === true) await repo.claimOnce(db, `${uid}_${callId}_paid`, now);

  // Calls opened in the app may not have a number yet.
  const callNumber = Number.isInteger(after.callNumber)
    ? after.callNumber
    : await repo.ensureCallNumber(db, uid, repo.callsCol(db, uid, clientId).doc(callId));
  const text = proactiveText(event, { ...after, callNumber }, config);
  const to = contact.data().chatId || phone;
  await (deps.getSender || getSender)('waha', { session: config.session }).sendText(to, text);

  // Context for the agent if the customer replies.
  const conv = await repo.findLatestConversation(db, uid, phone);
  if (conv) await repo.appendMessage(db, conv.id, { role: 'system', text: `נשלח ללקוח עדכון: ${text}`, now });
  logger.info('call update sent', { callId, event });
  return { event, delivered: true };
}

const onCallUpdatedNotifyClient = onDocumentUpdated(
  {
    document: 'users/{uid}/user_data/{clientId}/calls/{callId}',
    region: 'us-central1',
    secrets: [WAHA_API_KEY],
    retry: false,
  },
  async (event) => {
    const before = event.data && event.data.before.data();
    const after = event.data && event.data.after.data();
    if (!decideCallEvent(before, after)) return;
    try {
      await handleCallUpdated(getFirestore(), { ...event.params, before, after });
    } catch (e) {
      logger.error('call update notify failed', { callId: event.params.callId, code: e && e.code ? e.code : 'error' });
    }
  },
);

/** A new call: give it a number (from 101) and mark its client as recently active. */
async function handleCallCreated(db, { uid, clientId, ref, data }) {
  if (!Number.isInteger(data.callNumber)) await repo.ensureCallNumber(db, uid, ref);
  await repo.touchClientLastCall(db, uid, clientId, Number(data.timestamp) || Date.now());
}

// Name kept (it is deployed); it also keeps the client's lastCallAt.
const onCallCreatedAssignNumber = onDocumentCreated(
  { document: 'users/{uid}/user_data/{clientId}/calls/{callId}', region: 'us-central1' },
  async (event) => {
    const data = event.data && event.data.data();
    if (!data) return;
    try {
      await handleCallCreated(getFirestore(), { ...event.params, ref: event.data.ref, data });
    } catch (e) {
      logger.error('call created handling failed', { callId: event.params.callId, code: e && e.code ? e.code : 'error' });
    }
  },
);

/** Keep `phoneNormalized` in step with the free-text `phone` the app writes. */
async function handleClientWritten(ref, after) {
  if (!after) return false;
  const n = normalizePhone(typeof after.phone === 'string' ? after.phone : String(after.phone ?? '')) || null;
  if (after.phoneNormalized === n) return false;
  await ref.update({ phoneNormalized: n });
  return true;
}

const onClientWrittenNormalizePhone = onDocumentWritten(
  { document: 'users/{uid}/user_data/{clientId}', region: 'us-central1' },
  async (event) => {
    const after = event.data && event.data.after.exists ? event.data.after.data() : null;
    try {
      await handleClientWritten(event.data.after.ref, after);
    } catch (e) {
      logger.error('client phone normalize failed', { code: e && e.code ? e.code : 'error' });
    }
  },
);

module.exports = {
  decideCallEvent,
  handleCallCreated,
  handleCallUpdated,
  handleClientWritten,
  onCallCreatedAssignNumber,
  onCallUpdatedNotifyClient,
  onClientWrittenNormalizePhone,
};
