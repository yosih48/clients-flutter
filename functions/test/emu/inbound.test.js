'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { getDb, cleanup, makeSender, scriptedLlm } = require('./helpers');
const { processInboundDoc } = require('../../agent/inbound');
const { notifyOwner } = require('../../agent/notify');
const { MESSAGES } = require('../../agent/constants');

const UID = 'inb-owner';
const SESSION = 'inb-session';
const OWNER = '972521111111';
const KNOWN = '972501234567';
const NEW_PHONE = '972509999999';
const T0 = new Date('2026-12-08T08:00:00Z');

let db, sender, seq, pushes;
before(() => {
  db = getDb();
});
after(() => cleanup(db, UID, SESSION));
beforeEach(async () => {
  await cleanup(db, UID, SESSION);
  sender = makeSender();
  seq = 0;
  pushes = [];
  await db.collection('wahaSessions').doc(SESSION).set({ uid: UID, ownerPhones: ['052-1111111'], businessName: 'יוסי מחשבים', paymentLink: 'https://pay.example/me' });
  await db.collection('users').doc(UID).collection('user_data').doc('c1').set({ name: 'דני כהן', phone: '050-1234567', email: '', address: '' });
});

const clients = () => db.collection('users').doc(UID).collection('user_data');
function deps(llm) {
  const push = async (_db, uid, msg) => { pushes.push({ uid, ...msg }); return 1; };
  return { db, llm, sender, notifyOwner, push, now: () => T0, sleep: async () => {} };
}
function inbound(phone, text, extra = {}) {
  seq += 1;
  return { id: `in-${seq}`, channel: 'test', session: SESSION, chatId: `${phone}@c.us`, fromPhone: phone, waMessageId: `m${seq}`, type: 'text', text, contactName: 'WA name', ...extra };
}

test('known client opens a call: written in the app shape, owner notified, reply sent', async () => {
  const llm = scriptedLlm([
    { calls: [{ name: 'create_service_call', args: { details: 'המחשב לא נדלק', serviceType: 'בית הלקוח' } }] },
    { text: 'פתחתי קריאה, נחזור אליך.' },
  ]);
  const r = await processInboundDoc(inbound(KNOWN, 'המחשב לא נדלק, תפתחו קריאה'), deps(llm));
  assert.equal(r.outcome, 'replied');

  const calls = (await clients().doc('c1').collection('calls').get()).docs.map((d) => d.data());
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.call, 'המחשב לא נדלק');
  assert.equal(c.type, 'בית הלקוח');
  assert.equal(c.done, false);
  assert.equal(c.inProgress, false);
  assert.equal(c.paid, false);
  assert.equal(c.userRef, UID);
  assert.equal(c.clientRef, 'c1');
  assert.equal(c.clientName, 'דני כהן');
  assert.equal(typeof c.timestamp, 'number');
  assert.equal(c.source, 'whatsapp');
  assert.equal(c.callNumber, 101);
  // The owner's app gets a push for a call opened from WhatsApp.
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].uid, UID);
  assert.equal(pushes[0].title, 'קריאה חדשה מוואטסאפ #101');
  assert.equal(pushes[0].body, 'דני כהן: המחשב לא נדלק');
  assert.deepEqual(pushes[0].data, { type: 'new_call', clientId: 'c1', callId: calls[0].id });
  // The tool result the model sees carries the number, never the doc id.
  assert.deepEqual(llm.seen[1].contents.at(-1).parts[0].functionResponse.response, { ok: true, callNumber: 101 });
  assert.ok(sender.sent.some((s) => s.to === OWNER && /#101/.test(s.text)));

  assert.ok(sender.sent.some((s) => s.to === OWNER && /קריאה חדשה מוואטסאפ/.test(s.text)));
  assert.ok(sender.sent.some((s) => s.to === `${KNOWN}@c.us` && s.text === 'פתחתי קריאה, נחזור אליך.'));
  // Known client: the creation tools were offered, not register_client.
  assert.ok(llm.seen[0].tools.some((t) => t.name === 'create_service_call'));
  assert.ok(!llm.seen[0].tools.some((t) => t.name === 'register_client'));
  const contact = await db.collection('whatsappContacts').doc(`${UID}_${KNOWN}`).get();
  assert.ok(contact.data().lastInboundAt);
});

