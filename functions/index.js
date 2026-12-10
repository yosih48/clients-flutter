'use strict';

/**
 * Cloud Functions: WhatsApp service-call agent over WAHA.
 *
 * wahaWebhook                    HTTPS endpoint for WAHA webhooks (HMAC-signed)
 * processInbound                 runs the agent for each stored inbound message
 * onCallCreatedAssignNumber      sequential call numbers from 101 (all calls)
 * onCallUpdatedNotifyClient      "בעבודה" / "בוצע" (+ payment link) / payment received, to the client
 * onClientWrittenNormalizePhone  keeps phoneNormalized for lookup by phone
 * agentReminders                 hourly: morning summary + stuck-call alerts to the owner
 * getAgentSettings / updateAgentSettings  the app's agent-settings screen (owner only)
 *
 * Configuration: Firestore doc wahaSessions/{session} (see agent/config.js).
 * Secrets: WAHA_API_KEY, WAHA_WEBHOOK_HMAC_KEY, GEMINI_API_KEY.
 * Param: WAHA_BASE_URL (default https://waha.yossih.dev).
 */

const { initializeApp, getApps } = require('firebase-admin/app');

if (getApps().length === 0) initializeApp();

const { wahaWebhook } = require('./agent/webhook');
const { processInbound } = require('./agent/inbound');
const { onCallCreatedAssignNumber, onCallUpdatedNotifyClient, onClientWrittenNormalizePhone } = require('./agent/triggers');
const { agentReminders } = require('./agent/reminders');
const { getAgentSettings, updateAgentSettings } = require('./agent/callables');
const { registerPushToken, unregisterPushToken } = require('./agent/push');

exports.wahaWebhook = wahaWebhook;
exports.processInbound = processInbound;
exports.onCallCreatedAssignNumber = onCallCreatedAssignNumber;
exports.onCallUpdatedNotifyClient = onCallUpdatedNotifyClient;
exports.onClientWrittenNormalizePhone = onClientWrittenNormalizePhone;
exports.agentReminders = agentReminders;
exports.getAgentSettings = getAgentSettings;
exports.updateAgentSettings = updateAgentSettings;
exports.registerPushToken = registerPushToken;
exports.unregisterPushToken = unregisterPushToken;
