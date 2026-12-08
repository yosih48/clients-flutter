'use strict';

const crypto = require('node:crypto');

/**
 * WAHA (WhatsApp HTTP API) helpers: HTTP client, webhook signature check and
 * webhook payload normalization. No Firestore here.
 */

const REQUEST_TIMEOUT_MS = 15000;

/** `972501234567` -> `972501234567@c.us`; chat ids pass through. */
function toChatId(to) {
  const s = String(to || '');
  return s.includes('@') ? s : `${s.replace(/\D/g, '')}@c.us`;
}

/** Digits of a personal chat id (`...@c.us` / `...@s.whatsapp.net`), else null. */
function phoneFromChatId(chatId) {
  const m = /^(\d{7,15})@(c\.us|s\.whatsapp\.net)$/.exec(String(chatId || ''));
  return m ? m[1] : null;
}

/**
 * Verify `X-Webhook-Hmac` (hex HMAC-SHA512 of the raw body, keyed with the
 * webhook HMAC key). Constant-time compare.
 */
function verifySignature(rawBody, signature, key, algorithm) {
  if (!key || typeof signature !== 'string' || signature === '' || !rawBody) return false;
  if (algorithm && String(algorithm).toLowerCase() !== 'sha512') return false;
  const expected = crypto.createHmac('sha512', key).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Turn a WAHA `message` webhook body into an inbound record, or
 * {skip: reason} for anything the agent must not answer (own messages,
 * groups, status, channels, broadcasts).
 * Returned: {session, chatId, waMessageId, fromPhone|null, lid|null, type, text, contactName}
 */
function normalizeMessageEvent(body) {
  if (!body || typeof body !== 'object') return { skip: 'bad_body' };
  if (body.event !== 'message') return { skip: 'event' };
  const p = body.payload;
  if (!p || typeof p !== 'object') return { skip: 'bad_payload' };
  if (p.fromMe === true) return { skip: 'from_me' };
  const chatId = typeof p.from === 'string' ? p.from : '';
  if (!chatId) return { skip: 'no_from' };
  if (/@(g\.us|newsletter|broadcast)$/.test(chatId) || chatId === 'status@broadcast') return { skip: 'not_direct' };
  if (!/@(c\.us|s\.whatsapp\.net|lid)$/.test(chatId)) return { skip: 'not_direct' };
  if (typeof body.session !== 'string' || !body.session) return { skip: 'no_session' };
  if (typeof p.id !== 'string' || !p.id) return { skip: 'no_id' };

  const text = typeof p.body === 'string' ? p.body.trim() : '';
  const type = p.hasMedia === true ? 'media' : text ? 'text' : 'other';
  const data = p._data && typeof p._data === 'object' ? p._data : {};
  const contactName = [data.notifyName, data.pushName, data.verifiedBizName].find((v) => typeof v === 'string' && v.trim()) || null;

  return {
    session: body.session,
    chatId,
    waMessageId: p.id,
    fromPhone: phoneFromChatId(chatId),
    lid: chatId.endsWith('@lid') ? chatId : null,
    type,
    text: type === 'text' ? text.slice(0, 4000) : '',
    contactName: contactName ? contactName.trim().slice(0, 60) : null,
  };
}

/**
 * WAHA HTTP client for one session. fetchImpl/sleep are injectable for tests.
 * sendText(to, text, {humanize}) -> humanize: typing indicator and a short
 * random pause first (WAHA's anti-blocking advice).
 */
function createWahaClient({ baseUrl, apiKey, session, fetchImpl = globalThis.fetch, sleep, random = Math.random }) {
  if (!baseUrl || !apiKey || !session) throw new Error('waha_config_missing');
  const root = String(baseUrl).replace(/\/+$/, '');
  const pause = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

  async function call(method, path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${root}${path}`, {
        method,
        headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`waha_http_${res.status}`);
        err.code = `waha_http_${res.status}`;
        throw err;
      }
      const ct = (res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || '';
      return ct.includes('application/json') ? res.json() : null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async sendText(to, text, { humanize = false } = {}) {
      const chatId = toChatId(to);
      if (humanize) {
        try {
          await call('POST', '/api/startTyping', { session, chatId });
          await pause(1000 + Math.floor(random() * 2000));
          await call('POST', '/api/stopTyping', { session, chatId });
        } catch (e) {
          // Typing is cosmetic; never block the reply on it.
        }
      }
      return call('POST', '/api/sendText', { session, chatId, text });
    },

    async markSeen(chatId, messageId) {
      const body = { session, chatId: toChatId(chatId) };
      if (messageId) body.messageIds = [messageId];
      return call('POST', '/api/sendSeen', body);
    },

    /** Phone digits behind a `...@lid` id, or null when WAHA does not know it. */
    async phoneForLid(lid) {
      const res = await call('GET', `/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`);
      return res && typeof res.pn === 'string' ? phoneFromChatId(res.pn) : null;
    },
  };
}

module.exports = { toChatId, phoneFromChatId, verifySignature, normalizeMessageEvent, createWahaClient };
