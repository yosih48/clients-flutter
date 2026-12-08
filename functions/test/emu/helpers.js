'use strict';

const assert = require('node:assert/strict');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

function getDb() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run via npm run test:emu');
  if (getApps().length === 0) initializeApp({ projectId: 'demo-agent-test' });
  return getFirestore();
}

/** Delete everything the agent and the app data of `uid` wrote (files run in parallel: own ids only). */
async function cleanup(db, uid, session) {
  for (const c of (await db.collection('users').doc(uid).collection('user_data').get()).docs) {
    for (const call of (await c.ref.collection('calls').get()).docs) await call.ref.delete();
    await c.ref.delete();
  }
  for (const d of (await db.collection('agentConversations').where('uid', '==', uid).get()).docs) {
    for (const m of (await d.ref.collection('messages').get()).docs) await m.ref.delete();
    await d.ref.delete();
  }
  for (const col of ['whatsappContacts', 'agentNotified']) {
    for (const d of (await db.collection(col).get()).docs) if (d.id.startsWith(`${uid}_`)) await d.ref.delete();
  }
  for (const d of (await db.collection('whatsappInbound').where('session', '==', session).get()).docs) await d.ref.delete();
  await db.collection('wahaSessions').doc(session).delete();
  await db.collection('agentCounters').doc(uid).delete();
}

/** Recording sender. */
function makeSender() {
  const sent = [];
  return {
    sent,
    sendText: async (to, text) => {
      sent.push({ to, text });
    },
    markSeen: async () => {},
    phoneForLid: async () => null,
  };
}

/** Scripted LLM: steps is a list of {calls:[{name,args}]} or {text}. */
function scriptedLlm(steps) {
  const seen = [];
  let i = 0;
  return {
    seen,
    async generate(input) {
      seen.push(JSON.parse(JSON.stringify(input)));
      const step = steps[Math.min(i, steps.length - 1)];
      i += 1;
      if (step.calls) return { text: null, functionCalls: step.calls, usage: { inputTokens: 1, outputTokens: 1 } };
      return { text: step.text, functionCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
}

module.exports = { getDb, cleanup, makeSender, scriptedLlm };
