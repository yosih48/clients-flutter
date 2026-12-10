'use strict';

// Limits, fixed texts and defaults for the WhatsApp (WAHA) service-call agent.

const TIMEZONE = 'Asia/Jerusalem';

const LIMITS = Object.freeze({
  MAX_CALLS_PER_PHONE_PER_DAY: 5,
  // Customer messages per phone per Israel day that reach the model.
  MAX_MESSAGES_PER_PHONE_PER_DAY: 60,
  MAX_TOOL_ROUNDS: 6,
  MODEL_TIMEOUT_MS: 40000,
  LOCK_LEASE_MS: 45000,
  AGGREGATION_WAIT_MS: 2500,
  HISTORY_WINDOW: 30,
  // A conversation stays open while the last inbound message is this recent.
  CONVERSATION_OPEN_WINDOW_MS: 24 * 60 * 60 * 1000,
  OWNER_NOTIFY_MIN_GAP_MS: 10 * 60 * 1000,
  RETENTION_MS: 365 * 24 * 60 * 60 * 1000,
  // Owner list / summary length cap.
  MAX_LISTED_CALLS: 40,
});

// Defaults for fields of wahaSessions/{session}.
const DEFAULTS = Object.freeze({
  SUMMARY_HOUR: 8,
  // Sunday = 0 ... Saturday = 6.
  SUMMARY_DAYS: [0, 1, 2, 3, 4, 5],
  STUCK_DAYS: 3,
  // Stuck-call alerts are sent only between these Israel hours.
  ALERT_FROM_HOUR: 8,
  ALERT_TO_HOUR: 20,
  PAYMENT_LABEL: 'ביט',
});

// Service types as the app stores them (lib/componenets/service_types.dart).
const SERVICE_TYPES = Object.freeze(['טיפול מרחוק', 'בית הלקוח', 'מכירת ציוד']);
const DEFAULT_SERVICE_TYPE = 'טיפול מרחוק';

const MESSAGES = Object.freeze({
  FALLBACK: 'יש לנו תקלה זמנית. העברתי את הפנייה, ונחזור אליך בהקדם.',
  NON_TEXT: 'כרגע אפשר לשלוח כאן הודעות טקסט בלבד.',
  DAILY_LIMIT: 'הגעת למספר ההודעות המקסימלי להיום. נחזור אליך בהקדם.',
  AMBIGUOUS: 'קיבלנו את ההודעה ונחזור אליך בהקדם.',
  UNRESOLVED: 'לא הצלחנו לזהות את המספר שלך. אפשר לפנות אלינו בטלפון.',
  OPT_OUT_CONFIRMATION: 'הוסרת מעדכונים אוטומטיים על קריאות.',
  // {call} = 'קריאה מספר 101' (or 'הקריאה שלך' for a call without a number).
  PROACTIVE_IN_PROGRESS: 'עדכון: {call} בטיפול עכשיו.',
  PROACTIVE_DONE: 'עדכון: {call} טופלה ונסגרה. תודה!',
  // {amount} = ' של 250 ₪' or '' when the call has no amount.
  PROACTIVE_PAID: 'אישור: התקבל תשלום{amount} עבור {call}. תודה!',
  PAID_WITH_DONE: 'התשלום התקבל, תודה.',
  // {amount}, {label}, {link}
  PAYMENT_WITH_LINK: 'לתשלום {amount} ₪ ב{label}: {link}',
  PAYMENT_NO_LINK: 'סכום לתשלום: {amount} ₪',
});

const OPT_OUT_KEYWORDS = Object.freeze(['הסר', 'הסרה', 'stop', 'unsubscribe']);

const MESSAGE_ROLES = Object.freeze(['customer', 'agent', 'tool', 'system']);

module.exports = {
  TIMEZONE,
  LIMITS,
  DEFAULTS,
  SERVICE_TYPES,
  DEFAULT_SERVICE_TYPE,
  MESSAGES,
  OPT_OUT_KEYWORDS,
  MESSAGE_ROLES,
};
