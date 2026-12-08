'use strict';

const crypto = require('node:crypto');
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { verifySignature, normalizeMessageEvent } = require('./waha');
const { getSessionConfig } = require('./config');
const { getSender, WAHA_API_KEY } = require('./channels');

// Same value as the `hmac.key` of the session's webhook in WAHA.
const WAHA_WEBHOOK_HMAC_KEY = defineSecret('WAHA_WEBHOOK_HMAC_KEY');

// Older deliveries are rejected (replays); WAHA retries within seconds.
const MAX_AGE_MS = 10 * 60 * 1000;
const header = (req, name) => {
  const v = req.headers ? req.headers[name.toLowerCase()] : undefined;
  return Array.isArray(v) ? v[0] : v;
};

/** Phone digits for a `...@lid` chat, cached in wahaLids/{session}_{lid}. */
async function resolveLid(deps, session, lid) {
  const ref = deps.db.collection('wahaLids').doc(`${session}_${lid}`.replace(/[^A-Za-z0-9_.@-]/g, '_'));
  const cached = await ref.get();
  if (cached.exists && typeof cached.data().phone === 'string') return cached.data().phone;
  let phone = null;
  try {
    phone = await deps.getSender('waha', { session }).phoneForLid(lid);
  } catch (e) {
    console.error('waha lid lookup failed', e && e.code ? e.code : 'error');
  }
  if (phone) await ref.set({ phone, updatedAt: Timestamp.fromDate(deps.now()) });
  return phone;
}

/**
 * Authenticate and store one WAHA webhook delivery as whatsappInbound/{id}
 * (processed by processInbound). Returns {status, outcome}.
 * deps = {db, hmacKey, getSender, now}
 */
async function handleWebhook(req, deps) {
  if (req.method !== 'POST') return { status: 405, outcome: 'method' };
  const raw = req.rawBody;
  if (!verifySignature(raw, header(req, 'x-webhook-hmac'), deps.hmacKey, header(req, 'x-webhook-hmac-algorithm'))) {
    return { status: 401, outcome: 'bad_signature' };
  }
  const sentAt = Number(header(req, 'x-webhook-timestamp'));
  if (Number.isFinite(sentAt) && sentAt > 0 && Math.abs(deps.now().getTime() - sentAt) > MAX_AGE_MS) {
    return { status: 200, outcome: 'stale' };
  }
  let body = req.body;
  if (!body || typeof body !== 'object') {
    try {
      body = JSON.parse(Buffer.from(raw).toString('utf8'));
    } catch (e) {
      return { status: 400, outcome: 'bad_json' };
    }
  }

  if (body.event === 'session.status') {
    const status = body.payload && typeof body.payload.status === 'string' ? body.payload.status : '?';
    console.log('waha session status', { session: String(body.session || ''), status });
    return { status: 200, outcome: 'session_status' };
  }

  const msg = normalizeMessageEvent(body);
  if (msg.skip) return { status: 200, outcome: `skip_${msg.skip}` };

  const config = await getSessionConfig(deps.db, msg.session);
  if (!config) {
    console.warn('waha webhook for unknown session');
    return { status: 200, outcome: 'unknown_session' };
  }

  let fromPhone = msg.fromPhone;
  if (!fromPhone && msg.lid) fromPhone = await resolveLid(deps, msg.session, msg.lid);

  const now = deps.now();
  // Deterministic id: a retried delivery of the same message is stored once.
  const id = crypto.createHash('sha256').update(`${msg.session}|${msg.waMessageId}`).digest('hex').slice(0, 40);
  try {
    await deps.db.collection('whatsappInbound').doc(id).create({
      channel: 'waha',
      session: msg.session,
      chatId: msg.chatId,
      fromPhone: fromPhone || null,
      waMessageId: msg.waMessageId,
      type: msg.type,
      text: msg.text,
      contactName: msg.contactName,
      receivedAt: Timestamp.fromDate(now),
      expireAt: Timestamp.fromDate(new Date(now.getTime() + 7 * 24 * 3600 * 1000)),
    });
  } catch (e) {
    if (e && (e.code === 6 || e.code === 'already-exists')) return { status: 200, outcome: 'duplicate' };
    throw e;
  }
  return { status: 200, outcome: 'stored' };
}

const wahaWebhook = onRequest(
  {
    region: 'us-central1',
    secrets: [WAHA_WEBHOOK_HMAC_KEY, WAHA_API_KEY],
    timeoutSeconds: 30,
    maxInstances: 10,
  },
  async (req, res) => {
    try {
      const r = await handleWebhook(req, {
        db: getFirestore(),
        hmacKey: WAHA_WEBHOOK_HMAC_KEY.value(),
        getSender,
        now: () => new Date(),
      });
      if (r.status !== 200) console.warn('waha webhook rejected', r.outcome);
      res.status(r.status).send(r.status === 200 ? 'ok' : r.outcome);
    } catch (e) {
      console.error('waha webhook failed', e && e.code ? e.code : 'error');
      res.status(500).send('error');
    }
  },
);

module.exports = { handleWebhook, wahaWebhook, WAHA_WEBHOOK_HMAC_KEY };
