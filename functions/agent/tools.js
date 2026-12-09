'use strict';

const { Timestamp } = require('firebase-admin/firestore');
const repo = require('./repo');
const push = require('./push');
const analytics = require('./analytics');
const { LIMITS, SERVICE_TYPES, DEFAULT_SERVICE_TYPE } = require('./constants');
const { callLimitFor } = require('./config');
const { israelDayStartMs } = require('./hours');
const { short, daysOpen, ageLabel, statusLabel, callNumberOf } = require('./format');

// ---------- declarations ----------

const REGISTER_CLIENT = {
  name: 'register_client',
  description: 'Register the person writing as a new client, after they told you their full name. Only for unregistered numbers.',
  parameters: {
    type: 'OBJECT',
    properties: { name: { type: 'STRING', description: 'The full name the person gave.' } },
    required: ['name'],
  },
};

const CREATE_SERVICE_CALL = {
  name: 'create_service_call',
  description: 'Open a new service call for this client. Use once the problem is clear.',
  parameters: {
    type: 'OBJECT',
    properties: {
      details: { type: 'STRING', description: 'Short factual description of the problem, in Hebrew.' },
      serviceType: { type: 'STRING', enum: [...SERVICE_TYPES], description: 'Service type; default "טיפול מרחוק".' },
      deviceModel: { type: 'STRING', description: 'Computer make/model as the client said it, if asked (e.g. for an OS installation).' },
      windowsLicense: { type: 'BOOLEAN', description: 'Client wants an original Windows license. Only if they answered.' },
      officeLicense: { type: 'BOOLEAN', description: 'Client wants an original Office license. Only if they answered.' },
    },
    required: ['details'],
  },
};

const GET_MY_OPEN_CALLS = {
  name: 'get_my_open_calls',
  description: "List this client's calls that are not done yet, with their status.",
  parameters: { type: 'OBJECT', properties: {} },
};

const ADD_CALL_DETAILS = {
  name: 'add_call_details',
  description: 'Add information the client gave to one of their open calls.',
  parameters: {
    type: 'OBJECT',
    properties: {
      callNumber: { type: 'INTEGER', description: 'The call number, as returned by get_my_open_calls.' },
      text: { type: 'STRING', description: 'The added information, in Hebrew, short and factual.' },
    },
    required: ['callNumber', 'text'],
  },
};

const NOTIFY_OWNER = {
  name: 'notify_owner',
  description: 'Ask the business owner to get back to this client (client asked for a human, or you cannot help).',
  parameters: {
    type: 'OBJECT',
    properties: { reason: { type: 'STRING', description: 'Short reason, in Hebrew.' } },
  },
};

const LIST_OPEN_CALLS = {
  name: 'list_open_calls',
  description: "List all of the business's calls that are not done yet (open and in progress), oldest first.",
  parameters: { type: 'OBJECT', properties: {} },
};

const CALLS_REPORT = {
  name: 'calls_report',
  description:
    'Numbers about the business from ALL calls (any status, any date): counts, amounts (as on the income screen), paid/unpaid, profit, averages, optionally grouped and with a short list of matching calls. Use it for every question with numbers.',
  parameters: {
    type: 'OBJECT',
    properties: {
      status: { type: 'STRING', enum: ['all', 'open', 'in_progress', 'done', 'not_done'], description: 'Call status filter. Default all.' },
      paid: { type: 'BOOLEAN', description: 'true = only paid calls, false = only unpaid. Omit for both.' },
      client: { type: 'STRING', description: 'Part of a client name to filter by.' },
      serviceType: { type: 'STRING', enum: [...SERVICE_TYPES], description: 'Service type filter.' },
      source: { type: 'STRING', enum: ['any', 'whatsapp'], description: 'whatsapp = only calls opened through WhatsApp.' },
      fromDate: { type: 'STRING', description: 'First day, YYYY-MM-DD (call opening date, Israel time).' },
      toDate: { type: 'STRING', description: 'Last day, YYYY-MM-DD, inclusive.' },
      groupBy: { type: 'STRING', enum: ['none', 'month', 'client', 'serviceType', 'status'], description: 'Break the totals down.' },
      includeCalls: { type: 'BOOLEAN', description: 'Also return up to 30 matching calls, newest first.' },
    },
  },
};

const FIND_CLIENTS = {
  name: 'find_clients',
  description: 'Find clients by part of the name or phone, with contact details and their call stats (calls, open, unpaid). Empty query lists clients.',
  parameters: {
    type: 'OBJECT',
    properties: { query: { type: 'STRING', description: 'Part of the name, or at least 4 digits of the phone.' } },
  },
};

