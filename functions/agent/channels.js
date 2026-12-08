'use strict';

const { defineSecret, defineString } = require('firebase-functions/params');

const WAHA_API_KEY = defineSecret('WAHA_API_KEY');
const WAHA_BASE_URL = defineString('WAHA_BASE_URL', { default: 'https://waha.yossih.dev' });

/**
 * Outgoing channel adapters. A sender is
 * {sendText(to, text, {humanize}), markSeen(chatId, messageId), phoneForLid(lid)}.
 * It only transmits; persisting the message is the caller's job. The 'test'
 * channel is a no-op sender (the conversation doc is the transcript).
 * Functions that send must list WAHA_API_KEY in their `secrets`.
 */
function getSender(channel, { session } = {}) {
  if (channel === 'test') {
    return {
      sendText: async () => {},
      markSeen: async () => {},
      phoneForLid: async () => null,
    };
  }
  const { createWahaClient } = require('./waha');
  return createWahaClient({ baseUrl: WAHA_BASE_URL.value(), apiKey: WAHA_API_KEY.value(), session });
}

module.exports = { getSender, WAHA_API_KEY, WAHA_BASE_URL };
