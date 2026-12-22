'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AccessElevationStore,
  DEMO_LOKESH_EMAIL,
  BASE_PAGES,
  FULL_PAGES,
  isValidGmail,
  MAX_OTP_ATTEMPTS,
} = require('../governance/accessElevation');

test('validates Gmail format strictly for OTP elevation requests', () => {
  assert.equal(isValidGmail('lokesh.k@gmail.com'), true);
  assert.equal(isValidGmail('LOKESH+demo@GMAIL.COM'), true);
  assert.equal(isValidGmail('lokesh@yahoo.com'), false);
  assert.equal(isValidGmail('not-an-email'), false);
  assert.equal(isValidGmail(''), false);
});

test('complete request -> Supervisor approve -> OTP verify -> time-bound elevation -> expiry & revoke', () => {
  let clock = 1_700_000_000_000;
  const store = new AccessElevationStore({ defaultElevationTtlMinutes: 30, now: () => clock });
  const lokesh = { email: DEMO_LOKESH_EMAIL, name: 'Lokesh (Demo)', role: 'Analyst (Restricted)', isSupervisor: false };
  const supervisor = { email: 'samuvelgodsan@gmail.com', role: 'Supervisor', isSupervisor: true, baseIsSupervisor: true };

  // 1. Restricted user cannot approve own request
  const reqRes = store.createRequest({ requester: lokesh, targetGmail: 'lokesh.test@gmail.com', reason: 'Review analytics' });
  assert.equal(reqRes.ok, true);
  assert.equal(reqRes.request.status, 'PENDING');
  assert.deepEqual(reqRes.request.requestedScopes, ['dashboard', 'aiops', 'governance', 'audit']);
  const selfApprove = store.decide(reqRes.request.requestId, { decision: 'approve', supervisor: lokesh });
  assert.equal(selfApprove.ok, false);
  assert.equal(selfApprove.code, 'FORBIDDEN');

  // 2. Sanitized requester view NEVER exposes otpHash, salt, or OTP
  const supRes = store.decide(reqRes.request.requestId, { decision: 'approve', supervisor, note: 'Approved for audit review' });
  assert.equal(supRes.ok, true);
  assert.match(supRes.otpForDelivery, /^\d{6}$/);
  const reqView = store.getLatestForRequester(lokesh.email);
  assert.equal(reqView.status, 'APPROVED_OTP_SENT');
  assert.equal('otpHash' in reqView, false);
  assert.equal('otpSalt' in reqView, false);
  assert.equal('otpForDelivery' in reqView, false);

  // 3. Rejects wrong user and wrong Gmail binding
  const wrongUser = store.verifyOtp({ requester: { email: 'other@gmail.com' }, requestId: reqRes.request.requestId, targetGmail: 'lokesh.test@gmail.com', otp: supRes.otpForDelivery });
  assert.equal(wrongUser.ok, false);
  assert.equal(wrongUser.code, 'OTP_USER_MISMATCH');

  const wrongGmail = store.verifyOtp({ requester: lokesh, requestId: reqRes.request.requestId, targetGmail: 'attacker@gmail.com', otp: supRes.otpForDelivery });
  assert.equal(wrongGmail.ok, false);
  assert.equal(wrongGmail.code, 'OTP_GMAIL_MISMATCH');

  // 4. Valid OTP grants elevation & cannot be reused
  const okVerify = store.verifyOtp({ requester: lokesh, requestId: reqRes.request.requestId, targetGmail: 'lokesh.test@gmail.com', otp: supRes.otpForDelivery });
  assert.equal(okVerify.ok, true);
  assert.deepEqual(okVerify.elevation.scopes, [...FULL_PAGES]);
  assert.ok(store.getActiveElevation(lokesh.email));

  const reuse = store.verifyOtp({ requester: lokesh, requestId: reqRes.request.requestId, targetGmail: 'lokesh.test@gmail.com', otp: supRes.otpForDelivery });
  assert.equal(reuse.ok, false);
  assert.equal(reuse.code, 'OTP_ALREADY_USED');

  // 5. Revoke drops elevation immediately
  const rev = store.revokeElevation(lokesh.email);
  assert.equal(rev.revoked, true);
  assert.equal(store.getActiveElevation(lokesh.email), null);

  // 6. Expiry drops elevation automatically after TTL
  const req2 = store.createRequest({ requester: lokesh, targetGmail: 'lokesh.test@gmail.com' });
  const sup2 = store.decide(req2.request.requestId, { decision: 'approve', supervisor });
  const ok2 = store.verifyOtp({ requester: lokesh, requestId: req2.request.requestId, targetGmail: 'lokesh.test@gmail.com', otp: sup2.otpForDelivery });
  assert.equal(ok2.ok, true);
  clock += 31 * 60 * 1000;
  assert.equal(store.getActiveElevation(lokesh.email), null);
});

test('locks OTP after max failed attempts and enforces 10-minute OTP expiry', () => {
  let clock = 1_700_000_000_000;
  const store = new AccessElevationStore({ now: () => clock });
  const lokesh = { email: 'lokesh@example.com', name: 'Lokesh', isSupervisor: false };
  const sup = { email: 'samuvelgodsan@gmail.com', role: 'Supervisor', isSupervisor: true, baseIsSupervisor: true };

  const r1 = store.createRequest({ requester: lokesh, targetGmail: 'lokesh.real@gmail.com' });
  const d1 = store.decide(r1.request.requestId, { decision: 'approve', supervisor: sup });
  const wrongCode = d1.otpForDelivery === '000000' ? '111111' : '000000';
  for (let i = 0; i < MAX_OTP_ATTEMPTS - 1; i++) {
    const res = store.verifyOtp({ requester: lokesh, requestId: r1.request.requestId, targetGmail: 'lokesh.real@gmail.com', otp: wrongCode });
    assert.equal(res.code, 'OTP_INVALID');
  }
  const locked = store.verifyOtp({ requester: lokesh, requestId: r1.request.requestId, targetGmail: 'lokesh.real@gmail.com', otp: wrongCode });
  assert.equal(locked.code, 'OTP_LOCKED');
  // Even the real code must fail once locked
  const afterLock = store.verifyOtp({ requester: lokesh, requestId: r1.request.requestId, targetGmail: 'lokesh.real@gmail.com', otp: d1.otpForDelivery });
  assert.equal(afterLock.code, 'OTP_LOCKED');

  const r2 = store.createRequest({ requester: lokesh, targetGmail: 'lokesh.real@gmail.com' });
  const d2 = store.decide(r2.request.requestId, { decision: 'approve', supervisor: sup });
  clock += 11 * 60 * 1000;
  const expired = store.verifyOtp({ requester: lokesh, requestId: r2.request.requestId, targetGmail: 'lokesh.real@gmail.com', otp: d2.otpForDelivery });
  assert.equal(expired.code, 'OTP_EXPIRED');
  assert.deepEqual([...BASE_PAGES], ['chat', 'network', 'map']);
});

test('demo preview strictly tracks base supervisor toggle', () => {
  const store = new AccessElevationStore();
  assert.equal(store.isDemoPreviewActive('samuvelgodsan@gmail.com'), false);
  store.setDemoPreview('samuvelgodsan@gmail.com', true);
  assert.equal(store.isDemoPreviewActive('samuvelgodsan@gmail.com'), true);
  store.setDemoPreview('samuvelgodsan@gmail.com', false);
  assert.equal(store.isDemoPreviewActive('samuvelgodsan@gmail.com'), false);
});
