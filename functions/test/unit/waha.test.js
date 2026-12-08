'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifySignature, normalizeMessageEvent, toChatId, phoneFromChatId, createWahaClient } = require('../../agent/waha');

const KEY = 'test-hmac-key';
const sign = (raw) => crypto.createHmac('sha512', KEY).update(raw).digest('hex');

test('verifySignature accepts the right HMAC and rejects others', () => {
  const raw = Buffer.from('{"event":"message"}');
  assert.equal(verifySignature(raw, sign(raw), KEY, 'sha512'), true);
  assert.equal(verifySignature(raw, sign(raw).toUpperCase(), KEY), true);
  assert.equal(verifySignature(raw, sign(Buffer.from('other')), KEY), false);
  assert.equal(verifySignature(raw, sign(raw), 'wrong-key'), false);
  assert.equal(verifySignature(raw, '', KEY), false);
  assert.equal(verifySignature(raw, undefined, KEY), false);
  assert.equal(verifySignature(raw, sign(raw), ''), false);
  assert.equal(verifySignature(raw, sign(raw), KEY, 'sha256'), false);
});

const msg = (payload, extra = {}) => ({
  event: 'message',
  session: 'default',
  payload: { id: 'false_972501234567@c.us_AAA', from: '972501234567@c.us', fromMe: false, body: 'שלום', hasMedia: false, _data: { notifyName: 'דני' }, ...payload },
  ...extra,
});

test('normalizeMessageEvent: direct text from a phone chat', () => {
  assert.deepEqual(normalizeMessageEvent(msg({})), {
    session: 'default',
    chatId: '972501234567@c.us',
    waMessageId: 'false_972501234567@c.us_AAA',
    fromPhone: '972501234567',
    lid: null,
    type: 'text',
    text: 'שלום',
    contactName: 'דני',
  });
});

test('normalizeMessageEvent: @lid chat has no phone yet', () => {
  const r = normalizeMessageEvent(msg({ from: '123456789012345@lid' }));
  assert.equal(r.fromPhone, null);
  assert.equal(r.lid, '123456789012345@lid');
});

test('normalizeMessageEvent skips own, group, status, channel and other events', () => {
  assert.equal(normalizeMessageEvent(msg({ fromMe: true })).skip, 'from_me');
  assert.equal(normalizeMessageEvent(msg({ from: '1203630@g.us' })).skip, 'not_direct');
  assert.equal(normalizeMessageEvent(msg({ from: 'status@broadcast' })).skip, 'not_direct');
  assert.equal(normalizeMessageEvent(msg({ from: '1203@newsletter' })).skip, 'not_direct');
  assert.equal(normalizeMessageEvent({ ...msg({}), event: 'message.any' }).skip, 'event');
  assert.equal(normalizeMessageEvent(null).skip, 'bad_body');
});

test('normalizeMessageEvent: media and empty messages', () => {
  assert.equal(normalizeMessageEvent(msg({ hasMedia: true, body: '' })).type, 'media');
  assert.equal(normalizeMessageEvent(msg({ body: '   ' })).type, 'other');
});

test('chat id helpers', () => {
  assert.equal(toChatId('972501234567'), '972501234567@c.us');
  assert.equal(toChatId('123@lid'), '123@lid');
  assert.equal(phoneFromChatId('972501234567@s.whatsapp.net'), '972501234567');
  assert.equal(phoneFromChatId('123@lid'), null);
});

function fakeFetch(responses = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses[url] || { ok: true, status: 200, json: { ok: true } };
    return { ok: r.ok, status: r.status, headers: { get: () => 'application/json' }, json: async () => r.json };
  };
  return { calls, impl };
}

test('client sendText posts to /api/sendText with the API key; humanize types first', async () => {
  const f = fakeFetch();
  const c = createWahaClient({ baseUrl: 'https://waha.example/', apiKey: 'k', session: 's1', fetchImpl: f.impl, sleep: async () => {} });
  await c.sendText('972501234567', 'היי', { humanize: true });
  assert.deepEqual(f.calls.map((x) => x.url), [
    'https://waha.example/api/startTyping',
    'https://waha.example/api/stopTyping',
    'https://waha.example/api/sendText',
  ]);
  assert.deepEqual(f.calls[2].body, { session: 's1', chatId: '972501234567@c.us', text: 'היי' });
  assert.equal(f.calls[2].headers['X-Api-Key'], 'k');
});

test('client throws on HTTP errors and resolves lids', async () => {
  const f = fakeFetch({
    'https://w/api/sendText': { ok: false, status: 500 },
    'https://w/api/s1/lids/123%40lid': { ok: true, status: 200, json: { lid: '123@lid', pn: '972501234567@c.us' } },
  });
  const c = createWahaClient({ baseUrl: 'https://w', apiKey: 'k', session: 's1', fetchImpl: f.impl });
  await assert.rejects(c.sendText('972501234567', 'x'), /waha_http_500/);
  assert.equal(await c.phoneForLid('123@lid'), '972501234567');
});
