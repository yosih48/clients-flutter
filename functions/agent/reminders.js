'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getFirestore } = require('firebase-admin/firestore');
const logger = require('firebase-functions/logger');
const repo = require('./repo');
const { listConfigs, agentActive } = require('./config');
const { getSender, WAHA_API_KEY } = require('./channels');
const { notifyOwner } = require('./notify');
const { israelParts } = require('./hours');
const { DEFAULTS } = require('./constants');
const { summaryText, stuckText, DAY_MS } = require('./format');

/**
 * Hourly job for one owner:
 * - morning summary of not-done calls at summaryHour on summaryDays (once a day);
 * - alert, once per call, for calls open longer than stuckDays (daytime only, not Saturday).
 * deps = {now, sender}. Returns {summary, stuck}.
 */
async function runRemindersFor(db, config, deps) {
  const result = { summary: false, stuck: 0 };
  if (!agentActive(config) || config.ownerPhones.length === 0) return result;
  const now = deps.now();
  const { dayKey, weekday, hour } = israelParts(now);
  let calls = null;
  const openCalls = async () => (calls ??= await repo.listOwnerOpenCalls(db, config.uid));

  if (hour === config.summaryHour && config.summaryDays.includes(weekday) && config.lastSummaryDay !== dayKey) {
    // Mark first: a retried run never sends the summary twice.
    const ref = db.collection('wahaSessions').doc(config.session);
    const claimed = await db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.lastSummaryDay === dayKey) return false;
      tx.update(ref, { lastSummaryDay: dayKey });
      return true;
    });
    if (claimed) {
      await notifyOwner(config, deps.sender, summaryText(await openCalls(), now));
      result.summary = true;
    }
  }

  if (weekday !== 6 && hour >= DEFAULTS.ALERT_FROM_HOUR && hour < DEFAULTS.ALERT_TO_HOUR) {
    const cutoff = now.getTime() - config.stuckDays * DAY_MS;
    const candidates = (await openCalls()).filter((c) => Number(c.timestamp) > 0 && Number(c.timestamp) <= cutoff);
    const fresh = [];
    for (const c of candidates) {
      if (await repo.claimOnce(db, `${config.uid}_${c.id}_stuck`, now)) fresh.push(c);
    }
    if (fresh.length > 0) {
      await notifyOwner(config, deps.sender, stuckText(fresh, now, config.stuckDays));
      result.stuck = fresh.length;
    }
  }
  return result;
}

const agentReminders = onSchedule(
  {
    schedule: '0 * * * *',
    timeZone: 'Asia/Jerusalem',
    region: 'us-central1',
    secrets: [WAHA_API_KEY],
    retryCount: 0,
  },
  async () => {
    const db = getFirestore();
    for (const config of await listConfigs(db)) {
      try {
        const r = await runRemindersFor(db, config, {
          now: () => new Date(),
          sender: getSender('waha', { session: config.session }),
        });
        if (r.summary || r.stuck) logger.info('reminders sent', { session: config.session, ...r });
      } catch (e) {
        logger.error('reminders failed', { session: config.session, code: e && e.code ? e.code : 'error' });
      }
    }
  },
);

module.exports = { runRemindersFor, agentReminders };
