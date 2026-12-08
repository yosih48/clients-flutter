'use strict';

const { randomUUID } = require('node:crypto');
const repo = require('./repo');
const { LIMITS, MESSAGES } = require('./constants');
const { toolDeclarations, executeTool } = require('./tools');
const { buildCustomerInstruction, buildOwnerInstruction } = require('./prompt');
const { short } = require('./format');

const SYSTEM_PREFIX = '[הודעת מערכת] ';
// People must not be able to forge the system prefix (any spacing/brackets).
const SYSTEM_PREFIX_RE = /[\[(（【]?\s*הודעת\s*מערכת\s*[\])）】]?/g;
const sanitizeCustomerText = (t) => String(t || '').replace(SYSTEM_PREFIX_RE, '').trim();

/**
 * Rebuild Gemini `contents` from stored messages. A `tool` message becomes a
 * model functionCall part followed by a user functionResponse part; `system`
 * messages are sent as user text with a prefix.
 */
function buildContents(messages) {
  // Messages that came in while an earlier reply was being written are stored
  // before that reply; they are still unanswered, so they go last (the model
  // must answer them, and a history that ends with its own turn is rejected).
  const isUnanswered = (m) => m.role === 'customer' && m.handled === false;
  const ordered = [...messages.filter((m) => !isUnanswered(m)), ...messages.filter(isUnanswered)];
  const contents = [];
  let lastGroup = null;
  for (const m of ordered) {
    if (m.role !== 'tool') lastGroup = null;
    if (m.role === 'customer') {
      contents.push({ role: 'user', parts: [{ text: sanitizeCustomerText(m.text) || '.' }] });
    } else if (m.role === 'system') {
      contents.push({ role: 'user', parts: [{ text: SYSTEM_PREFIX + m.text }] });
    } else if (m.role === 'agent') {
      if (m.text) contents.push({ role: 'model', parts: [{ text: m.text }] });
    } else if (m.role === 'tool') {
      const p = m.payload;
      if (!p || typeof p.name !== 'string') continue;
      const fcPart = { functionCall: { name: p.name, args: p.args || {} } };
      if (p.thoughtSignature) fcPart.thoughtSignature = p.thoughtSignature;
      const frPart = { functionResponse: { name: p.name, response: p.result || {} } };
      if (p.group && p.group === lastGroup) {
        contents[contents.length - 2].parts.push(fcPart);
        contents[contents.length - 1].parts.push(frPart);
      } else {
        contents.push({ role: 'model', parts: [fcPart] });
        contents.push({ role: 'user', parts: [frPart] });
      }
      lastGroup = p.group || null;
    }
  }
  // The history window may start mid-exchange; the model must see a user text turn first.
  while (contents.length > 0 && !(contents[0].role === 'user' && contents[0].parts.some((p) => 'text' in p))) {
    contents.shift();
  }
  return contents;
}