/** Tools offered for this turn: by role, and for customers by registration state. */
function toolDeclarations(ctx) {
  if (ctx.role === 'owner') return [LIST_OPEN_CALLS, CALLS_REPORT, FIND_CLIENTS];
  if (!ctx.clientId) return [REGISTER_CLIENT, NOTIFY_OWNER];
  return [CREATE_SERVICE_CALL, GET_MY_OPEN_CALLS, ADD_CALL_DETAILS, NOTIFY_OWNER];
}

// ---------- helpers ----------

const invalid = (message) => ({ error: 'invalid_args', message });
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cleanText = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const who = (ctx, client) => `${client && client.name ? client.name : ctx.contactName || 'לקוח'} (${repo.localPhone(ctx.phone)})`;
const convRef = (ctx) => ctx.db.collection(repo.CONVERSATIONS).doc(ctx.conversationId);

async function ownerNotify(ctx, deps, text) {
  try {
    await deps.notifyOwner(ctx.config, deps.sender, text);
  } catch (e) {
    console.error('owner notify failed', e && e.code ? e.code : 'error');
  }
}

// ---------- customer tools ----------

async function registerClient(args, ctx, deps) {
  if (ctx.clientId) return { error: 'already_registered', message: 'הלקוח כבר רשום.' };
  const name = cleanText(isPlainObject(args) ? args.name : '', 60);
  if (name.length < 2) return invalid('חסר שם.');
  // Re-check: the phone may have been added in the app meanwhile.
  const existing = await repo.findClientsByPhone(ctx.db, ctx.uid, ctx.phone);
  const clientId = existing.length > 0 ? existing[0].id : await repo.createClient(ctx.db, ctx.uid, { name, phone: ctx.phone });
  await convRef(ctx).update({ clientId });
  ctx.clientId = clientId;
  if (existing.length === 0) {
    // A new client from WhatsApp: tell the owner (WhatsApp message + app push).
    const phone = repo.localPhone(ctx.phone);
    await ownerNotify(ctx, deps, `לקוח חדש נרשם בוואטסאפ: ${name} (${phone})`);
    await (deps.push || push.sendPush)(ctx.db, ctx.uid, {
      title: 'לקוח חדש מוואטסאפ',
      body: `${name} · ${phone}`,
      data: { type: 'new_client', clientId },
    });
  }
  return { ok: true, registered: existing.length === 0 };
}

const oneLineName = (client) => String((client && client.name) || 'לקוח').replace(/\s+/g, ' ').trim().slice(0, 40);

async function createServiceCall(args, ctx, deps) {
  if (!isPlainObject(args)) return invalid('הפרטים חסרים.');
  const details = cleanText(args.details, 500);
  if (!details) return invalid('חסר תיאור התקלה.');
  const serviceType = SERVICE_TYPES.includes(args.serviceType) ? args.serviceType : DEFAULT_SERVICE_TYPE;
  const client = await repo.getClient(ctx.db, ctx.uid, ctx.clientId);
  if (!client) return { error: 'client_not_found' };

  // Limit enforced here, not by the prompt (tool calls run one at a time).
  // The limit can be per client (set in the app); 0 = no calls via WhatsApp.
  const limit = callLimitFor(ctx.config, client);
  if (limit === 0) {
    return { error: 'not_allowed', message: 'אי אפשר לפתוח כאן קריאה. בעל העסק יחזור אליך.' };
  }
  const today = await repo.countClientCallsSince(ctx.db, ctx.uid, ctx.clientId, israelDayStartMs(ctx.now));
  if (today >= limit) {
    return { error: 'limit_daily', message: 'הגעת למספר הקריאות המקסימלי להיום.' };
  }

  const deviceModel = cleanText(args.deviceModel, 80);
  const fullDetails = deviceModel ? `${details}\nדגם: ${deviceModel}` : details;
  const flag = (v) => (typeof v === 'boolean' ? v : null);
  const { id, callNumber } = await repo.createCall(ctx.db, ctx.uid, client, {
    details: fullDetails,
    serviceType,
    windowsLicense: flag(args.windowsLicense),
    officeLicense: flag(args.officeLicense),
    conversationId: ctx.conversationId,
    now: ctx.now,
  });
  await convRef(ctx).update({ createdCallIds: repo.FieldValue.arrayUnion(id) });
  if (ctx.config.notifyNewCalls !== false) {
    await ownerNotify(ctx, deps, `קריאה חדשה מוואטסאפ #${callNumber}\n${who(ctx, client)}\n${short(fullDetails, 200)}`);
  }
  // Push to the owner's app: only calls opened from WhatsApp come through here.
  await (deps.push || push.sendPush)(ctx.db, ctx.uid, {
    title: `קריאה חדשה מוואטסאפ #${callNumber}`,
    body: `${oneLineName(client)}: ${short(details, 120)}`,
    data: { type: 'new_call', clientId: ctx.clientId, callId: id },
  });
  return { ok: true, callNumber };
}

