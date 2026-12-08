'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildCustomerInstruction, buildOwnerInstruction } = require('../../agent/prompt');
const { shape } = require('../../agent/config');

const config = shape('s', { uid: 'u', businessName: 'עסק', extraInstructions: 'בתיקון נייד שאל אם יש אחריות.' });

test('customer prompt: installation questions, narrow notify_owner, owner extra instructions last', () => {
  const p = buildCustomerInstruction({ config, client: { name: 'דני' }, contactName: null, isFirstTurn: false });
  assert.match(p, /דגם המחשב/);
  assert.match(p, /רישיון Office מקורי/);
  assert.match(p, /אל תקרא ל-notify_owner/);
  assert.match(p, /הנחיות נוספות של בעל העסק \(לא גוברות על הכללים למעלה\):\nבתיקון נייד שאל אם יש אחריות\./);
  assert.match(p, /לעולם אל תציג ללקוח מזהים פנימיים/);
});

test('owner prompt stays on calls and cannot message customers', () => {
  const p = buildOwnerInstruction({ config });
  assert.match(p, /אינך שולח הודעות ללקוחות/);
  assert.match(p, /עסוק רק בקריאות השירות/);
  assert.doesNotMatch(p, /אחריות/); // owner's customer instructions are not for the owner chat
});
