'use strict';

const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { defineSecret } = require('firebase-functions/params');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const repo = require('./repo');
const { runAgentTurn } = require('./core');
const { LIMITS, MESSAGES, OPT_OUT_KEYWORDS } = require('./constants');
const { israelDayKey } = require('./hours');
const { normalizePhone } = require('./phone');
const { notifyOwner } = require('./notify');
const { createLlm } = require('./llm');
const { getSender, WAHA_API_KEY } = require('./channels');
const { getSessionConfig, agentActive, isOwnerPhone } = require('./config');

const convRef = (db, id) => db.collection(repo.CONVERSATIONS).doc(id);
const contactRef = (db, id) => db.collection('whatsappContacts').doc(id);
const ts = (d) => Timestamp.fromDate(d);

/** Transmit only; a failed send is logged (ids only) and never aborts processing. */
async function safeSend(deps, conversationId, to, text, opts) {
  try {
    await deps.sender.sendText(to, text, opts);
  } catch (e) {
    console.error('inbound send failed', conversationId || '-', e && e.code ? e.code : 'error');
  }
}

/** Persist a fixed reply as an agent message, then transmit it. */
async function say(deps, conversationId, to, text, now) {
  await repo.appendMessage(deps.db, conversationId, { role: 'agent', text, now });
  await safeSend(deps, conversationId, to, text);
}

/** Send `text` unless this contact already got the `field` reply today. */
async function sendOncePerDay(deps, contactId, field, to, text, now) {
  const ref = contactRef(deps.db, contactId);
  const day = israelDayKey(now);
  if (((await ref.get()).data() || {})[field] === day) return false;
  await ref.set({ [field]: day }, { merge: true });
  await safeSend(deps, null, to, text);
  return true;
}

async function findOrCreateConversation(db, { uid, session, phone, chatId, role, channel, now }) {
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await db.runTransaction(async (tx) => {
        const found = await repo.findOpenConversation(db, uid, phone, now, tx);
        if (found) return { id: found.id, created: false };
        const id = await repo.createConversation(db, { uid, session, phone, chatId, role, channel, clientId: null, now, tx });
        return { id, created: true };
      });
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 100 + Math.random() * 300 * (attempt + 1)));
    }
  }
  throw lastErr;
}

/** Count this message against the phone's daily cap; true when over it. */
async function overDailyLimit(db, contactId, now) {
  const ref = contactRef(db, `${contactId}_d${israelDayKey(now)}`);
  await ref.set(
    { count: FieldValue.increment(1), expireAt: ts(new Date(now.getTime() + 2 * 24 * 3600 * 1000)) },
    { merge: true },
  );
  return (((await ref.get()).data() || {}).count || 0) > LIMITS.MAX_MESSAGES_PER_PHONE_PER_DAY;
}

async function createKick(deps, ctx) {
  const now = deps.now();
  await deps.db.collection('whatsappInbound').doc(`kick_${ctx.conversationId}_${Date.now()}`).set({
    type: 'kick',
    channel: ctx.channel,
    session: ctx.session,
    conversationId: ctx.conversationId,
    receivedAt: ts(now),
    expireAt: ts(new Date(now.getTime() + 7 * 24 * 3600 * 1000)),
  });
}

