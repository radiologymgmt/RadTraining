'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const security = require('../services/security');
const notifications = require('../services/notifications');
const vertexAi = require('../services/vertexAi');
const serverMod = require('../server');

test('HMAC session tokens enforce signature, expiration, and sessionVersion', () => {
  const secret = 'test-secret-key-for-hmac-32-bytes';
  const tok = security.signSessionToken('User@RadTraining.org', 3, secret, 60_000);
  const parsed = security.verifySessionToken(tok, secret);
  assert.deepEqual(parsed, { email: 'user@radtraining.org', sessionVersion: 3 });

  // Tampered token rejected
  assert.equal(security.verifySessionToken(tok + 'x', secret), null);
  // Wrong secret rejected
  assert.equal(security.verifySessionToken(tok, 'wrong-secret'), null);
  // Expired token rejected
  const expired = security.signSessionToken('user@radtraining.org', 1, secret, -1000);
  assert.equal(security.verifySessionToken(expired, secret), null);
});

test('scrypt secret hashing and constant-time verification', () => {
  const { salt, hash } = security.hashSecret('ClinicalStrongPass2026!');
  assert.equal(security.verifySecret('ClinicalStrongPass2026!', salt, hash), true);
  assert.equal(security.verifySecret('WrongPassword1234', salt, hash), false);
  assert.equal(security.verifySecret('', salt, hash), false);
});

test('Magic-byte upload validator allows valid media/PDF and blocks SVG/HTML spoofing', () => {
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const webpBuf = Buffer.from('RIFF1234WEBPxxxx');
  const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n');
  const webmBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00]);
  const mp4Buf = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

  assert.equal(security.validateUploadMagicBytes(pngBuf, 'image/png').ok, true);
  assert.equal(security.validateUploadMagicBytes(jpgBuf, 'image/jpeg').ok, true);
  assert.equal(security.validateUploadMagicBytes(webpBuf, 'image/webp').ok, true);
  assert.equal(security.validateUploadMagicBytes(pdfBuf, 'application/pdf').ok, true);
  assert.equal(security.validateUploadMagicBytes(webmBuf, 'video/webm').ok, true);
  assert.equal(security.validateUploadMagicBytes(mp4Buf, 'video/mp4').ok, true);

  // Blocked SVG and MIME spoofing
  assert.equal(security.validateUploadMagicBytes(svgBuf, 'image/svg+xml').ok, false);
  assert.equal(security.validateUploadMagicBytes(svgBuf, 'image/png').ok, false);
  assert.equal(security.validateUploadMagicBytes(pngBuf, 'video/mp4').ok, false);
});

test('CSRF Origin guard blocks cross-origin POST and permits radtraining.org', () => {
  const guard = security.createOriginGuard(() => ['radtraining.org', 'www.radtraining.org']);
  const runGuard = (method, origin, host = 'radtraining.org') => {
    let nextCalled = false;
    let statusCode = 200;
    const req = { method, path: '/api/rpc', headers: { host, ...(origin ? { origin } : {}) } };
    const res = {
      status(code) { statusCode = code; return this; },
      json() { return this; }
    };
    guard(req, res, () => { nextCalled = true; });
    return { nextCalled, statusCode };
  };

  assert.deepEqual(runGuard('GET', 'https://evil.example'), { nextCalled: true, statusCode: 200 });
  assert.deepEqual(runGuard('POST', 'https://radtraining.org'), { nextCalled: true, statusCode: 200 });
  assert.deepEqual(runGuard('POST', 'https://evil.example'), { nextCalled: false, statusCode: 403 });
});

test('Rate limiter blocks after maxAttempts and resets on clear()', async () => {
  const limiter = security.createRateLimiter(null); // in-memory fallback mode
  assert.equal(await limiter.check('ip:a@b.com', 3, 60_000), true);
  assert.equal(await limiter.check('ip:a@b.com', 3, 60_000), true);
  assert.equal(await limiter.check('ip:a@b.com', 3, 60_000), true);
  assert.equal(await limiter.check('ip:a@b.com', 3, 60_000), false);
  await limiter.clear('ip:a@b.com');
  assert.equal(await limiter.check('ip:a@b.com', 3, 60_000), true);
});

test('Role sanitizers strip exam answer keys and never leak API keys', () => {
  const exam = {
    id: 'exam_1',
    title: 'CT Contrast',
    questions: [{ q: 'Min eGFR?', options: ['30', '60'], correct: 0 }]
  };
  const endUserExam = serverMod.sanitizeExamForRole(exam, { role: 'End User' });
  assert.equal(endUserExam.questions[0].correct, undefined);
  const adminExam = serverMod.sanitizeExamForRole(exam, { role: 'Admin' });
  assert.equal(adminExam.questions[0].correct, 0);

  const fullCfg = {
    gcpProjectId: 'radmanagement-prod',
    googleApiKey: 'SUPER_SECRET_KEY',
    canvasApiToken: 'SUPER_SECRET_TOKEN',
    minPassingScore: 85,
    allowedDomains: ['radtraining.org']
  };
  const adminCfg = serverMod.sanitizeSystemSettingsForRole(fullCfg, { role: 'Admin' });
  assert.equal(adminCfg.googleApiKey, undefined);
  assert.equal(adminCfg.canvasApiToken, undefined);
  assert.equal(adminCfg.hasCanvasApiToken, true);

  const userCfg = serverMod.sanitizeSystemSettingsForRole(fullCfg, { role: 'End User' });
  assert.equal(userCfg.gcpProjectId, undefined);
  assert.equal(userCfg.minPassingScore, 85);
});