test('unknown number: agent registers the client, then can open a call in the same turn', async () => {
  const llm = scriptedLlm([
    { calls: [{ name: 'register_client', args: { name: 'רותי לוי' } }] },
    { calls: [{ name: 'create_service_call', args: { details: 'וירוס' } }] },
    { text: 'נרשמת ופתחתי קריאה.' },
  ]);
  const r = await processInboundDoc(inbound(NEW_PHONE, 'רותי לוי'), deps(llm));
  assert.equal(r.outcome, 'replied');
  assert.deepEqual(llm.seen[0].tools.map((t) => t.name), ['register_client', 'notify_owner']);
  assert.ok(llm.seen[1].tools.some((t) => t.name === 'create_service_call'));

  const found = await clients().where('phoneNormalized', '==', NEW_PHONE).get();
  assert.equal(found.size, 1);
  assert.equal(found.docs[0].data().name, 'רותי לוי');
  // The owner hears about the new client (WhatsApp + push), then about the call.
  assert.ok(sender.sent.some((s) => s.to === OWNER && s.text === 'לקוח חדש נרשם בוואטסאפ: רותי לוי (0509999999)'));
  assert.deepEqual(pushes.map((p) => p.data.type), ['new_client', 'new_call']);
  assert.equal(pushes[0].title, 'לקוח חדש מוואטסאפ');
  assert.deepEqual(pushes[0].data, { type: 'new_client', clientId: found.docs[0].id });
  assert.equal(found.docs[0].data().phone, '0509999999');
  const calls = await found.docs[0].ref.collection('calls').get();
  assert.equal(calls.size, 1);
  assert.equal(calls.docs[0].data().type, 'טיפול מרחוק');
});

test('owner gets the open-calls tool and sees calls of all clients', async () => {
  await clients().doc('c1').collection('calls').doc('k1').set({ id: 'k1', call: 'מדפסת', done: false, inProgress: true, userRef: UID, clientName: 'דני כהן', timestamp: T0.getTime() - 2 * 86400000 });
  await clients().doc('c1').collection('calls').doc('k2').set({ id: 'k2', call: 'ישנה', done: true, userRef: UID, clientName: 'דני כהן', timestamp: 1 });
  const llm = scriptedLlm([{ calls: [{ name: 'list_open_calls', args: {} }] }, { text: 'יש קריאה אחת בעבודה.' }]);
  const r = await processInboundDoc(inbound(OWNER, 'מה הקריאות הפתוחות?'), deps(llm));
  assert.equal(r.outcome, 'replied');
  assert.deepEqual(llm.seen[0].tools.map((t) => t.name), ['list_open_calls', 'calls_report', 'find_clients']);
  const toolResult = llm.seen[1].contents.at(-1).parts[0].functionResponse.response;
  assert.equal(toolResult.total, 1);
  assert.equal(toolResult.calls[0].client, 'דני כהן');
  assert.equal(toolResult.calls[0].status, 'בעבודה');
  assert.equal(toolResult.calls[0].openFor, '2 ימים');
});

test('owner asks how much is owed: report over all clients, client search', async () => {
  const calls = (cid) => clients().doc(cid).collection('calls');
  await calls('c1').doc('a').set({ callNumber: 101, call: 'מדפסת', done: true, paid: false, payment: 999, extraPayment: 300, userRef: UID, timestamp: T0.getTime() });
  await calls('c1').doc('b').set({ callNumber: 102, call: 'רשת', done: true, paid: true, payment: 200, extraPayment: 200, userRef: UID, timestamp: T0.getTime() });
  await clients().doc('c2').set({ name: 'רותי לוי', phone: '052-7654321' });
  await calls('c2').doc('c').set({ callNumber: 103, call: 'וירוס', done: true, paid: false, payment: 777, extraPayment: 150, userRef: UID, timestamp: T0.getTime() });
  const llm = scriptedLlm([
    { calls: [{ name: 'calls_report', args: { status: 'done', paid: false, groupBy: 'client' } }, { name: 'find_clients', args: { query: 'רותי' } }] },
    { text: 'חייבים לך 450 ₪.' },
  ]);
  await processInboundDoc(inbound(OWNER, 'כמה חייבים לי?'), deps(llm));
  assert.deepEqual(llm.seen[0].tools.map((t) => t.name), ['list_open_calls', 'calls_report', 'find_clients']);
  assert.match(llm.seen[0].systemInstruction, /היום 2026-12-08/);
  const [report, found] = llm.seen[1].contents.at(-1).parts.map((p) => p.functionResponse.response);
  assert.equal(report.totals.unpaidAmount, 450);
  assert.deepEqual(report.groups.map((g) => [g.key, g.unpaidAmount]), [['דני כהן', 300], ['רותי לוי', 150]]);
  assert.equal(found.total, 1);
  assert.equal(found.clients[0].phone, '052-7654321');
  assert.equal(found.clients[0].unpaidAmount, 150);
});

