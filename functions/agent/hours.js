'use strict';

const { TIMEZONE } = require('./constants');

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIMEZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
});

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of `date` in Israel time. */
function israelParts(date) {
  const p = {};
  for (const { type, value } of partsFormatter.formatToParts(date)) p[type] = value;
  return {
    dayKey: `${p.year}-${p.month}-${p.day}`,
    weekday: WEEKDAYS[p.weekday],
    hour: Number(p.hour),
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

/** 'YYYY-MM-DD' of the Asia/Jerusalem calendar day containing `date`. */
function israelDayKey(date) {
  return israelParts(date).dayKey;
}

/** Epoch ms of the most recent Israel midnight at or before `date`. */
function israelDayStartMs(date) {
  const { minutes } = israelParts(date);
  const approx = date.getTime() - minutes * 60000 - date.getUTCSeconds() * 1000 - date.getUTCMilliseconds();
  return approx;
}

module.exports = { israelParts, israelDayKey, israelDayStartMs };
