/**
 * PII-safe helpers for building log fields.
 * No process.env access and no dependencies.
 */

const MAX_SUMMARY_LENGTH = 200;
const PG_CODE_PATTERN = /^(?=.*\d)[0-9A-Z]{5}$/;
const STACK_FRAME_PATTERN = /^\s+at\s/;

const isScalar = (value) => typeof value === 'string' || typeof value === 'number';

/**
 * Returns only non-PII identifiers and counts for a received message.
 * Never throws; missing or malformed values become undefined.
 */
const summarizeMessage = (message, data) => {
  let messageId;
  let orderId;
  let itemCount;
  let totalAmount;

  try {
    if (message && isScalar(message.id)) {
      messageId = message.id;
    }
    if (data && typeof data === 'object') {
      if (isScalar(data.orderId)) {
        orderId = data.orderId;
      }
      if (Array.isArray(data.items)) {
        itemCount = data.items.length;
      }
      if (isScalar(data.totalAmount)) {
        totalAmount = data.totalAmount;
      }
    }
  } catch (err) {
    // Fall through with whatever was collected.
  }

  return { messageId, orderId, itemCount, totalAmount };
};

const getPgCode = (error) => {
  const candidates = [error.code, error.parent && error.parent.code, error.original && error.original.code];
  return candidates.find((code) => typeof code === 'string' && PG_CODE_PATTERN.test(code));
};

/**
 * Builds log fields for an error without leaking row values from
 * pg/Sequelize messages. Tolerates non-Error and null inputs.
 */
const safeError = (error, extra = {}) => {
  let errorName;
  let errorCode;
  let errorSummary;
  let stack;

  try {
    if (error !== null && typeof error === 'object') {
      errorName = typeof error.name === 'string' ? error.name : undefined;
      const pgCode = getPgCode(error);
      const isSequelize = typeof errorName === 'string' && errorName.startsWith('Sequelize');
      const isDbError = isSequelize || Boolean(pgCode);

      const rawCode = error.code !== undefined && error.code !== null ? error.code : error.parent && error.parent.code;
      if (isScalar(rawCode)) {
        errorCode = rawCode;
      }
      if (isSequelize && error.parent && isScalar(error.parent.code)) {
        errorCode = error.parent.code;
      }

      const rawStack = typeof error.stack === 'string' ? error.stack : undefined;

      if (isDbError) {
        const label = [errorName, errorCode].filter((part) => part !== undefined && part !== null).join(' ');
        errorSummary = label;
        if (rawStack) {
          const lines = rawStack.split('\n');
          const firstFrame = lines.findIndex((line) => STACK_FRAME_PATTERN.test(line));
          stack = [label, ...(firstFrame === -1 ? [] : lines.slice(firstFrame))].join('\n');
        }
      } else {
        if (typeof error.message === 'string') {
          errorSummary = error.message.slice(0, MAX_SUMMARY_LENGTH);
        }
        stack = rawStack;
      }
    } else if (typeof error === 'string') {
      errorSummary = error.slice(0, MAX_SUMMARY_LENGTH);
    }
  } catch (err) {
    // Return what was collected so far.
  }

  return { errorName, errorCode, errorSummary, stack, ...extra };
};

module.exports = { summarizeMessage, safeError };
