'use strict';

/**
 * Message the business owner on WhatsApp (their personal number, from the
 * business number). Never throws: a failed notification must not undo or
 * hide the action that triggered it. Returns the number of messages sent.
 */
async function notifyOwner(config, sender, text) {
  let sent = 0;
  for (const phone of (config && config.ownerPhones) || []) {
    try {
      await sender.sendText(phone, text);
      sent += 1;
    } catch (e) {
      console.error('notifyOwner failed', e && e.code ? e.code : 'error');
    }
  }
  return sent;
}

module.exports = { notifyOwner };
