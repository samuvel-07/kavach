'use strict';

const crypto = require('crypto');

function createRequestContext(req) {
  const incomingId = req && req.headers && req.headers['x-request-id'];
  const requestId = (typeof incomingId === 'string' && /^[A-Za-z0-9_-]{6,40}$/.test(incomingId))
    ? incomingId
    : `req_${crypto.randomBytes(4).toString('hex')}`;
  const startAll = Date.now();
  const marks = {};
  const timings = {};

  return {
    requestId,
    start(stage) {
      marks[stage] = Date.now();
    },
    end(stage) {
      if (marks[stage] != null) {
        timings[stage] = Date.now() - marks[stage];
        delete marks[stage];
      }
    },
    snapshot() {
      return {
        requestId,
        timings: {
          ...timings,
          totalMs: Date.now() - startAll,
        },
      };
    },
  };
}

module.exports = { createRequestContext };