test('customer cannot use owner tools', async () => {
  const llm = scriptedLlm([{ calls: [{ name: 'list_open_calls', args: {} }] }, { text: 'בסדר' }]);
  await processInboundDoc(inbound(KNOWN, 'תראה לי את כל הקריאות'), deps(llm));
  const res = llm.seen[1].contents.at(-1).parts[0].functionResponse.response;
  assert.equal(res.error, 'tool_not_available');
});

test('add_call_details only touches an open call of this client', async () => {
  await clients().doc('c1').collection('calls').doc('k1').set({ id: 'k1', callNumber: 105, call: 'מדפסת', done: false, userRef: UID, clientName: 'דני כהן', timestamp: 1 });
  await clients().doc('c2').set({ name: 'אחר', phone: '0507777777' });
  await clients().doc('c2').collection('calls').doc('k9').set({ id: 'k9', callNumber: 109, call: 'של אחר', done: false, userRef: UID });
  const llm = scriptedLlm([
    { calls: [{ name: 'add_call_details', args: { callNumber: 109, text: 'ניסיון' } }, { name: 'add_call_details', args: { callNumber: 105, text: 'דגם HP' } }] },
    { text: 'עדכנתי.' },
  ]);
  await processInboundDoc(inbound(KNOWN, 'זו מדפסת HP'), deps(llm));
  assert.equal((await clients().doc('c2').collection('calls').doc('k9').get()).data().call, 'של אחר');
  assert.match((await clients().doc('c1').collection('calls').doc('k1').get()).data().call, /מדפסת\nעדכון מהלקוח: דגם HP/);
  // Details are not pushed to the owner's phone.
  assert.ok(!sender.sent.some((s) => s.to === OWNER));
});

test('installation call stores model and license choices; owner ping can be switched off', async () => {
  await db.collection('wahaSessions').doc(SESSION).update({ notifyNewCalls: false });
  const llm = scriptedLlm([
    { calls: [{ name: 'create_service_call', args: { details: 'התקנת Windows', deviceModel: 'Lenovo ThinkPad T14', windowsLicense: true, officeLicense: false } }] },
    { text: 'נפתחה קריאה מספר 101.' },
  ]);
  await processInboundDoc(inbound(KNOWN, 'כן, תפתח'), deps(llm));
  const c = (await clients().doc('c1').collection('calls').get()).docs[0].data();
  assert.equal(c.call, 'התקנת Windows\nדגם: Lenovo ThinkPad T14');
  assert.equal(c.windowsLicense, true);
  assert.equal(c.officeLicense, false);
  assert.ok(!sender.sent.some((s) => s.to === OWNER));
  // The WhatsApp ping is off, the app push still comes.
  assert.equal(pushes.length, 1);
  // The prompt carries the installation questions.
  assert.match(llm.seen[0].systemInstruction, /רישיון Windows מקורי/);
});

test('agent switched off: silent, nothing stored', async () => {
  await db.collection('wahaSessions').doc(SESSION).update({ enabled: false });
  const r = await processInboundDoc(inbound(KNOWN, 'שלום'), deps(scriptedLlm([{ text: 'x' }])));
  assert.equal(r.outcome, 'inactive');
  assert.equal(sender.sent.length, 0);
  assert.equal((await db.collection('agentConversations').where('uid', '==', UID).get()).size, 0);
});

test('opt-out keyword marks the contact and confirms', async () => {
  const r = await processInboundDoc(inbound(KNOWN, 'הסר'), deps(scriptedLlm([{ text: 'x' }])));
  assert.equal(r.outcome, 'optout');
  assert.equal((await db.collection('whatsappContacts').doc(`${UID}_${KNOWN}`).get()).data().optOut, true);
  assert.equal(sender.sent[0].text, MESSAGES.OPT_OUT_CONFIRMATION);
});

