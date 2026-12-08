'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildContents } = require('../../agent/core');

test('unanswered customer messages go last, after the reply written meanwhile', () => {
  const c = buildContents([
    { role: 'system', text: 'נשלח ללקוח עדכון' },
    { role: 'customer', text: 'אתה יכול ?', handled: true },
    { role: 'customer', text: 'החלפת מסך', handled: false },
    { role: 'agent', text: 'מה צריך?' },
  ]);
  assert.deepEqual(c.map((x) => [x.role, x.parts[0].text]), [
    ['user', '[הודעת מערכת] נשלח ללקוח עדכון'],
    ['user', 'אתה יכול ?'],
    ['model', 'מה צריך?'],
    ['user', 'החלפת מסך'],
  ]);
});
