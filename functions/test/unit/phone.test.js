const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone, phonesForCustomer } = require('../../agent/phone');

describe('normalizePhone', () => {
  const cases = [
    ['050-1234567', '972501234567'],
    ['0501234567', '972501234567'],
    ['+972 50 123 4567', '972501234567'],
    ['972501234567', '972501234567'],
    ['00972501234567', '972501234567'],
    ['(050) 123-4567', '972501234567'],
    ['\u200f050-1234567\u202a', '972501234567'],
    ['050\u00a01234567', '972501234567'],
    ['050 1234567', '972501234567'],
    ['501234567', '972501234567'],
    ['03-1234567', '97231234567'],
    ['+972 (0)50-123-4567', '972501234567'],
    ['9720501234567', '972501234567'],
    ['+1 (415) 555-0100', '14155550100'],
  ];

  for (const [raw, expected] of cases) {
    test(`normalizes ${JSON.stringify(raw)} to ${expected}`, () => {
      assert.equal(normalizePhone(raw), expected);
    });
  }

  for (const raw of ['', null, undefined, 'abc', '12']) {
    test(`returns null for ${JSON.stringify(raw)}`, () => {
      assert.equal(normalizePhone(raw), null);
    });
  }
});

describe('phonesForCustomer', () => {
  test('reads phone and additionalPhones as list of maps', () => {
    const result = phonesForCustomer({
      phone: '050-1234567',
      additionalPhones: [{ phone: '03-1234567', contactName: 'Office' }],
    });
    assert.deepEqual(result, ['972501234567', '97231234567']);
  });

  test('reads legacy list of strings', () => {
    const result = phonesForCustomer({
      phone: '0501234567',
      additionalPhones: ['03-1234567'],
    });
    assert.deepEqual(result, ['972501234567', '97231234567']);
  });

  test('handles missing fields', () => {
    assert.deepEqual(phonesForCustomer({}), []);
    assert.deepEqual(phonesForCustomer({ phone: '0501234567' }), ['972501234567']);
    assert.deepEqual(phonesForCustomer({ additionalPhones: ['0501234567'] }), ['972501234567']);
  });

  test('collapses duplicates after normalization', () => {
    const result = phonesForCustomer({
      phone: '050-123-4567',
      additionalPhones: [{ phone: '+972501234567' }, '0501234567'],
    });
    assert.deepEqual(result, ['972501234567']);
  });

  test('ignores empty and invalid phones', () => {
    const result = phonesForCustomer({
      phone: '',
      additionalPhones: [{ phone: '' }, 'abc', { contactName: 'no phone' }, '0501234567'],
    });
    assert.deepEqual(result, ['972501234567']);
  });
});

describe('normalizePhone digit-start rules', () => {
  test('does not add 972 to 8-9 digit numbers starting with 6 or 7', () => {
    assert.equal(normalizePhone('61234567'), '61234567');
    assert.equal(normalizePhone('712345678'), '712345678');
  });
});
