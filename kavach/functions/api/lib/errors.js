'use strict';

class KavachError extends Error {
  constructor(code, message, { status = 500, detail = '', retryable = false } = {}) {
    super(message);
    this.name = 'KavachError';
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.retryable = retryable;
  }
}

const ERROR_MESSAGES = {
  AI_SERVICE_UNAVAILABLE: 'The AI query service is temporarily unavailable. Check provider configuration or try again shortly.',
  DB_TIMEOUT: 'The database query timed out. Narrow your date range, crime type, or district and retry.',
  INVALID_QUESTION: 'This request cannot be executed safely. Please ask a read-only question about FIR records.',
  INSUFFICIENT_EVIDENCE: 'There is not enough verified data in the returned records to answer reliably.',
  UNSUPPORTED_LANGUAGE: 'Only English (en) and Kannada (kn) are currently supported.',
  UNAUTHORIZED: 'Authentication required. Please sign in with your Zoho account.',
  FORBIDDEN: 'Your role does not have permission to access this module.',
  EMPTY_RESULTS: 'No matching records were found for those criteria.',
  NETWORK_ERROR: 'Network interruption while contacting backend services.',
};

function withTimeout(promise, ms, code = 'DB_TIMEOUT', message = '') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new KavachError(
        code,
        message || ERROR_MESSAGES[code] || `Operation timed out after ${ms}ms`,
        { status: code === 'DB_TIMEOUT' ? 504 : 503, detail: `Timeout after ${ms}ms`, retryable: true }
      ));
    }, ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function sendError(res, err, { requestId, trace } = {}) {
  if (err instanceof KavachError) {
    return res.status(err.status).json({
      code: err.code,
      error: err.message,
      detail: err.detail || undefined,
      retryable: err.retryable,
      requestId,
      trace,
    });
  }
  const msg = String((err && err.message) || err || 'Internal error');
  return res.status(500).json({
    code: 'INTERNAL_ERROR',
    error: msg,
    retryable: false,
    requestId,
    trace,
  });
}

module.exports = { KavachError, ERROR_MESSAGES, withTimeout, sendError };