/** Holds the lock across turns. Returns {replied, kicked}. */
async function runLoop(deps, ctx, holder, startedMs) {
  const { db } = deps;
  const conversationId = ctx.conversationId;
  const kickAfterMs = deps.kickAfterMs ?? 50000;
  let acquired = true;
  let replied = false;
  while (acquired) {
    try {
      // Let a burst of messages arrive, then answer them together.
      await deps.sleep(LIMITS.AGGREGATION_WAIT_MS);
      if (!(await repo.renewLock(db, conversationId, holder, deps.now()))) break;
      const pending = await repo.listUnhandledInbound(db, conversationId);
      if (pending.length > 0) {
        const turn = await runAgentTurn(
          { ...ctx },
          { llm: deps.llm, notifyOwner: deps.notifyOwner, sender: deps.sender, push: deps.push, now: deps.now },
        );
        // Mark handled before transmitting so a slow send cannot cause a re-run.
        // Also the ones that arrived after `pending` was read but that the turn answered.
        const answered = new Set([...pending.map((m) => m.id), ...(turn.seen || [])]);
        await repo.markHandled(db, conversationId, [...answered]);
        await safeSend(deps, conversationId, ctx.chatId || ctx.phone, turn.reply, { humanize: true });
        replied = true;
      }
    } finally {
      await repo.releaseLock(db, conversationId, holder);
    }
    // A message that landed during the turn is picked up here (or by whoever grabs the free lock).
    if ((await repo.listUnhandledInbound(db, conversationId)).length === 0) break;
    if (Date.now() - startedMs > kickAfterMs) {
      await createKick(deps, ctx);
      return { replied, kicked: true };
    }
    acquired = await repo.tryAcquireLock(db, conversationId, holder, deps.now());
  }
  return { replied, kicked: false };
}

async function processKick(inbound, deps, startedMs) {
  const { db } = deps;
  const snap = await convRef(db, inbound.conversationId).get();
  if (!snap.exists) return { outcome: 'queued' };
  const conv = snap.data();
  const config = await getSessionConfig(db, conv.session);
  if (!agentActive(config) || config.uid !== conv.uid) return { outcome: 'inactive' };
  if (!(await repo.tryAcquireLock(db, inbound.conversationId, inbound.id, deps.now()))) return { outcome: 'queued' };
  const ctx = {
    db,
    uid: conv.uid,
    config,
    session: conv.session,
    role: conv.role,
    clientId: conv.clientId || null,
    conversationId: inbound.conversationId,
    phone: conv.phone,
    chatId: conv.chatId,
    contactName: null,
    channel: conv.channel,
  };
  const kickDeps = deps.getSender ? { ...deps, sender: deps.getSender(conv.channel, { session: conv.session }) } : deps;
  const { replied } = await runLoop(kickDeps, ctx, inbound.id, startedMs);
  return { outcome: replied ? 'replied' : 'queued' };
}

/**
 * inbound = {id, channel ('waha'|'test'), session, chatId, fromPhone, waMessageId?, type, text, contactName?}
 * deps = {db, llm, sender, getSender?, notifyOwner, now, sleep}
 */
