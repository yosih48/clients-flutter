'use strict';

/**
 * Normalize a phone number to canonical form: digits only, Israeli numbers
 * as 972XXXXXXXXX (no '+'). Invisible characters (RTL/LTR marks, NBSP, spaces,
 * dashes, parentheses) are dropped because only digits survive.
 *
 * @param {string|null|undefined} raw
 * @returns {string|null} canonical digits, or null if not a usable number
 */
function normalizePhone(raw) {
  if (typeof raw !== 'string') return null;

  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Trunk zero after the country code, e.g. +972 (0)50-123-4567.
  if (digits.startsWith('9720')) digits = '972' + digits.slice(4);

  if (digits.startsWith('0') && (digits.length === 9 || digits.length === 10)) {
    digits = '972' + digits.slice(1);
  } else if (!digits.startsWith('972') && /^[234589]\d{7,8}$/.test(digits)) {
    digits = '972' + digits;
  }

  if (digits.length < 7) return null;
  return digits;
}

/**
 * Collect the normalized, unique phone numbers for a customer document.
 * Reads `phone` and `additionalPhones`, where additionalPhones may be a list
 * of maps {phone, contactName} or a legacy list of strings.
 *
 * @param {object} customerData
 * @returns {string[]}
 */
function phonesForCustomer(customerData) {
  if (!customerData || typeof customerData !== 'object') return [];

  const candidates = [customerData.phone];
  const extra = Array.isArray(customerData.additionalPhones) ? customerData.additionalPhones : [];
  for (const entry of extra) {
    candidates.push(typeof entry === 'string' ? entry : entry && entry.phone);
  }

  const result = new Set();
  for (const candidate of candidates) {
    const normalized = normalizePhone(candidate);
    if (normalized) result.add(normalized);
  }
  return [...result];
}

module.exports = { normalizePhone, phonesForCustomer };