test('Manager multi-site/department scoping enforces facility and department filters', () => {
  const admin = { role: 'Admin' };
  const scopedMgr = { role: 'Manager', managedFacilities: ['Main Campus'], managedDepartments: ['CT'] };
  const unscopedMgr = { role: 'Manager', managedFacilities: [], managedDepartments: [] };

  assert.equal(serverMod.isUserInManagerScope(admin, { facility: 'West', department: 'MRI' }), true);
  assert.equal(serverMod.isUserInManagerScope(unscopedMgr, { facility: 'West', department: 'MRI' }), true);
  assert.equal(serverMod.isUserInManagerScope(scopedMgr, { facility: 'Main Campus', department: 'CT' }), true);
  assert.equal(serverMod.isUserInManagerScope(scopedMgr, { facility: 'Main Campus', department: 'MRI' }), false);
  assert.equal(serverMod.isUserInManagerScope(scopedMgr, { facility: 'West', department: 'CT' }), false);
});

test('encodeSectionDocId safely encodes slashes and rejects traversal', () => {
  assert.equal(serverMod.encodeSectionDocId('CT / Contrast Safety'), 'CT %2F Contrast Safety');
  assert.throws(() => serverMod.encodeSectionDocId('..'));
  assert.throws(() => serverMod.encodeSectionDocId(''));
});

test('Notification service reports provider status and Vertex AI falls back cleanly offline', async () => {
  const st = notifications.getEmailProviderStatus();
  assert.equal(typeof st.configured, 'boolean');
  const script = await vertexAi.draftNarrationScript({
    projectId: '',
    sectionTitle: 'INFINITT MWL Reconciliation',
    rawDirectives: 'Verify MRN'
  });
  assert.match(script, /INFINITT MWL Reconciliation/);
  assert.match(script, /\[00:00\]/);
});

test('Frontend assets have zero CDN runtime dependencies, zero unescaped simulator XSS sinks, and compiled CSS/Lucide exist', () => {
  const pubDir = path.join(__dirname, '..', 'public');
  const indexHtml = fs.readFileSync(path.join(pubDir, 'index.html'), 'utf8');
  const loginHtml = fs.readFileSync(path.join(pubDir, 'login.html'), 'utf8');
  const simHtml = fs.readFileSync(path.join(pubDir, 'simulator.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(pubDir, 'app.js'), 'utf8');

  for (const [name, content] of [['index.html', indexHtml], ['login.html', loginHtml], ['simulator.html', simHtml]]) {
    assert.equal(content.includes('cdn.tailwindcss.com'), false, `${name} must not load cdn.tailwindcss.com`);
    assert.equal(content.includes('unpkg.com/lucide'), false, `${name} must not load unpkg.com/lucide`);
    assert.equal(content.includes('/assets/app.css'), true, `${name} must load /assets/app.css`);
    assert.equal(content.includes('/assets/lucide.min.js'), true, `${name} must load /assets/lucide.min.js`);
    assert.equal(content.includes('/assets/favicon.svg'), true, `${name} must use /assets/favicon.svg`);
  }

  assert.equal(simHtml.includes('panelPrompt\').innerHTML = step.prompt'), false);
  assert.equal(appJs.includes('rad-help-gem-256519557164'), false);
  assert.equal(fs.existsSync(path.join(pubDir, 'assets', 'app.css')), true);
  assert.equal(fs.existsSync(path.join(pubDir, 'assets', 'lucide.min.js')), true);
  assert.equal(fs.existsSync(path.join(pubDir, 'assets', 'favicon.svg')), true);
});

test('HTTP server security headers, auth gating, and CSRF rejection work end-to-end', async () => {
  const srv = http.createServer(serverMod.app);
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. /healthz returns 200 with Helmet headers and NO x-powered-by
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(healthRes.headers.get('content-security-policy'));
    const healthJson = await healthRes.json();
    assert.equal(healthJson.version, '3.0.0');

    // 2. Unauthenticated / redirects to /login
    const rootRes = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(rootRes.status, 302);
    assert.match(rootRes.headers.get('location') || '', /^\/login/);

    // 3. Unauthenticated /api/rpc returns 401
    const rpcRes = await fetch(`${baseUrl}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fnName: 'getUserRole', args: [] })
    });
    assert.equal(rpcRes.status, 401);

    // 4. Cross-origin POST is rejected with 403 CSRF
    const csrfRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://malicious.example' },
      body: JSON.stringify({ email: 'a@b.com', password: 'test' })
    });
    assert.equal(csrfRes.status, 403);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});