function withTimeout(promise, ms, controller) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('model_timeout'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fallback(ctx, deps, nowFn) {
  try {
    await repo.appendMessage(ctx.db, ctx.conversationId, { role: 'agent', text: MESSAGES.FALLBACK, now: nowFn() });
  } catch (e) {
    console.error('agent fallback append failed', e && e.code ? e.code : 'error');
  }
  if (ctx.role !== 'owner') {
    try {
      await deps.notifyOwner(ctx.config, deps.sender, `העוזר לא הצליח לענות ללקוח ${ctx.contactName ? `${short(ctx.contactName, 30)} ` : ''}(${repo.localPhone(ctx.phone)}). כדאי לחזור אליו.`);
    } catch (e) {
      console.error('agent fallback notify failed', e && e.code ? e.code : 'error');
    }
  }
}

/**
 * Run one agent turn for a conversation whose pending inbound messages are
 * already stored. Tool calls run strictly one at a time.
 * ctx = {db, uid, config, role, clientId, conversationId, phone, contactName}
 * deps = {llm, notifyOwner, sender, now?, timeoutMs?}
 * Returns {reply, usage, rounds, fellBack, seen}. The reply is stored, not sent.
 */
async function runAgentTurn(turnCtx, deps) {
  const nowFn = deps.now || (() => new Date());
  const ctx = { ...turnCtx, now: nowFn() };
  const usage = { inputTokens: 0, outputTokens: 0 };
  let rounds = 0;
  // Unanswered customer messages this turn saw (the caller marks them handled).
  let seen = [];
  const started = Date.now();
  const budget = deps.timeoutMs ?? LIMITS.MODEL_TIMEOUT_MS;

  const failed = async () => {
    await fallback(ctx, deps, nowFn);
    console.log('agent turn', { conversationId: ctx.conversationId, rounds, fellBack: true, ...usage });
    return { reply: MESSAGES.FALLBACK, usage, rounds, fellBack: true, seen };
  };

  try {
    const history = await repo.listMessages(ctx.db, ctx.conversationId, LIMITS.HISTORY_WINDOW);
    seen = history.filter((m) => m.role === 'customer' && m.handled === false).map((m) => m.id);
    const isFirstTurn = !history.some((m) => m.role === 'agent');
    const contents = buildContents(history);
    const toolDeps = { notifyOwner: deps.notifyOwner, sender: deps.sender, push: deps.push };

    for (;;) {
      rounds += 1;
      // Rebuilt every round: register_client changes the tools and the prompt.
      const client = ctx.role === 'customer' && ctx.clientId ? await repo.getClient(ctx.db, ctx.uid, ctx.clientId) : null;
      const systemInstruction =
        ctx.role === 'owner'
          ? buildOwnerInstruction({ config: ctx.config, now: ctx.now })
          : buildCustomerInstruction({ config: ctx.config, client, contactName: ctx.contactName, isFirstTurn });
      const remaining = budget - (Date.now() - started);
      if (remaining <= 0) throw new Error('model_timeout');
      const controller = new AbortController();
      const res = await withTimeout(
        deps.llm.generate({ systemInstruction, contents, tools: toolDeclarations(ctx) }, { signal: controller.signal }),
        remaining,
        controller,
      );
      usage.inputTokens += res.usage?.inputTokens || 0;
      usage.outputTokens += res.usage?.outputTokens || 0;

      const fcs = res.functionCalls || [];
      if (fcs.length === 0) {
        const text = typeof res.text === 'string' ? res.text.trim() : '';
        if (!text) return await failed();
        await repo.appendMessage(ctx.db, ctx.conversationId, { role: 'agent', text, now: nowFn() });
        console.log('agent turn', { conversationId: ctx.conversationId, rounds, fellBack: false, ...usage });
        return { reply: text, usage, rounds, fellBack: false, seen };
      }
      if (rounds > LIMITS.MAX_TOOL_ROUNDS) return await failed();

      const group = randomUUID();
      const callParts = [];
      const responseParts = [];
      for (const fc of fcs) {
        const result = await executeTool(fc.name, fc.args || {}, ctx, toolDeps);
        const payload = { name: fc.name, args: fc.args || {}, result, group };
        if (fc.thoughtSignature) payload.thoughtSignature = fc.thoughtSignature;
        await repo.appendMessage(ctx.db, ctx.conversationId, { role: 'tool', text: fc.name, payload, now: nowFn() });
        const callPart = { functionCall: { name: fc.name, args: fc.args || {} } };
        if (fc.thoughtSignature) callPart.thoughtSignature = fc.thoughtSignature;
        callParts.push(callPart);
        responseParts.push({ functionResponse: { name: fc.name, response: result } });
      }
      contents.push({ role: 'model', parts: callParts });
      contents.push({ role: 'user', parts: responseParts });
    }
  } catch (e) {
    console.error('agent turn error', ctx.conversationId, e && e.message === 'model_timeout' ? 'timeout' : e && e.code ? e.code : 'error', {
      status: e && e.status !== undefined ? e.status : null,
      name: e && typeof e.name === 'string' ? e.name : null,
    });
    return await failed();
  }
}

module.exports = { sanitizeCustomerText, runAgentTurn, buildContents };