async function processInboundDoc(inbound, deps) {
  const { db } = deps;
  const startedMs = Date.now();
  if (inbound.type === 'kick') return processKick(inbound, deps, startedMs);
  const now = deps.now();

  const config = await getSessionConfig(db, inbound.session);
  if (!config) return { outcome: 'unknown_session' };
  // Switched off: stay silent (the owner answers the number by hand).
  if (!agentActive(config)) return { outcome: 'inactive' };

  const chatId = typeof inbound.chatId === 'string' && inbound.chatId ? inbound.chatId : null;
  const phone = normalizePhone(inbound.fromPhone);
  if (!phone) {
    // A @lid WAHA could not map to a number: we cannot tell who this is.
    if (chatId) await sendOncePerDay(deps, `${config.uid}_lid_${chatId}`.slice(0, 200), 'lastUnresolvedReplyDay', chatId, MESSAGES.UNRESOLVED, now);
    return { outcome: 'unresolved' };
  }
  const to = chatId || phone;
  const role = isOwnerPhone(config, phone) ? 'owner' : 'customer';
  const contactId = `${config.uid}_${phone}`;

  if (inbound.type !== 'text' || typeof inbound.text !== 'string' || !inbound.text.trim()) {
    await safeSend(deps, null, to, MESSAGES.NON_TEXT);
    return { outcome: 'nontext' };
  }
  const text = inbound.text.trim();

  // Remember how to reach this person (proactive updates go only to people who wrote to us).
  await contactRef(db, contactId).set({ uid: config.uid, phone, chatId: to, lastInboundAt: ts(now) }, { merge: true });

  if (role === 'customer' && OPT_OUT_KEYWORDS.includes(text.toLowerCase())) {
    await contactRef(db, contactId).set({ optOut: true, optOutAt: ts(now) }, { merge: true });
    await safeSend(deps, null, to, MESSAGES.OPT_OUT_CONFIRMATION);
    return { outcome: 'optout' };
  }

  const { id: conversationId } = await findOrCreateConversation(db, {
    uid: config.uid,
    session: config.session,
    phone,
    chatId: to,
    role,
    channel: inbound.channel,
    now,
  });
  await repo.appendMessage(db, conversationId, { role: 'customer', text, now });
  const conv = (await convRef(db, conversationId).get()).data();
  const log = (outcome) => console.log('inbound', { conversationId, outcome });

  let clientId = conv.clientId || null;
  if (role === 'customer') {
    if (!clientId) {
      const clients = await repo.findClientsByPhone(db, config.uid, phone);
      if (clients.length > 1) {
        // Several clients share this phone: never list names; the owner sorts it out.
        await repo.markHandled(db, conversationId, (await repo.listUnhandledInbound(db, conversationId)).map((m) => m.id));
        const first = await sendOncePerDay(deps, contactId, 'lastAmbiguousReplyDay', to, MESSAGES.AMBIGUOUS, now);
        if (first) {
          await notifyOwner(config, deps.sender, `הודעה ממספר שרשום אצל כמה לקוחות (${repo.localPhone(phone)}):\n${text.slice(0, 200)}\nכדאי לאחד את הכרטיסים באפליקציה.`);
        }
        log('ambiguous');
        return { outcome: 'ambiguous' };
      }
      if (clients.length === 1) {
        clientId = clients[0].id;
        await convRef(db, conversationId).update({ clientId });
      }
      // No match: clientId stays null and the agent asks for a name (register_client).
    }
    if (await overDailyLimit(db, contactId, now)) {
      await repo.markHandled(db, conversationId, (await repo.listUnhandledInbound(db, conversationId)).map((m) => m.id));
      if (await sendOncePerDay(deps, contactId, 'lastDailyLimitDay', to, MESSAGES.DAILY_LIMIT, now)) {
        await notifyOwner(config, deps.sender, `לקוח עבר את מכסת ההודעות היומית (${repo.localPhone(phone)}). כדאי לחזור אליו.`);
      }
      log('daily_limit');
      return { outcome: 'daily_limit' };
    }
  }

  if (inbound.waMessageId && deps.sender.markSeen) {
    try {
      await deps.sender.markSeen(to, inbound.waMessageId);
    } catch (e) {
      console.error('inbound seen failed', conversationId, e && e.code ? e.code : 'error');
    }
  }

  const holder = inbound.id;
  if (!(await repo.tryAcquireLock(db, conversationId, holder, deps.now()))) {
    log('queued');
    return { outcome: 'queued' };
  }
  const ctx = {
    db,
    uid: config.uid,
    config,
    session: config.session,
    role,
    clientId,
    conversationId,
    phone,
    chatId: to,
    contactName: inbound.contactName || null,
    channel: inbound.channel,
  };
  const { replied } = await runLoop(deps, ctx, holder, startedMs);
  log(replied ? 'replied' : 'queued');
  return { outcome: replied ? 'replied' : 'queued' };
}

// Gemini Developer API key (Google AI Studio): firebase functions:secrets:set GEMINI_API_KEY
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');

const processInbound = onDocumentCreated(
  {
    document: 'whatsappInbound/{id}',
    region: 'us-central1',
    timeoutSeconds: 120,
    retry: false,
    secrets: [GEMINI_API_KEY, WAHA_API_KEY],
  },
  async (event) => {
    const data = event.data && event.data.data();
    if (!data) return;
    try {
      await processInboundDoc(
        { id: event.params.id, ...data },
        {
          db: getFirestore(),
          llm: createLlm({ apiKey: GEMINI_API_KEY.value() }),
          sender: data.type === 'kick' ? null : getSender(data.channel, { session: data.session }),
          getSender,
          notifyOwner,
          now: () => new Date(),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        },
      );
    } catch (e) {
      console.error('processInbound failed', event.params.id, e && e.code ? e.code : 'error');
    }
  },
);

module.exports = { processInboundDoc, processInbound, createKick };
