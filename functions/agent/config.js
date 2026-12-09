'use strict';

const { normalizePhone } = require('./phone');
const { DEFAULTS, LIMITS } = require('./constants');

// Bounds for the daily limits the owner can set (calls: 0 = none via WhatsApp).
const CALLS_PER_DAY_MAX = 50;
const MESSAGES_PER_DAY_MIN = 10;
const MESSAGES_PER_DAY_MAX = 500;

/** Daily WhatsApp call limit for one client: their own if set, else the business default. */
function callLimitFor(config, client) {
  const own = client && client.agentMaxCallsPerDay;
  return Number.isInteger(own) && own >= 0 && own <= CALLS_PER_DAY_MAX ? own : config.maxCallsPerDay;
}

/**
 * Agent configuration, one doc per WAHA session: wahaSessions/{session}
 * {
 *   uid: string                 owner's Firebase Auth uid (users/{uid})
 *   enabled: boolean            false switches the agent off (default on)
 *   ownerPhones: string[]       owner's personal numbers (any format)
 *   businessName?: string
 *   agentName?: string
 *   paymentLink?: string        fixed Bit/PayBox link
 *   paymentLabel?: string       e.g. 'ביט' / 'פייבוקס'
 *   summaryHour?: number        0-23, Israel time (default 8)
 *   summaryDays?: number[]      0=Sunday..6 (default Sun-Fri)
 *   stuckDays?: number          open longer than this -> alert (default 3)
 *   notifyNewCalls?: boolean    message the owner on each new WhatsApp call (default true)
 *   extraInstructions?: string  owner's own instructions for the agent (max 500 chars)
 * }
 * Server-only: clients must not read or write it.
 */
const COLLECTION = 'wahaSessions';

const SAFE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const EXTRA_MAX = 500;

function shape(session, d) {
  if (!d || typeof d.uid !== 'string' || !d.uid) return null;
  const intIn = (v, lo, hi, def) => (Number.isInteger(v) && v >= lo && v <= hi ? v : def);
  const ownerPhones = (Array.isArray(d.ownerPhones) ? d.ownerPhones : [])
    .map((p) => normalizePhone(typeof p === 'string' ? p : ''))
    .filter(Boolean);
  const days = Array.isArray(d.summaryDays) ? d.summaryDays.filter((x) => Number.isInteger(x) && x >= 0 && x <= 6) : null;
  return {
    session,
    uid: d.uid,
    enabled: d.enabled !== false,
    ownerPhones,
    businessName: typeof d.businessName === 'string' ? d.businessName.trim() : '',
    agentName: typeof d.agentName === 'string' ? d.agentName.trim() : '',
    paymentLink: typeof d.paymentLink === 'string' && /^https:\/\/\S+$/.test(d.paymentLink.trim()) ? d.paymentLink.trim() : '',
    paymentLabel: typeof d.paymentLabel === 'string' && d.paymentLabel.trim() ? d.paymentLabel.trim() : DEFAULTS.PAYMENT_LABEL,
    summaryHour: intIn(d.summaryHour, 0, 23, DEFAULTS.SUMMARY_HOUR),
    summaryDays: days && days.length > 0 ? days : DEFAULTS.SUMMARY_DAYS,
    stuckDays: intIn(d.stuckDays, 1, 60, DEFAULTS.STUCK_DAYS),
    notifyNewCalls: d.notifyNewCalls !== false,
    maxCallsPerDay: intIn(d.maxCallsPerDay, 0, CALLS_PER_DAY_MAX, LIMITS.MAX_CALLS_PER_PHONE_PER_DAY),
    maxMessagesPerDay: intIn(d.maxMessagesPerDay, MESSAGES_PER_DAY_MIN, MESSAGES_PER_DAY_MAX, LIMITS.MAX_MESSAGES_PER_PHONE_PER_DAY),
    extraInstructions: typeof d.extraInstructions === 'string' ? d.extraInstructions.trim().slice(0, EXTRA_MAX) : '',
    lastSummaryDay: typeof d.lastSummaryDay === 'string' ? d.lastSummaryDay : null,
  };
}

async function getSessionConfig(db, session) {
  if (typeof session !== 'string' || !SAFE_ID.test(session)) return null;
  const doc = await db.collection(COLLECTION).doc(session).get();
  return doc.exists ? shape(doc.id, doc.data()) : null;
}

/** The config whose owner is `uid` (first match), or null. */
async function getConfigForUid(db, uid) {
  const snap = await db.collection(COLLECTION).where('uid', '==', uid).limit(1).get();
  return snap.empty ? null : shape(snap.docs[0].id, snap.docs[0].data());
}

async function listConfigs(db) {
  const snap = await db.collection(COLLECTION).get();
  return snap.docs.map((d) => shape(d.id, d.data())).filter(Boolean);
}

/**
 * The agent may talk to people now. Every proactive path (status updates,
 * reminders) must check this too, not only inbound messages.
 */
function agentActive(config) {
  return !!config && !!config.uid && config.enabled !== false;
}

function isOwnerPhone(config, phone) {
  return !!config && !!phone && config.ownerPhones.includes(phone);
}

module.exports = { CALLS_PER_DAY_MAX, MESSAGES_PER_DAY_MIN, MESSAGES_PER_DAY_MAX, callLimitFor, EXTRA_MAX, COLLECTION, getSessionConfig, getConfigForUid, listConfigs, agentActive, isOwnerPhone, shape };