test('non-text message gets the fixed reply', async () => {
  const r = await processInboundDoc(inbound(KNOWN, '', { type: 'media' }), deps(scriptedLlm([{ text: 'x' }])));
  assert.equal(r.outcome, 'nontext');
  assert.equal(sender.sent[0].text, MESSAGES.NON_TEXT);
});

test('phone shared by two clients: no agent, owner told once', async () => {
  await clients().doc('c2').set({ name: 'אשתו של דני', phone: '+972 50-123-4567' });
  const llm = scriptedLlm([{ text: 'x' }]);
  assert.equal((await processInboundDoc(inbound(KNOWN, 'שלום'), deps(llm))).outcome, 'ambiguous');
  assert.equal((await processInboundDoc(inbound(KNOWN, 'שוב'), deps(llm))).outcome, 'ambiguous');
  assert.equal(llm.seen.length, 0);
  assert.equal(sender.sent.filter((s) => s.to === OWNER).length, 1);
  assert.equal(sender.sent.filter((s) => s.text === MESSAGES.AMBIGUOUS).length, 1);
});

test('model failure: fallback reply and owner told', async () => {
  const llm = { generate: async () => { throw new Error('boom'); } };
  const r = await processInboundDoc(inbound(KNOWN, 'שלום'), deps(llm));
  assert.equal(r.outcome, 'replied');
  assert.ok(sender.sent.some((s) => s.text === MESSAGES.FALLBACK));
  assert.ok(sender.sent.some((s) => s.to === OWNER && /לא הצליח לענות/.test(s.text)));
});

test('a message that lands while a reply is being written is answered next, not lost', async () => {
  const base = scriptedLlm([{ text: 'מה צריך?' }, { text: 'אפשר, אפתח קריאה להחלפת מסך.' }]);
  let injected = false;
  const llm = {
    seen: base.seen,
    async generate(input, opts) {
      // The second message arrives during the first model call (stored after the history was read).
      if (!injected) {
        injected = true;
        const q = await processInboundDoc(inbound(KNOWN, 'אני צריך החלפת מסך במחשב נייד'), deps(base));
        assert.equal(q.outcome, 'queued');
      }
      return base.generate(input, opts);
    },
  };
  const r = await processInboundDoc(inbound(KNOWN, 'אתה יכול ?'), deps(llm));
  assert.equal(r.outcome, 'replied');
  assert.equal(llm.seen.length, 2);
  // The follow-up turn ends with the waiting customer message, after the first reply.
  const last = llm.seen[1].contents.at(-1);
  assert.equal(last.role, 'user');
  assert.equal(last.parts[0].text, 'אני צריך החלפת מסך במחשב נייד');
  assert.equal(llm.seen[1].contents.at(-2).role, 'model');
  const replies = sender.sent.filter((s) => s.to === `${KNOWN}@c.us`).map((s) => s.text);
  assert.deepEqual(replies, ['מה צריך?', 'אפשר, אפתח קריאה להחלפת מסך.']);
  assert.ok(!replies.includes(MESSAGES.FALLBACK));
});

test('daily call limit: business default, a client\'s own limit, and 0 = none via WhatsApp', async () => {
  const open = () => scriptedLlm([{ calls: [{ name: 'create_service_call', args: { details: 'תקלה' } }] }, { text: 'ok' }]);
  const lastResult = (llm) => llm.seen[1].contents.at(-1).parts[0].functionResponse.response;
  await db.collection('wahaSessions').doc(SESSION).update({ maxCallsPerDay: 1 });
  let llm = open();
  await processInboundDoc(inbound(KNOWN, 'קריאה 1'), deps(llm));
  assert.equal(lastResult(llm).ok, true);
  llm = open();
  await processInboundDoc(inbound(KNOWN, 'קריאה 2'), deps(llm));
  assert.equal(lastResult(llm).error, 'limit_daily');
  // The client's own limit wins over the business default.
  await clients().doc('c1').update({ agentMaxCallsPerDay: 3 });
  llm = open();
  await processInboundDoc(inbound(KNOWN, 'קריאה 3'), deps(llm));
  assert.equal(lastResult(llm).ok, true);
  await clients().doc('c1').update({ agentMaxCallsPerDay: 0 });
  llm = open();
  await processInboundDoc(inbound(KNOWN, 'קריאה 4'), deps(llm));
  assert.equal(lastResult(llm).error, 'not_allowed');
  assert.equal((await clients().doc('c1').collection('calls').get()).size, 2);
});