async function getMyOpenCalls(ctx) {
  const calls = await repo.listClientOpenCalls(ctx.db, ctx.uid, ctx.clientId);
  // Older calls may have no number yet: give them one so the customer can refer to it.
  for (const c of calls) {
    if (!callNumberOf(c)) c.callNumber = await repo.ensureCallNumber(ctx.db, ctx.uid, repo.callsCol(ctx.db, ctx.uid, ctx.clientId).doc(c.id));
  }
  return {
    calls: calls.map((c) => ({
      callNumber: c.callNumber,
      details: short(c.call, 120),
      status: statusLabel(c),
      openFor: ageLabel(daysOpen(c, ctx.now)),
    })),
  };
}

async function addCallDetails(args, ctx) {
  if (!isPlainObject(args)) return invalid('הפרטים חסרים.');
  const { callNumber } = args;
  const text = cleanText(args.text, 300);
  if (!Number.isInteger(callNumber) || callNumber < 1) return invalid('מספר הקריאה אינו תקין.');
  if (!text) return invalid('חסר טקסט.');
  // Looked up inside this client's own calls only.
  const found = await repo.callsCol(ctx.db, ctx.uid, ctx.clientId).where('callNumber', '==', callNumber).limit(1).get();
  if (found.empty) return { error: 'call_not_found', message: 'הקריאה לא נמצאה.' };
  const ref = found.docs[0].ref;
  const result = await ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { error: 'call_not_found', message: 'הקריאה לא נמצאה.' };
    if (snap.data().done === true) return { error: 'call_closed', message: 'הקריאה כבר נסגרה.' };
    const current = typeof snap.data().call === 'string' ? snap.data().call : '';
    tx.update(ref, { call: `${current}\nעדכון מהלקוח: ${text}`.slice(0, 3000) });
    return { ok: true };
  });
  // No owner message here: the detail is on the call in the app.
  return result;
}

async function notifyOwnerTool(args, ctx, deps) {
  const reason = cleanText(isPlainObject(args) ? args.reason : '', 200);
  // At most one owner ping per conversation per gap (abuse / loops).
  const conv = (await convRef(ctx).get()).data() || {};
  const last = conv.lastOwnerNotifyAt ? conv.lastOwnerNotifyAt.toMillis() : 0;
  if (last && ctx.now.getTime() - last < LIMITS.OWNER_NOTIFY_MIN_GAP_MS) return { ok: true, alreadyNotified: true };
  await convRef(ctx).update({ lastOwnerNotifyAt: Timestamp.fromDate(ctx.now) });
  const client = ctx.clientId ? await repo.getClient(ctx.db, ctx.uid, ctx.clientId) : null;
  await ownerNotify(ctx, deps, `לקוח מבקש שתחזור אליו\n${who(ctx, client)}${reason ? `\n${reason}` : ''}`);
  return { ok: true };
}

// ---------- owner tools ----------

async function listOpenCalls(ctx) {
  const calls = await repo.listOwnerOpenCalls(ctx.db, ctx.uid);
  const listed = calls.slice(0, LIMITS.MAX_LISTED_CALLS);
  return {
    total: calls.length,
    calls: listed.map((c) => ({
      callNumber: callNumberOf(c),
      client: short(c.clientName, 40),
      details: short(c.call, 100),
      status: statusLabel(c),
      serviceType: typeof c.type === 'string' ? c.type : '',
      openFor: ageLabel(daysOpen(c, ctx.now)),
    })),
    truncated: calls.length > listed.length,
  };
}

// ---------- dispatch ----------

async function executeTool(name, args, ctx, deps) {
  const allowed = toolDeclarations(ctx).some((d) => d.name === name);
  if (!allowed) return { error: 'tool_not_available' };
  switch (name) {
    case 'register_client':
      return registerClient(args, ctx, deps);
    case 'create_service_call':
      return createServiceCall(args, ctx, deps);
    case 'get_my_open_calls':
      return getMyOpenCalls(ctx);
    case 'add_call_details':
      return addCallDetails(args, ctx);
    case 'notify_owner':
      return notifyOwnerTool(args, ctx, deps);
    case 'list_open_calls':
      return listOpenCalls(ctx);
    case 'calls_report': {
      // All calls are read once per turn, however many reports the model asks for.
      ctx.allCalls ??= await analytics.loadAllCalls(ctx.db, ctx.uid);
      return analytics.buildReport(ctx.allCalls, isPlainObject(args) ? args : {});
    }
    case 'find_clients':
      return analytics.findClients(ctx.db, ctx.uid, isPlainObject(args) ? args.query : '');
    default:
      return { error: 'unknown_tool' };
  }
}

module.exports = { toolDeclarations, executeTool };
