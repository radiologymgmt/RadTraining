/**
 * ============================================================================
 * RADIOLOGY MANAGEMENT LLC — RADIOLOGY ENTERPRISE TRAINING HUB (server.js)
 * Version 3.0.0
 *
 * Enterprise Clinical LMS & Governance Platform:
 *   1. Radiology Enterprise Training Hub (/) & Clinical Sandbox Studio (/simulator)
 *   2. Hardened App-Level Auth (HMAC + sessionVersion revocation, scrypt,
 *      Firestore-backed rate limiting, CSRF Origin guard, Helmet + strict CSP)
 *   3. Direct-to-GCS V4 Signed Resumable Uploads + Magic-Byte Verification
 *      + Sandboxed Private Media Proxy (/api/media/*)
 *   4. Native Google Cloud Firestore v1 SDK, Immutable Audit Logs, Compliance
 *      Analytics, SOP Versioning, Full-Text Search & Verifiable Certificates
 *   5. Native Vertex AI Gemini (IAM ADC) & Google Cloud Text-to-Speech
 *   6. Pluggable Email Notifications (SendGrid / SMTP) & Canvas LMS Passback
 * ============================================================================
 */

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const multer = require('multer');
const { Firestore } = require('@google-cloud/firestore');
const { Storage } = require('@google-cloud/storage');
const textToSpeech = require('@google-cloud/text-to-speech');

const security = require('./services/security');
const notifications = require('./services/notifications');
const vertexAi = require('./services/vertexAi');

const app = express();
const PORT = process.env.PORT || 8080;
app.disable('x-powered-by');
app.set('trust proxy', true);

// ============================================================================
// 1. ENTERPRISE CONFIGURATION, SECURITY POLICY & GCP CLIENTS
// ============================================================================

const CONFIG = {
  GCP_PROJECT_ID: process.env.GCP_PROJECT_ID || 'radmanagement-prod',
  GCP_PROJECT_NUMBER: process.env.GCP_PROJECT_NUMBER || '239115483270',
  GCP_LOCATION: process.env.GCP_LOCATION || 'us-east1',
  APP_ID: process.env.APP_ID || 'radiology-training-hub-v1',
  GCS_BUCKET_NAME: process.env.GCS_BUCKET_NAME || 'radmanagement-prod-radtraining-media',
  CLOUD_RUN_RAD_AI_URL: process.env.CLOUD_RUN_RAD_AI_URL || '',
  VERTEX_MODEL: process.env.VERTEX_MODEL || 'gemini-2.5-flash',
  DEFAULT_PASSING_SCORE: 85,
  BRAND_VERSION: 3,
  SITE_NAME: 'Radiology Enterprise Training Hub',
  ORG_NAME: 'Radiology Management LLC',
  PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN || 'https://radtraining.org',
  ALLOWED_DOMAINS: (process.env.ALLOWED_DOMAINS || 'radtraining.org,radmgmt.org,nycancer.com,nyimaging.com,nyhealth.com')
    .split(',')
    .map(d => d.trim().toLowerCase())
    .filter(Boolean),
  INITIAL_ADMIN_EMAILS: (process.env.INITIAL_ADMIN_EMAILS || 'nicholas.hopkins@nycancer.com,radiologymgmt@gmail.com')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean),
  SESSION_COOKIE_NAME: 'radtraining_session',
  SESSION_TTL_MS: 7 * 24 * 60 * 60 * 1000,
  SESSION_SECRET: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  BOOTSTRAP_ADMIN_PASSWORD: process.env.BOOTSTRAP_ADMIN_PASSWORD || '',
  GOOGLE_OAUTH_CLIENT_ID: (process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim(),
  REMINDER_CRON_SECRET: process.env.REMINDER_CRON_SECRET || '',
  ALLOW_LOCAL_DEV: process.env.ALLOW_LOCAL_DEV === 'true'
};

const VALID_ROLES = ['Admin', 'Manager', 'IT Users', 'End User'];
const VALID_DEPARTMENTS = ['Clerical', 'CT', 'MRI', 'Mammography', 'Ultrasound', 'X-Ray', 'PACS IT', 'Radiology', 'General'];

const db = new Firestore({ projectId: CONFIG.GCP_PROJECT_ID });
const storage = new Storage({ projectId: CONFIG.GCP_PROJECT_ID });
const ttsClient = new textToSpeech.TextToSpeechClient();

// Disk-backed multer upload prevents 512Mi Cloud Run container OOM on large media files
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) => cb(null, `radupload_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`)
  }),
  limits: { fileSize: 100 * 1024 * 1024 }
});

function col(collectionName) {
  return db.collection(`artifacts/${CONFIG.APP_ID}/public/data/${collectionName}`);
}

const rateLimiter = security.createRateLimiter(col);
const writeAuditLog = security.createAuditLogger(col);

// Security headers via Helmet (zero external CDN script/style dependencies!)
app.use(helmet({
  hsts: { maxAge: 31536000, includeSubDomains: true },
  frameguard: { action: 'sameorigin' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'same-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://accounts.google.com'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://accounts.google.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'blob:', 'data:'],
      connectSrc: ["'self'", 'https://storage.googleapis.com', 'https://accounts.google.com', 'https://oauth2.googleapis.com'],
      frameSrc: ["'self'", 'https://drive.google.com', 'https://docs.google.com', 'https://accounts.google.com'],
      objectSrc: ["'self'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  }
}));

app.use(cors({ origin: false }));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// CSRF Origin / Referer protection on all state-changing routes
app.use(security.createOriginGuard(() => [
  'radtraining.org',
  'www.radtraining.org',
  'radtraining-hub-239115483270.us-east1.run.app',
  'localhost:8080',
  '127.0.0.1:8080'
]));

function encodeSectionDocId(sectionKey) {
  const raw = String(sectionKey || '').trim();
  if (!raw || raw === '.' || raw === '..') {
    throw new Error('Invalid section key.');
  }
  return raw.replace(/%/g, '%25').replace(/\//g, '%2F');
}

function getClientIp(req) {
  const fwd = req && req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return (req && req.ip) || '';
}

// ============================================================================
// 2. RUNTIME SYSTEM CONFIG CACHE & DOMAIN POLICY
// ============================================================================

let _cachedSysCfg = null;
let _cachedSysCfgAt = 0;

function invalidateSystemConfigCache() {
  _cachedSysCfg = null;
  _cachedSysCfgAt = 0;
}

async function getInternalSystemConfig() {
  if (_cachedSysCfg && (Date.now() - _cachedSysCfgAt) < 10000) {
    return _cachedSysCfg;
  }
  let base = {};
  try {
    const snap = await col('settings').doc('system_config').get();
    base = snap.exists ? (snap.data() || {}) : {};
  } catch (_) {
    base = {};
  }

  const allowedDomains = Array.isArray(base.allowedDomains) && base.allowedDomains.length
    ? base.allowedDomains.map(d => String(d).trim().toLowerCase()).filter(Boolean)
    : CONFIG.ALLOWED_DOMAINS;

  const cfg = {
    gcpProjectId: base.gcpProjectId || CONFIG.GCP_PROJECT_ID,
    gcpLocation: base.gcpLocation || CONFIG.GCP_LOCATION,
    cloudRunUrl: base.cloudRunUrl !== undefined ? base.cloudRunUrl : CONFIG.CLOUD_RUN_RAD_AI_URL,
    simulatorUrl: '/simulator',
    googleApiKey: process.env.GOOGLE_API_KEY || base.googleApiKey || '',
    gcsBucketName: base.gcsBucketName || CONFIG.GCS_BUCKET_NAME,
    canvasBaseUrl: base.canvasBaseUrl || '',
    canvasApiToken: process.env.CANVAS_API_TOKEN || base.canvasApiToken || '',
    minPassingScore: Number(base.minPassingScore) || CONFIG.DEFAULT_PASSING_SCORE,
    escalationEmail: base.escalationEmail || 'clinical.staff@nyimaging.com',
    vertexModel: (!base.vertexModel || base.vertexModel === 'gemini-1.5-flash') ? CONFIG.VERTEX_MODEL : base.vertexModel,
    allowedDomains,
    googleOAuthClientId: (base.googleOAuthClientId !== undefined && base.googleOAuthClientId !== '')
      ? String(base.googleOAuthClientId).trim()
      : CONFIG.GOOGLE_OAUTH_CLIENT_ID,
    disableBootstrapPassword: Boolean(base.disableBootstrapPassword)
  };
  _cachedSysCfg = cfg;
  _cachedSysCfgAt = Date.now();
  return cfg;
}

function isAllowedDomainEmail(email, dynamicDomains) {
  if (!email || typeof email !== 'string') return false;
  const clean = email.toLowerCase().trim();
  if (CONFIG.INITIAL_ADMIN_EMAILS.includes(clean)) return true;
  const atIdx = clean.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === clean.length - 1) return false;
  const domain = clean.slice(atIdx + 1);
  const allowlist = Array.isArray(dynamicDomains) && dynamicDomains.length ? dynamicDomains : CONFIG.ALLOWED_DOMAINS;
  return allowlist.includes(domain);
}

// ============================================================================
// 3. APP-LEVEL SESSION AUTH, SESSION VERSION REVOCATION & RBAC
// ============================================================================

function setSessionCookie(req, res, email, sessionVersion = 1) {
  const token = security.signSessionToken(email, sessionVersion, CONFIG.SESSION_SECRET, CONFIG.SESSION_TTL_MS);
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  const maxAgeSec = Math.floor(CONFIG.SESSION_TTL_MS / 1000);
  const parts = [
    `${CONFIG.SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  const parts = [
    `${CONFIG.SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractAuthenticatedSession(req) {
  const cookies = security.parseCookies(req);
  const sessionToken = cookies[CONFIG.SESSION_COOKIE_NAME];
  if (sessionToken) {
    const verified = security.verifySessionToken(sessionToken, CONFIG.SESSION_SECRET);
    if (verified) return { ...verified, source: 'cookie' };
  }

  const iapHeader = req.headers['x-goog-authenticated-user-email'];
  if (iapHeader && typeof iapHeader === 'string') {
    const cleaned = iapHeader.replace(/^accounts\.google\.com:/i, '').toLowerCase().trim();
    if (cleaned.includes('@')) return { email: cleaned, sessionVersion: null, source: 'iap' };
  }

  if (CONFIG.ALLOW_LOCAL_DEV) {
    const devEmail = req.headers['x-dev-user-email'] || process.env.DEV_USER_EMAIL || '';
    if (devEmail && typeof devEmail === 'string' && devEmail.includes('@')) {
      return { email: devEmail.toLowerCase().trim(), sessionVersion: null, source: 'dev' };
    }
  }

  return null;
}

function extractAuthenticatedEmail(req) {
  const sess = extractAuthenticatedSession(req);
  return sess ? sess.email : null;
}

async function resolveUserRecord(email, options = {}) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Valid email address required.');
  }

  const defaultRole = CONFIG.INITIAL_ADMIN_EMAILS.includes(cleanEmail) ? 'Admin' : 'End User';
  const docRef = col('users').doc(cleanEmail);
  const snap = await docRef.get();

  if (snap.exists) {
    const data = snap.data() || {};
    const resolvedRole = VALID_ROLES.includes(data.role) ? data.role : defaultRole;
    const sv = Number(data.sessionVersion || 1);
    if (!options.skipTouch) {
      await docRef.set({ lastActive: new Date().toISOString() }, { merge: true });
    }
    return {
      email: cleanEmail,
      role: resolvedRole,
      createdDate: data.createdDate || new Date().toLocaleDateString(),
      completedSections: Array.isArray(data.completedSections) ? data.completedSections : [],
      mustChangePassword: Boolean(data.mustChangePassword),
      disabled: Boolean(data.disabled),
      sessionVersion: sv,
      facility: data.facility || '',
      department: data.department || '',
      managedFacilities: Array.isArray(data.managedFacilities) ? data.managedFacilities : [],
      managedDepartments: Array.isArray(data.managedDepartments) ? data.managedDepartments : []
    };
  }

  const cfg = await getInternalSystemConfig();
  if (!options.allowExternal && !isAllowedDomainEmail(cleanEmail, cfg.allowedDomains)) {
    throw new Error('Unauthorized email domain.');
  }

  const newUser = {
    email: cleanEmail,
    role: defaultRole,
    createdDate: new Date().toLocaleDateString(),
    lastActive: new Date().toISOString(),
    completedSections: [],
    disabled: false,
    sessionVersion: 1,
    facility: '',
    department: '',
    managedFacilities: [],
    managedDepartments: []
  };
  await docRef.set(newUser);
  return { ...newUser, mustChangePassword: false };
}

function requireAdmin(user) {
  if (!user || user.role !== 'Admin') {
    throw new Error('Unauthorized: Admin access required.');
  }
}

function requireAdminOrManager(user) {
  if (!user || (user.role !== 'Admin' && user.role !== 'Manager')) {
    throw new Error('Unauthorized: Manager or Admin access required.');
  }
}

function isUserInManagerScope(managerUser, targetUserData) {
  if (!managerUser || managerUser.role === 'Admin') return true;
  const mf = Array.isArray(managerUser.managedFacilities) ? managerUser.managedFacilities.filter(Boolean) : [];
  const md = Array.isArray(managerUser.managedDepartments) ? managerUser.managedDepartments.filter(Boolean) : [];
  if (mf.length === 0 && md.length === 0) return true; // unscoped enterprise manager
  const targetFac = String((targetUserData && targetUserData.facility) || '').trim().toLowerCase();
  const targetDept = String((targetUserData && targetUserData.department) || '').trim().toLowerCase();
  const facMatch = mf.length === 0 || mf.some(f => f.toLowerCase() === targetFac);
  const deptMatch = md.length === 0 || md.some(d => d.toLowerCase() === targetDept);
  return facMatch && deptMatch;
}

// ============================================================================
// 4. PUBLIC ROUTES (HEALTH, ASSETS, LOGIN, AUTH, VERIFY CERT, CRON REMINDERS)
// ============================================================================

app.get('/healthz', (req, res) => {
  res.status(200).json({
    status: 'ok',
    version: '3.0.0',
    service: 'radtraining-hub',
    brand: CONFIG.SITE_NAME,
    organization: CONFIG.ORG_NAME,
    timestamp: new Date().toISOString()
  });
});

app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), {
  maxAge: '1h'
}));

// Public non-sensitive certificate verification endpoint (Phase 3.1)
app.get('/api/certificates/verify/:certId', async (req, res) => {
  try {
    const certId = String(req.params.certId || '').trim().toUpperCase();
    if (!certId || !/^[A-Z0-9_-]{6,64}$/.test(certId)) {
      return res.status(400).json({ valid: false, error: 'Invalid certificate identifier format.' });
    }
    const snap = await col('canvas_sync').where('certificateId', '==', certId).limit(1).get();
    if (snap.empty) {
      return res.status(404).json({ valid: false, error: 'Certificate not found.' });
    }
    const rec = snap.docs[0].data() || {};
    const expMs = rec.expirationDate ? Date.parse(rec.expirationDate) : null;
    const isExpired = Boolean(expMs && Date.now() > expMs);
    const email = String(rec.userEmail || '');
    const [localPart, domainPart] = email.split('@');
    const maskedEmail = localPart && domainPart
      ? `${localPart.slice(0, 2)}***@${domainPart}`
      : 'Verified Clinician';

    return res.json({
      valid: Boolean(rec.passed) && !isExpired,
      expired: isExpired,
      certificateId: certId,
      organization: CONFIG.ORG_NAME,
      platform: CONFIG.SITE_NAME,
      holder: maskedEmail,
      pathwayId: rec.pathwayId || '',
      examId: rec.examId || '',
      examTitle: rec.examTitle || rec.examId || 'Clinical Competency Assessment',
      score: rec.score || '',
      status: isExpired ? 'Expired' : (rec.passed ? 'Active & Verified' : 'Not Accredited'),
      issuedAt: rec.certifiedDate || rec.timestamp || '',
      expirationDate: rec.expirationDate || ''
    });
  } catch (err) {
    console.error('[Certificate Verify Error]:', err);
    return res.status(500).json({ valid: false, error: 'Unable to verify certificate.' });
  }
});

// Internal Scheduled Reminders Endpoint (Cloud Scheduler OIDC / shared secret)
app.post('/api/internal/run-reminders', async (req, res) => {
  try {
    const secretHeader = String(req.headers['x-reminder-secret'] || '');
    const sess = extractAuthenticatedSession(req);
    let authorized = false;

    if (CONFIG.REMINDER_CRON_SECRET && secretHeader) {
      const a = Buffer.from(secretHeader);
      const b = Buffer.from(CONFIG.REMINDER_CRON_SECRET);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) authorized = true;
    }
    if (!authorized && sess) {
      const u = await resolveUserRecord(sess.email, { allowExternal: true, skipTouch: true });
      if (u.role === 'Admin' && !u.disabled) authorized = true;
    }
    if (!authorized) {
      return res.status(403).json({ error: 'Unauthorized reminder trigger.' });
    }

    const summary = await runComplianceReminders('scheduler');
    return res.json({ success: true, ...summary });
  } catch (err) {
    console.error('[Run Reminders Error]:', err);
    return res.status(500).json({ error: 'Failed to execute compliance reminders.' });
  }
});

// Public App-Level Sign-In Page
app.get('/login', async (req, res) => {
  const existingSess = extractAuthenticatedSession(req);
  if (existingSess && !req.query.tab && !req.query.code) {
    try {
      const snap = await col('users').doc(existingSess.email).get();
      const data = snap.exists ? (snap.data() || {}) : {};
      const svOk = existingSess.source !== 'cookie' || Number(data.sessionVersion || 1) === Number(existingSess.sessionVersion || 1);
      if (!data.disabled && svOk) {
        const nextUrl = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//')
          ? req.query.next
          : '/';
        return res.redirect(nextUrl);
      }
      clearSessionCookie(req, res);
    } catch (_) {
      // render login page
    }
  }
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Public Auth Configuration (non-secret metadata)
app.get('/api/auth/config', async (req, res) => {
  const cfg = await getInternalSystemConfig();
  res.json({
    siteName: CONFIG.SITE_NAME,
    organization: CONFIG.ORG_NAME,
    googleClientId: cfg.googleOAuthClientId || null,
    allowedDomains: cfg.allowedDomains
  });
});

// Email + Password Login
app.post('/api/auth/login', async (req, res) => {
  const ip = getClientIp(req);
  try {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const password = String((req.body && req.body.password) || '');
    const rlKey = `login:${ip || 'unknown'}:${email}`;

    if (!(await rateLimiter.check(rlKey))) {
      await writeAuditLog({ actor: email || 'anonymous', action: 'LOGIN_RATE_LIMITED', target: email, status: 'BLOCKED', ip });
      return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' });
    }
    if (!email || !password) {
      return res.status(400).json({ error: 'Work email and password are required.' });
    }

    const cfg = await getInternalSystemConfig();
    const docRef = col('users').doc(email);
    const snap = await docRef.get();
    const userData = snap.exists ? (snap.data() || {}) : null;

    if (userData && userData.disabled) {
      await writeAuditLog({ actor: email, action: 'LOGIN_BLOCKED_DISABLED', target: email, status: 'DENIED', ip });
      return res.status(403).json({ error: 'Your account has been suspended. Please contact an administrator.' });
    }

    let authenticated = false;
    let markMustChange = false;

    if (userData && userData.passwordHash && userData.passwordSalt) {
      authenticated = security.verifySecret(password, userData.passwordSalt, userData.passwordHash);
    } else if (!cfg.disableBootstrapPassword && CONFIG.INITIAL_ADMIN_EMAILS.includes(email) && CONFIG.BOOTSTRAP_ADMIN_PASSWORD) {
      const a = Buffer.from(password);
      const b = Buffer.from(CONFIG.BOOTSTRAP_ADMIN_PASSWORD);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        authenticated = true;
        markMustChange = true;
      }
    }

    if (!authenticated) {
      await writeAuditLog({ actor: email, action: 'LOGIN_FAILED', target: email, status: 'FAILED', ip });
      return res.status(401).json({
        error: 'Invalid email or password. If this is your first login, use Activate Account with an administrator invitation code.'
      });
    }

    await rateLimiter.clear(rlKey);
    const userRecord = await resolveUserRecord(email, { allowExternal: Boolean(userData) });
    if (markMustChange && !userData?.passwordHash) {
      await docRef.set({ mustChangePassword: true }, { merge: true });
      userRecord.mustChangePassword = true;
    }

    setSessionCookie(req, res, email, userRecord.sessionVersion);
    await writeAuditLog({ actor: email, actorRole: userRecord.role, action: 'LOGIN_SUCCESS', target: email, status: 'SUCCESS', ip });
    res.json({ success: true, user: userRecord });
  } catch (err) {
    console.error('[Auth Login Error]:', err);
    res.status(500).json({ error: 'Unable to complete sign-in.' });
  }
});

// First-Time Account Activation via Administrator Invite Code
app.post('/api/auth/activate', async (req, res) => {
  const ip = getClientIp(req);
  try {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const inviteCode = String((req.body && req.body.inviteCode) || '').trim().toUpperCase();
    const password = String((req.body && req.body.password) || '');
    const rlKey = `activate:${ip || 'unknown'}:${email}`;

    if (!(await rateLimiter.check(rlKey))) {
      await writeAuditLog({ actor: email || 'anonymous', action: 'ACTIVATE_RATE_LIMITED', target: email, status: 'BLOCKED', ip });
      return res.status(429).json({ error: 'Too many activation attempts. Please wait and try again.' });
    }
    if (!email || !inviteCode || password.length < 10) {
      return res.status(400).json({ error: 'Email, valid invitation code, and a password of at least 10 characters are required.' });
    }

    const docRef = col('users').doc(email);
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(403).json({ error: 'No pending invitation found for this email. Contact your administrator.' });
    }

    const data = snap.data() || {};
    if (data.disabled) {
      return res.status(403).json({ error: 'This account is suspended. Contact your administrator.' });
    }
    if (!data.inviteCodeHash || !data.inviteCodeSalt) {
      return res.status(403).json({ error: 'No active invitation code for this account. Contact your administrator.' });
    }
    if (data.inviteExpiresAt && Date.now() > Date.parse(data.inviteExpiresAt)) {
      return res.status(403).json({ error: 'Invitation code has expired. Request a new code from your administrator.' });
    }
    if (!security.verifySecret(inviteCode, data.inviteCodeSalt, data.inviteCodeHash)) {
      await writeAuditLog({ actor: email, action: 'ACTIVATE_FAILED', target: email, status: 'FAILED', ip });
      return res.status(401).json({ error: 'Invalid invitation code.' });
    }

    const { salt, hash } = security.hashSecret(password);
    const nextSv = Number(data.sessionVersion || 1) + 1;
    await docRef.set({
      email,
      passwordHash: hash,
      passwordSalt: salt,
      sessionVersion: nextSv,
      mustChangePassword: false,
      inviteCodeHash: null,
      inviteCodeSalt: null,
      inviteExpiresAt: null,
      activatedAt: new Date().toISOString(),
      lastActive: new Date().toISOString()
    }, { merge: true });

    await rateLimiter.clear(rlKey);
    const userRecord = await resolveUserRecord(email, { allowExternal: true });
    setSessionCookie(req, res, email, userRecord.sessionVersion);
    await writeAuditLog({ actor: email, actorRole: userRecord.role, action: 'ACCOUNT_ACTIVATED', target: email, status: 'SUCCESS', ip });
    res.json({ success: true, user: userRecord });
  } catch (err) {
    console.error('[Auth Activate Error]:', err);
    res.status(500).json({ error: 'Unable to activate account.' });
  }
});

// Optional Google Sign-In Verification (dynamically reads Admin-configured Client ID)
app.post('/api/auth/google', async (req, res) => {
  const ip = getClientIp(req);
  try {
    const cfg = await getInternalSystemConfig();
    if (!cfg.googleOAuthClientId) {
      return res.status(400).json({ error: 'Google SSO is not configured for this environment.' });
    }
    const credential = String((req.body && req.body.credential) || '').trim();
    if (!credential) {
      return res.status(400).json({ error: 'Missing Google ID token.' });
    }

    const verifyResp = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!verifyResp.ok) {
      return res.status(401).json({ error: 'Google token verification failed.' });
    }
    const tokenInfo = await verifyResp.json();
    if (tokenInfo.aud !== cfg.googleOAuthClientId || tokenInfo.email_verified !== 'true') {
      return res.status(401).json({ error: 'Invalid Google sign-in token.' });
    }

    const email = String(tokenInfo.email || '').toLowerCase().trim();
    const snap = await col('users').doc(email).get();
    const existing = snap.exists ? (snap.data() || {}) : null;
    if (existing && existing.disabled) {
      await writeAuditLog({ actor: email, action: 'LOGIN_BLOCKED_DISABLED', target: email, status: 'DENIED', ip });
      return res.status(403).json({ error: 'Your account has been suspended. Contact an administrator.' });
    }
    if (!snap.exists && !isAllowedDomainEmail(email, cfg.allowedDomains)) {
      return res.status(403).json({
        error: `Access denied for ${email}. Allowed domains: ${cfg.allowedDomains.join(', ')}.`
      });
    }

    const userRecord = await resolveUserRecord(email, { allowExternal: snap.exists });
    setSessionCookie(req, res, email, userRecord.sessionVersion);
    await writeAuditLog({ actor: email, actorRole: userRecord.role, action: 'LOGIN_GOOGLE_SUCCESS', target: email, status: 'SUCCESS', ip });
    res.json({ success: true, user: userRecord });
  } catch (err) {
    console.error('[Google Auth Error]:', err);
    res.status(500).json({ error: 'Google sign-in failed.' });
  }
});

// Sign Out
app.post('/api/auth/logout', async (req, res) => {
  const sess = extractAuthenticatedSession(req);
  clearSessionCookie(req, res);
  if (sess && sess.email) {
    await writeAuditLog({ actor: sess.email, action: 'LOGOUT', target: sess.email, status: 'SUCCESS', ip: getClientIp(req) });
  }
  res.json({ success: true });
});

// Enforce app-level session authentication + sessionVersion + disabled check
async function requireAuthorizedDomainUser(req, res, next) {
  const isApi = req.path.startsWith('/api/');
  const session = extractAuthenticatedSession(req);

  if (!session || !session.email) {
    if (isApi) return res.status(401).json({ error: 'Authentication required. Please sign in.', loginUrl: '/login' });
    const nextParam = encodeURIComponent(req.originalUrl || '/');
    return res.redirect(`/login?next=${nextParam}`);
  }

  try {
    const email = session.email;
    const cfg = await getInternalSystemConfig();
    const snap = await col('users').doc(email).get();
    const data = snap.exists ? (snap.data() || {}) : null;

    if (!snap.exists && !isAllowedDomainEmail(email, cfg.allowedDomains)) {
      clearSessionCookie(req, res);
      if (isApi) {
        return res.status(403).json({
          error: `Access denied for ${email}. Allowed domains: ${cfg.allowedDomains.join(', ')}.`
        });
      }
      return res.status(403).send(
        `Access denied. Your account must belong to one of the authorized domains (${cfg.allowedDomains.join(', ')}).`
      );
    }

    if (data && data.disabled) {
      clearSessionCookie(req, res);
      if (isApi) return res.status(403).json({ error: 'Your account has been suspended.', loginUrl: '/login' });
      return res.redirect('/login?reason=suspended');
    }

    if (session.source === 'cookie' && data) {
      const currentSv = Number(data.sessionVersion || 1);
      if (Number(session.sessionVersion || 1) !== currentSv) {
        clearSessionCookie(req, res);
        if (isApi) return res.status(401).json({ error: 'Session expired. Please sign in again.', loginUrl: '/login' });
        return res.redirect('/login?reason=session_expired');
      }
    }

    req.authEmail = email;
    req.authUser = await resolveUserRecord(email, { allowExternal: snap.exists });
    req.clientIp = getClientIp(req);
    next();
  } catch (err) {
    console.error('[Auth Resolution Error]:', err);
    if (isApi) return res.status(500).json({ error: 'Unable to verify user authorization.' });
    return res.status(500).send('Unable to verify user authorization.');
  }
}

app.use(requireAuthorizedDomainUser);

// Authenticated User Session Info & Password Update
app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.authUser });
});

app.post('/api/auth/change-password', async (req, res) => {
  try {
    const newPassword = String((req.body && req.body.newPassword) || '');
    if (newPassword.length < 10) {
      return res.status(400).json({ error: 'New password must be at least 10 characters long.' });
    }
    const { salt, hash } = security.hashSecret(newPassword);
    const nextSv = Number(req.authUser.sessionVersion || 1) + 1;
    await col('users').doc(req.authUser.email).set({
      passwordHash: hash,
      passwordSalt: salt,
      sessionVersion: nextSv,
      mustChangePassword: false,
      passwordUpdatedAt: new Date().toISOString()
    }, { merge: true });
    setSessionCookie(req, res, req.authUser.email, nextSv);
    await writeAuditLog({
      actor: req.authUser.email,
      actorRole: req.authUser.role,
      action: 'PASSWORD_CHANGED',
      target: req.authUser.email,
      status: 'SUCCESS',
      ip: req.clientIp
    });
    res.json({ success: true });
  } catch (err) {
    console.error('[Change Password Error]:', err);
    res.status(500).json({ error: 'Unable to update password.' });
  }
});

// ============================================================================
// 5. STATIC ROUTES (/ AND /simulator)
// ============================================================================

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/simulator', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'simulator.html'));
});

// ============================================================================
// 6. SAFE MEDIA UPLOAD (DISK-STREAMED + DIRECT GCS SIGNED URL) & PRIVATE PROXY
// ============================================================================

function readFileHeader(filePath, byteCount = 32) {
  return new Promise((resolve, reject) => {
    fs.open(filePath, 'r', (openErr, fd) => {
      if (openErr) return reject(openErr);
      const buf = Buffer.alloc(byteCount);
      fs.read(fd, buf, 0, byteCount, 0, (readErr, bytesRead) => {
        fs.close(fd, () => {
          if (readErr) return reject(readErr);
          resolve(buf.subarray(0, bytesRead));
        });
      });
    });
  });
}

function safeUnlink(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

// Phase 1.4: Direct-to-GCS V4 Signed Upload URL for large videos & PDFs
app.post('/api/media/upload-url', async (req, res) => {
  try {
    requireAdmin(req.authUser);
    const fileName = String((req.body && req.body.fileName) || '').trim();
    const contentType = String((req.body && req.body.contentType) || '').split(';')[0].trim().toLowerCase();
    const folder = String((req.body && req.body.folder) || 'media').replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileSize = Number((req.body && req.body.fileSize) || 0);

    if (!fileName) return res.status(400).json({ error: 'fileName is required.' });
    if (!security.ALLOWED_UPLOAD_TYPES[contentType]) {
      return res.status(400).json({
        error: `Unsupported file type (${contentType || 'unknown'}). Allowed: MP4, WebM, PNG, JPEG, WebP, PDF.`
      });
    }
    if (fileSize > 500 * 1024 * 1024) {
      return res.status(400).json({ error: 'File exceeds maximum 500 MB upload limit.' });
    }

    const safeName = `${Date.now()}_${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const objectPath = `${folder}/${safeName}`;
    const bucket = storage.bucket(CONFIG.GCS_BUCKET_NAME);
    const blob = bucket.file(objectPath);

    const [uploadUrl] = await blob.getSignedUrl({
      version: 'v4',
      action: 'write',
      expires: Date.now() + 15 * 60 * 1000,
      contentType
    });

    const proxyUrl = `/api/media/${objectPath}`;
    return res.json({
      success: true,
      uploadUrl,
      objectPath,
      fileName: safeName,
      contentType,
      url: proxyUrl,
      previewUrl: proxyUrl,
      downloadUrl: proxyUrl,
      expiresInSeconds: 900
    });
  } catch (err) {
    const status = (err.message || '').startsWith('Unauthorized') ? 403 : 500;
    console.error('[Signed Upload URL Error]:', err);
    return res.status(status).json({ error: err.message || 'Unable to generate upload URL.' });
  }
});

// Phase 1.4: Finalize & magic-byte verify direct GCS upload
app.post('/api/media/complete-upload', async (req, res) => {
  try {
    requireAdmin(req.authUser);
    const rawPath = String((req.body && req.body.objectPath) || '');
    const expectedMime = String((req.body && req.body.contentType) || '').split(';')[0].trim().toLowerCase();
    const objectPath = path.posix.normalize(rawPath).replace(/^\/+/, '');
    if (!objectPath || objectPath.startsWith('..') || objectPath.includes('..')) {
      return res.status(400).json({ error: 'Invalid objectPath.' });
    }

    const file = storage.bucket(CONFIG.GCS_BUCKET_NAME).file(objectPath);
    const [exists] = await file.exists();
    if (!exists) return res.status(404).json({ error: 'Uploaded media not found in storage.' });

    const [headBuf] = await file.download({ start: 0, end: 31 });
    const check = security.validateUploadMagicBytes(headBuf, expectedMime);
    if (!check.ok) {
      await file.delete().catch(() => {});
      await writeAuditLog({
        actor: req.authUser.email,
        actorRole: req.authUser.role,
        action: 'MEDIA_UPLOAD_REJECTED_SIGNATURE',
        target: objectPath,
        status: 'BLOCKED',
        ip: req.clientIp,
        details: { expectedMime, error: check.error }
      });
      return res.status(400).json({ error: check.error });
    }

    await file.setMetadata({
      contentType: check.mimeType,
      cacheControl: 'private, max-age=86400',
      metadata: { uploadedBy: req.authUser.email }
    });

    await writeAuditLog({
      actor: req.authUser.email,
      actorRole: req.authUser.role,
      action: 'MEDIA_UPLOADED',
      target: objectPath,
      status: 'SUCCESS',
      ip: req.clientIp,
      details: { mimeType: check.mimeType, method: 'signed_url' }
    });

    const proxyUrl = `/api/media/${objectPath}`;
    return res.json({
      success: true,
      fileName: path.posix.basename(objectPath),
      objectPath,
      url: proxyUrl,
      previewUrl: proxyUrl,
      downloadUrl: proxyUrl
    });
  } catch (err) {
    const status = (err.message || '').startsWith('Unauthorized') ? 403 : 500;
    console.error('[Complete Upload Error]:', err);
    return res.status(status).json({ error: err.message || 'Unable to verify uploaded media.' });
  }
});

// Fallback disk-streamed multipart upload (small files / legacy callers)
app.post('/api/upload-media', upload.single('file'), async (req, res) => {
  const tempPath = req.file ? req.file.path : null;
  try {
    requireAdmin(req.authUser);

    if (!req.file) {
      return res.status(400).json({ error: 'No media file attached.' });
    }

    const headBuf = await readFileHeader(tempPath, 32);
    const check = security.validateUploadMagicBytes(headBuf, req.file.mimetype);
    if (!check.ok) {
      await writeAuditLog({
        actor: req.authUser.email,
        actorRole: req.authUser.role,
        action: 'MEDIA_UPLOAD_REJECTED_SIGNATURE',
        target: req.file.originalname,
        status: 'BLOCKED',
        ip: req.clientIp,
        details: { claimedMime: req.file.mimetype, error: check.error }
      });
      return res.status(400).json({ error: check.error });
    }

    const folder = (req.body.folder || 'media').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeName = `${Date.now()}_${req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const objectPath = `${folder}/${safeName}`;

    const bucket = storage.bucket(CONFIG.GCS_BUCKET_NAME);
    const blob = bucket.file(objectPath);

    await new Promise((resolve, reject) => {
      const ws = blob.createWriteStream({
        resumable: req.file.size > 5 * 1024 * 1024,
        metadata: {
          contentType: check.mimeType,
          cacheControl: 'private, max-age=86400',
          metadata: { uploadedBy: req.authUser.email }
        }
      });
      fs.createReadStream(tempPath)
        .on('error', reject)
        .pipe(ws)
        .on('error', reject)
        .on('finish', resolve);
    });

    await writeAuditLog({
      actor: req.authUser.email,
      actorRole: req.authUser.role,
      action: 'MEDIA_UPLOADED',
      target: objectPath,
      status: 'SUCCESS',
      ip: req.clientIp,
      details: { mimeType: check.mimeType, size: req.file.size, method: 'multipart_stream' }
    });

    const proxyUrl = `/api/media/${objectPath}`;
    res.json({
      success: true,
      fileName: safeName,
      objectPath,
      url: proxyUrl,
      previewUrl: proxyUrl,
      downloadUrl: proxyUrl
    });
  } catch (err) {
    const status = (err.message || '').startsWith('Unauthorized') ? 403 : 500;
    console.error('[GCS Upload Error]:', err);
    res.status(status).json({ error: err.message || 'Media upload failed.' });
  } finally {
    safeUnlink(tempPath);
  }
});

// Authenticated Private Media Streaming Proxy with Sandbox CSP & nosniff
app.get(/^\/api\/media\/(.+)$/, async (req, res) => {
  try {
    const rawPath = req.params[0] || '';
    const objectPath = path.posix.normalize(rawPath).replace(/^\/+/, '');
    if (!objectPath || objectPath.startsWith('..') || objectPath.includes('..')) {
      return res.status(400).json({ error: 'Invalid media path.' });
    }

    const file = storage.bucket(CONFIG.GCS_BUCKET_NAME).file(objectPath);
    const [exists] = await file.exists();
    if (!exists) {
      return res.status(404).json({ error: 'Media object not found.' });
    }

    const [meta] = await file.getMetadata();
    const totalSize = Number(meta.size || 0);
    const contentType = meta.contentType || 'application/octet-stream';
    const rangeHeader = req.headers.range;

    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Strictly sandbox uploaded content (PDF keeps frame-ancestors 'self' for inline viewer without script execution)
    if (contentType === 'application/pdf') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; object-src 'self'; frame-ancestors 'self'");
    } else {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (rangeHeader && totalSize > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (!match) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        return res.status(416).end();
      }
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
      if (isNaN(start) || isNaN(end) || start > end || start >= totalSize) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', end - start + 1);
      const stream = file.createReadStream({ start, end });
      stream.on('error', err => {
        console.error('[Media Stream Error]:', err);
        if (!res.headersSent) res.status(500).end();
      });
      return stream.pipe(res);
    }

    if (totalSize > 0) res.setHeader('Content-Length', totalSize);
    const stream = file.createReadStream();
    stream.on('error', err => {
      console.error('[Media Stream Error]:', err);
      if (!res.headersSent) res.status(500).end();
    });
    return stream.pipe(res);
  } catch (err) {
    console.error('[GCS Media Proxy Error]:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Unable to stream media.' });
  }
});

// ============================================================================
// 7. SANITIZERS, REMINDERS ENGINE & UNIFIED RPC GATEWAY (/api/rpc)
// ============================================================================

function sanitizeSystemSettingsForRole(fullCfg, user) {
  if (user && user.role === 'Admin') {
    return {
      gcpProjectId: fullCfg.gcpProjectId,
      gcpLocation: fullCfg.gcpLocation,
      cloudRunUrl: fullCfg.cloudRunUrl,
      simulatorUrl: '/simulator',
      gcsBucketName: fullCfg.gcsBucketName,
      canvasBaseUrl: fullCfg.canvasBaseUrl,
      minPassingScore: fullCfg.minPassingScore,
      escalationEmail: fullCfg.escalationEmail,
      vertexModel: fullCfg.vertexModel,
      allowedDomains: fullCfg.allowedDomains || CONFIG.ALLOWED_DOMAINS,
      googleOAuthClientId: fullCfg.googleOAuthClientId || '',
      disableBootstrapPassword: Boolean(fullCfg.disableBootstrapPassword),
      hasBootstrapPasswordEnv: Boolean(CONFIG.BOOTSTRAP_ADMIN_PASSWORD),
      hasGoogleApiKey: Boolean(fullCfg.googleApiKey),
      hasCanvasApiToken: Boolean(fullCfg.canvasApiToken),
      emailProviderStatus: notifications.getEmailProviderStatus()
    };
  }

  return {
    cloudRunUrl: fullCfg.cloudRunUrl,
    simulatorUrl: '/simulator',
    minPassingScore: fullCfg.minPassingScore
  };
}

function sanitizeExamForRole(exam, user) {
  if (user && (user.role === 'Admin' || user.role === 'Manager')) {
    return exam;
  }
  return {
    ...exam,
    questions: (exam.questions || []).map((q, idx) => ({
      id: q.id || `q_${idx}`,
      q: q.q,
      options: q.options || []
    }))
  };
}

async function runComplianceReminders(actor = 'scheduler') {
  const [assignSnap, syncSnap, pathwaysSnap] = await Promise.all([
    col('assignments').get(),
    col('canvas_sync').get(),
    col('pathways').get()
  ]);
  const pathwayMap = {};
  pathwaysSnap.forEach(d => { pathwayMap[d.id] = d.data(); });

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  let overdueSent = 0;
  let expiringSent = 0;

  for (const doc of assignSnap.docs) {
    const a = doc.data() || {};
    if (a.status === 'completed' || !a.dueDate) continue;
    const dueMs = Date.parse(a.dueDate);
    if (!isNaN(dueMs) && dueMs < now) {
      const pwTitle = (pathwayMap[a.pathwayId] && pathwayMap[a.pathwayId].title) || a.pathwayId;
      const r = await notifications.sendEmail({
        to: a.userEmail,
        subject: `Overdue Training Reminder: ${pwTitle}`,
        text: `Your assigned pathway "${pwTitle}" was due on ${a.dueDate}. Please complete it promptly at ${CONFIG.PUBLIC_ORIGIN}.`
      }).catch(() => ({ sent: false }));
      if (r.sent) overdueSent++;
    }
  }

  for (const doc of syncSnap.docs) {
    const r = doc.data() || {};
    if (!r.passed || !r.expirationDate) continue;
    const expMs = Date.parse(r.expirationDate);
    if (isNaN(expMs)) continue;
    const daysLeft = Math.ceil((expMs - now) / dayMs);
    if (daysLeft === 90 || daysLeft === 60 || daysLeft === 30 || daysLeft === 7) {
      const resMail = await notifications.sendEmail({
        to: r.userEmail,
        subject: `Credential Expiring in ${daysLeft} Days — Radiology Management LLC`,
        text: `Your clinical credential (${r.examTitle || r.examId}) expires on ${new Date(expMs).toLocaleDateString()}. Sign in at ${CONFIG.PUBLIC_ORIGIN} to recertify.`
      }).catch(() => ({ sent: false }));
      if (resMail.sent) expiringSent++;
    }
  }

  await writeAuditLog({
    actor,
    actorRole: 'System',
    action: 'REMINDERS_DISPATCHED',
    target: 'compliance_reminders',
    status: 'SUCCESS',
    details: { overdueSent, expiringSent, emailProvider: notifications.getEmailProviderStatus() }
  });
  return { overdueSent, expiringSent, emailProvider: notifications.getEmailProviderStatus() };
}

async function countActiveAdmins() {
  const snap = await col('users').where('role', '==', 'Admin').get();
  let count = 0;
  snap.forEach(d => {
    const data = d.data() || {};
    if (!data.disabled) count++;
  });
  return count;
}

const rpcHandlers = {
  // --- Identity, Roles & Enterprise User Lifecycle ---
  async getUserRole(args, user) {
    return user;
  },

  async getAllUserRoles(args, user) {
    requireAdminOrManager(user);
    const snap = await col('users').get();
    const map = {};
    snap.forEach(doc => {
      const d = doc.data() || {};
      if (!isUserInManagerScope(user, d) && doc.id !== user.email) return;
      map[doc.id] = {
        role: d.role || 'End User',
        createdDate: d.createdDate || 'N/A',
        lastActive: d.lastActive || 'N/A',
        hasPassword: Boolean(d.passwordHash && d.passwordSalt),
        hasPendingInvite: Boolean(d.inviteCodeHash && d.inviteExpiresAt && Date.now() < Date.parse(d.inviteExpiresAt)),
        disabled: Boolean(d.disabled),
        sessionVersion: Number(d.sessionVersion || 1),
        facility: d.facility || '',
        department: d.department || '',
        managedFacilities: Array.isArray(d.managedFacilities) ? d.managedFacilities : [],
        managedDepartments: Array.isArray(d.managedDepartments) ? d.managedDepartments : []
      };
    });
    return map;
  },

  async updateUserRole(args, user, reqMeta) {
    requireAdmin(user);
    const [targetEmail, newRole, profileMeta] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) throw new Error('Valid user email is required.');
    if (!VALID_ROLES.includes(newRole)) throw new Error(`Invalid role: ${newRole}`);
    if (clean === user.email && newRole !== 'Admin') {
      throw new Error('Cannot demote your own active Admin account.');
    }

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    const existing = snap.exists ? (snap.data() || {}) : {};
    const meta = profileMeta && typeof profileMeta === 'object' ? profileMeta : {};

    const updatePayload = {
      ...existing,
      email: clean,
      role: newRole,
      createdDate: existing.createdDate || new Date().toLocaleDateString(),
      facility: meta.facility !== undefined ? String(meta.facility || '').trim() : (existing.facility || ''),
      department: meta.department !== undefined ? String(meta.department || '').trim() : (existing.department || ''),
      managedFacilities: Array.isArray(meta.managedFacilities)
        ? meta.managedFacilities.map(s => String(s).trim()).filter(Boolean)
        : (existing.managedFacilities || []),
      managedDepartments: Array.isArray(meta.managedDepartments)
        ? meta.managedDepartments.map(s => String(s).trim()).filter(Boolean)
        : (existing.managedDepartments || []),
      lastModifiedBy: user.email,
      lastModifiedAt: new Date().toISOString()
    };

    await docRef.set(updatePayload, { merge: true });
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'USER_ROLE_UPDATED',
      target: clean,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { previousRole: existing.role || null, newRole, facility: updatePayload.facility, department: updatePayload.department }
    });
    return { success: true, email: clean, role: newRole };
  },

  async setUserPassword(args, user, reqMeta) {
    requireAdmin(user);
    const [targetEmail, newPassword] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    const pwd = String(newPassword || '');
    if (!clean || !clean.includes('@')) throw new Error('Valid user email is required.');
    if (pwd.length < 10) throw new Error('Password must be at least 10 characters long.');

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    const existing = snap.exists ? (snap.data() || {}) : {};
    const { salt, hash } = security.hashSecret(pwd);
    const nextSv = Number(existing.sessionVersion || 1) + 1;

    await docRef.set({
      email: clean,
      role: existing.role || 'End User',
      createdDate: existing.createdDate || new Date().toLocaleDateString(),
      passwordHash: hash,
      passwordSalt: salt,
      sessionVersion: nextSv,
      mustChangePassword: false,
      inviteCodeHash: null,
      inviteCodeSalt: null,
      inviteExpiresAt: null,
      passwordUpdatedAt: new Date().toISOString(),
      lastModifiedBy: user.email
    }, { merge: true });

    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'USER_PASSWORD_RESET',
      target: clean,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip
    });
    return { success: true, email: clean };
  },

  async generateUserInvite(args, user, reqMeta) {
    requireAdmin(user);
    const [targetEmail, role, sendEmailFlag, facility, department] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    const assignedRole = VALID_ROLES.includes(role) ? role : 'End User';
    if (!clean || !clean.includes('@')) throw new Error('Valid user email is required.');

    const rawCode = `RAD-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const { salt, hash } = security.hashSecret(rawCode);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    const existing = snap.exists ? (snap.data() || {}) : {};
    await docRef.set({
      email: clean,
      role: existing.role || assignedRole,
      createdDate: existing.createdDate || new Date().toLocaleDateString(),
      facility: facility !== undefined ? String(facility || '').trim() : (existing.facility || ''),
      department: department !== undefined ? String(department || '').trim() : (existing.department || ''),
      disabled: false,
      sessionVersion: Number(existing.sessionVersion || 1),
      inviteCodeHash: hash,
      inviteCodeSalt: salt,
      inviteExpiresAt: expiresAt,
      invitedBy: user.email,
      invitedAt: new Date().toISOString()
    }, { merge: true });

    const activationUrl = `${CONFIG.PUBLIC_ORIGIN}/login?tab=activate&email=${encodeURIComponent(clean)}&code=${encodeURIComponent(rawCode)}`;
    let emailResult = { sent: false, reason: 'Email dispatch not requested.' };
    if (sendEmailFlag) {
      emailResult = await notifications.sendInviteEmail(clean, rawCode, activationUrl).catch(e => ({ sent: false, reason: e.message }));
    }

    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'USER_INVITE_GENERATED',
      target: clean,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { role: existing.role || assignedRole, emailSent: Boolean(emailResult.sent) }
    });

    return { success: true, email: clean, inviteCode: rawCode, expiresAt, activationUrl, emailResult };
  },

  async setUserStatus(args, user, reqMeta) {
    requireAdmin(user);
    const [targetEmail, disabled] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    const shouldDisable = Boolean(disabled);
    if (!clean || !clean.includes('@')) throw new Error('Valid user email is required.');
    if (clean === user.email && shouldDisable) throw new Error('Cannot suspend your own active Admin account.');

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    if (!snap.exists) throw new Error('User account not found.');
    const existing = snap.data() || {};

    if (shouldDisable && existing.role === 'Admin' && !existing.disabled) {
      const activeAdmins = await countActiveAdmins();
      if (activeAdmins <= 1) throw new Error('Cannot suspend the last remaining active Admin account.');
    }

    const nextSv = Number(existing.sessionVersion || 1) + 1;
    await docRef.set({
      disabled: shouldDisable,
      sessionVersion: nextSv,
      statusUpdatedBy: user.email,
      statusUpdatedAt: new Date().toISOString()
    }, { merge: true });

    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: shouldDisable ? 'USER_SUSPENDED' : 'USER_REACTIVATED',
      target: clean,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip
    });
    return { success: true, email: clean, disabled: shouldDisable };
  },

  async forceSignOutUser(args, user, reqMeta) {
    requireAdmin(user);
    const [targetEmail] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    if (!clean) throw new Error('Valid user email is required.');
    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    if (!snap.exists) throw new Error('User account not found.');
    const existing = snap.data() || {};
    const nextSv = Number(existing.sessionVersion || 1) + 1;
    await docRef.set({ sessionVersion: nextSv, lastForcedSignOutBy: user.email, lastForcedSignOutAt: new Date().toISOString() }, { merge: true });
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'USER_FORCED_SIGNOUT',
      target: clean,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip
    });
    return { success: true, email: clean, sessionVersion: nextSv };
  },

  async deleteUserAccount(args, user, reqMeta) {
    requireAdmin(user);
    const [targetEmail] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    if (!clean) throw new Error('Valid user email is required.');
    if (clean === user.email) throw new Error('Cannot delete your own active Admin account.');

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    if (!snap.exists) throw new Error('User account not found.');
    const existing = snap.data() || {};

    if (existing.role === 'Admin' && !existing.disabled) {
      const activeAdmins = await countActiveAdmins();
      if (activeAdmins <= 1) throw new Error('Cannot delete the last remaining active Admin account.');
    }

    await docRef.delete();
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'USER_DELETED',
      target: clean,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { previousRole: existing.role || 'End User' }
    });
    return { success: true, email: clean };
  },

  async bulkImportUsersCsv(args, user, reqMeta) {
    requireAdmin(user);
    const [rows, sendEmails] = args;
    if (!Array.isArray(rows) || !rows.length) throw new Error('No user rows supplied for import.');

    let imported = 0;
    let updated = 0;
    const skipped = [];
    const invites = [];

    for (const row of rows) {
      const clean = String((row && row.email) || '').trim().toLowerCase();
      if (!clean || !clean.includes('@')) {
        skipped.push(String((row && row.email) || '(blank)'));
        continue;
      }
      const assignedRole = VALID_ROLES.includes(row.role) ? row.role : 'End User';
      const facility = String(row.facility || '').trim();
      const department = String(row.department || '').trim();
      const docRef = col('users').doc(clean);
      const snap = await docRef.get();
      const existing = snap.exists ? (snap.data() || {}) : null;

      if (row.generateInvite) {
        const inv = await rpcHandlers.generateUserInvite([clean, assignedRole, Boolean(sendEmails), facility, department], user, reqMeta);
        invites.push({ email: clean, inviteCode: inv.inviteCode, activationUrl: inv.activationUrl });
      } else {
        await docRef.set({
          email: clean,
          role: assignedRole,
          facility,
          department,
          disabled: existing ? Boolean(existing.disabled) : false,
          sessionVersion: existing ? Number(existing.sessionVersion || 1) : 1,
          createdDate: (existing && existing.createdDate) || new Date().toLocaleDateString(),
          lastModifiedBy: user.email,
          lastModifiedAt: new Date().toISOString()
        }, { merge: true });
      }
      if (existing) updated++;
      else imported++;
    }

    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'USERS_BULK_IMPORTED',
      target: `${rows.length} rows`,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { imported, updated, skippedCount: skipped.length, invitesGenerated: invites.length }
    });
    return { success: true, imported, updated, skipped, invites };
  },

  async toggleUserSectionCompletion(args, user) {
    const [sectionKey] = args;
    if (!sectionKey || typeof sectionKey !== 'string') throw new Error('Section key required.');
    const docRef = col('users').doc(user.email);
    const list = Array.isArray(user.completedSections) ? [...user.completedSections] : [];
    const idx = list.indexOf(sectionKey);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(sectionKey);
    await docRef.set({ completedSections: list }, { merge: true });
    return list;
  },

  // --- UI Text & System Settings ---
  async getUiTextConfig() {
    const defaults = getDefaultUiText();
    const snap = await col('settings').doc('ui_text').get();
    if (snap.exists && snap.data().labels) {
      const data = snap.data();
      if (Number(data.brandVersion || 0) >= CONFIG.BRAND_VERSION) {
        return { ...defaults, ...data.labels };
      }
      const upgraded = {
        ...defaults,
        ...data.labels,
        brand_title: defaults.brand_title,
        brand_suffix: defaults.brand_suffix,
        brand_badge: defaults.brand_badge,
        brand_subtitle: defaults.brand_subtitle,
        hdr_dash_title: defaults.hdr_dash_title
      };
      await col('settings').doc('ui_text').set({
        labels: upgraded,
        brandVersion: CONFIG.BRAND_VERSION,
        updatedAt: new Date().toISOString()
      }, { merge: true });
      return upgraded;
    }
    await col('settings').doc('ui_text').set({
      labels: defaults,
      brandVersion: CONFIG.BRAND_VERSION,
      updatedAt: new Date().toISOString()
    });
    return defaults;
  },

  async saveUiTextConfig(args, user, reqMeta) {
    requireAdmin(user);
    const [newLabels] = args;
    const current = await rpcHandlers.getUiTextConfig();
    const merged = { ...current, ...(newLabels || {}) };
    await col('settings').doc('ui_text').set({
      labels: merged,
      brandVersion: CONFIG.BRAND_VERSION,
      updatedAt: new Date().toISOString(),
      updatedBy: user.email
    });
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'UI_TEXT_UPDATED', target: 'settings/ui_text', status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return merged;
  },

  async getSystemSettings(args, user) {
    const fullCfg = await getInternalSystemConfig();
    return sanitizeSystemSettingsForRole(fullCfg, user);
  },

  async saveSystemSettings(args, user, reqMeta) {
    requireAdmin(user);
    const [newSettings] = args;
    const incoming = newSettings || {};
    const current = await getInternalSystemConfig();

    let nextDomains = current.allowedDomains;
    if (incoming.allowedDomains !== undefined) {
      const rawList = Array.isArray(incoming.allowedDomains)
        ? incoming.allowedDomains
        : String(incoming.allowedDomains || '').split(',');
      const cleaned = rawList.map(d => String(d).trim().toLowerCase()).filter(Boolean);
      if (cleaned.length) nextDomains = cleaned;
    }

    // Never persist plaintext API keys into Firestore (Phase 1.4 secret hygiene)
    const toPersist = {
      gcpProjectId: incoming.gcpProjectId || current.gcpProjectId,
      gcpLocation: incoming.gcpLocation || current.gcpLocation,
      cloudRunUrl: incoming.cloudRunUrl !== undefined ? String(incoming.cloudRunUrl).trim() : current.cloudRunUrl,
      gcsBucketName: incoming.gcsBucketName || current.gcsBucketName,
      canvasBaseUrl: incoming.canvasBaseUrl !== undefined ? String(incoming.canvasBaseUrl).trim() : current.canvasBaseUrl,
      minPassingScore: Number(incoming.minPassingScore) || current.minPassingScore,
      escalationEmail: incoming.escalationEmail !== undefined ? String(incoming.escalationEmail).trim() : current.escalationEmail,
      vertexModel: incoming.vertexModel || current.vertexModel,
      allowedDomains: nextDomains,
      googleOAuthClientId: incoming.googleOAuthClientId !== undefined
        ? String(incoming.googleOAuthClientId).trim()
        : current.googleOAuthClientId,
      disableBootstrapPassword: incoming.disableBootstrapPassword !== undefined
        ? Boolean(incoming.disableBootstrapPassword)
        : Boolean(current.disableBootstrapPassword),
      simulatorUrl: '/simulator',
      googleApiKey: null,
      canvasApiToken: null,
      updatedAt: new Date().toISOString(),
      updatedBy: user.email
    };

    await col('settings').doc('system_config').set(toPersist, { merge: true });
    invalidateSystemConfigCache();
    const updatedCfg = await getInternalSystemConfig();

    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'SYSTEM_SETTINGS_UPDATED',
      target: 'settings/system_config',
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: {
        allowedDomains: updatedCfg.allowedDomains,
        disableBootstrapPassword: updatedCfg.disableBootstrapPassword,
        vertexModel: updatedCfg.vertexModel
      }
    });
    return sanitizeSystemSettingsForRole(updatedCfg, user);
  },

  async getSimulatorUrl() {
    return '/simulator';
  },

  async getSimulatorSettings(args, user) {
    return rpcHandlers.getSystemSettings(args, user);
  },

  async saveSimulatorSettings(args, user, reqMeta) {
    return rpcHandlers.saveSystemSettings(args, user, reqMeta);
  },

  // --- Knowledge Taxonomy, Full-Text Search & SOP Versioning ---
  async getKnowledgeTree() {
    const snap = await col('taxonomy').doc('knowledge_tree').get();
    if (snap.exists && snap.data().tree) return snap.data().tree;
    const defaultTree = getDefaultTaxonomy();
    await col('taxonomy').doc('knowledge_tree').set({ tree: defaultTree, updatedAt: new Date().toISOString() });
    return defaultTree;
  },

  async saveKnowledgeTree(args, user, reqMeta) {
    requireAdmin(user);
    const [treeData] = args;
    if (!treeData || typeof treeData !== 'object') throw new Error('Invalid taxonomy payload.');
    if (!Array.isArray(treeData._domainOrder)) {
      treeData._domainOrder = Object.keys(treeData).filter(k => k !== '_domainOrder');
    }
    await col('taxonomy').doc('knowledge_tree').set({
      tree: treeData,
      updatedAt: new Date().toISOString(),
      updatedBy: user.email
    });
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'TAXONOMY_UPDATED', target: 'taxonomy/knowledge_tree', status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return treeData;
  },

  async getHubData(args) {
    const [sectionKey] = args;
    if (!sectionKey || typeof sectionKey !== 'string') return null;
    const docId = encodeSectionDocId(sectionKey);
    const snap = await col('sections').doc(docId).get();
    if (snap.exists) return snap.data();
    return generateDefaultSectionData(sectionKey);
  },

  async saveFullSectionData(args, user, reqMeta) {
    requireAdmin(user);
    const [sectionKey, fullData] = args;
    if (!sectionKey || typeof sectionKey !== 'string') throw new Error('Section key required.');
    const docId = encodeSectionDocId(sectionKey);
    const existingSnap = await col('sections').doc(docId).get();
    const existing = existingSnap.exists ? (existingSnap.data() || {}) : {};
    const incoming = fullData || {};

    const nowIso = new Date().toISOString();
    const prevVer = String(existing.version || '1.0');
    const bumpVer = (v) => {
      const parts = v.split('.').map(n => parseInt(n, 10));
      if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        return `${parts[0]}.${parts[1] + 1}`;
      }
      return '1.1';
    };
    const nextVersion = incoming.version && incoming.version !== prevVer
      ? String(incoming.version).trim()
      : (existingSnap.exists ? bumpVer(prevVer) : '1.0');
    const reviewCycleDays = Math.max(30, Number(incoming.reviewCycleDays || existing.reviewCycleDays || 365));
    const nextReviewDate = incoming.nextReviewDate || new Date(Date.now() + reviewCycleDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const prevRevisions = Array.isArray(existing.revisions) ? existing.revisions : [];
    const revisions = [
      {
        version: nextVersion,
        updatedAt: nowIso,
        updatedBy: user.email,
        note: String(incoming.revisionNote || 'SOP content updated').slice(0, 200)
      },
      ...prevRevisions
    ].slice(0, 20);

    const payload = {
      ...incoming,
      _sectionKey: sectionKey,
      version: nextVersion,
      reviewCycleDays,
      lastReviewedAt: nowIso,
      nextReviewDate,
      approvedBy: incoming.approvedBy || user.email,
      revisions,
      lastUpdated: nowIso,
      updatedBy: user.email
    };
    delete payload.revisionNote;

    await col('sections').doc(docId).set(payload);
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'SOP_UPDATED',
      target: sectionKey,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { version: nextVersion, nextReviewDate }
    });
    return { success: true, version: nextVersion, nextReviewDate };
  },

  async searchKnowledgeBase(args) {
    const [rawQuery] = args;
    const q = String(rawQuery || '').trim().toLowerCase();
    if (q.length < 2) return [];

    const [tree, sectionsSnap] = await Promise.all([
      rpcHandlers.getKnowledgeTree(),
      col('sections').get()
    ]);

    const sectionDomainMap = {};
    const domainOrder = tree._domainOrder || Object.keys(tree).filter(k => k !== '_domainOrder');
    domainOrder.forEach(dom => {
      const node = tree[dom];
      if (Array.isArray(node)) {
        node.forEach(sec => { sectionDomainMap[sec] = dom; });
      } else if (node && typeof node === 'object') {
        Object.keys(node).forEach(sub => {
          (node[sub] || []).forEach(sec => { sectionDomainMap[sec] = `${dom} › ${sub}`; });
        });
      }
    });

    const results = [];
    const matchedKeys = new Set();

    const makeSnippet = (text, needle) => {
      const str = String(text || '').replace(/\s+/g, ' ').trim();
      const idx = str.toLowerCase().indexOf(needle);
      if (idx < 0) return str.slice(0, 140);
      const start = Math.max(0, idx - 45);
      const end = Math.min(str.length, idx + needle.length + 85);
      return (start > 0 ? '…' : '') + str.slice(start, end) + (end < str.length ? '…' : '');
    };

    sectionsSnap.forEach(doc => {
      const d = doc.data() || {};
      const key = d._sectionKey || doc.id.replace(/%2F/g, '/').replace(/%25/g, '%');
      let score = 0;
      let matchType = '';
      let snippet = '';

      if (String(d.title || key).toLowerCase().includes(q)) {
        score += 100;
        matchType = 'Section Title';
        snippet = d.highlights || d.title || key;
      }
      if (String(d.highlights || '').toLowerCase().includes(q)) {
        score += 60;
        if (!matchType) { matchType = 'Clinical Highlights'; snippet = makeSnippet(d.highlights, q); }
      }
      for (const ts of (d.textSections || [])) {
        if (String(ts.title || '').toLowerCase().includes(q) || String(ts.content || '').toLowerCase().includes(q)) {
          score += 50;
          if (!matchType) { matchType = `Guideline: ${ts.title || 'SOP'}`; snippet = makeSnippet(`${ts.title || ''} — ${ts.content || ''}`, q); }
          break;
        }
      }
      for (const v of (d.videos || [])) {
        if (String(v.title || '').toLowerCase().includes(q) || String(v.script || '').toLowerCase().includes(q)) {
          score += 45;
          if (!matchType) { matchType = `Video: ${v.title || 'Walkthrough'}`; snippet = makeSnippet(v.script || v.title, q); }
          break;
        }
      }
      for (const docItem of (d.documents || [])) {
        if (String(docItem.title || '').toLowerCase().includes(q) || String(docItem.desc || '').toLowerCase().includes(q)) {
          score += 40;
          if (!matchType) { matchType = `Document: ${docItem.title}`; snippet = makeSnippet(docItem.desc || docItem.title, q); }
          break;
        }
      }

      if (score > 0) {
        matchedKeys.add(key);
        results.push({
          sectionKey: key,
          title: d.title || key,
          domain: sectionDomainMap[key] || d.breadcrumb || 'Clinical SOP',
          version: d.version || '1.0',
          matchType,
          snippet: String(snippet || '').slice(0, 180),
          score
        });
      }
    });

    // Also include taxonomy entries whose sections haven't been customized yet
    Object.keys(sectionDomainMap).forEach(secKey => {
      if (matchedKeys.has(secKey)) return;
      if (secKey.toLowerCase().includes(q) || sectionDomainMap[secKey].toLowerCase().includes(q)) {
        results.push({
          sectionKey: secKey,
          title: secKey,
          domain: sectionDomainMap[secKey],
          version: '1.0',
          matchType: 'Taxonomy Match',
          snippet: `Open ${secKey} clinical documentation and video guides.`,
          score: 35
        });
      }
    });

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, 25);
  },

  // --- Pathways & Assignments ---
  async getTrainingPathways() {
    const snap = await col('pathways').get();
    if (!snap.empty) return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const seed = getDefaultPathways();
    for (const p of seed) await col('pathways').doc(p.id).set(p);
    return seed;
  },

  async saveTrainingPathway(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [pathway] = args;
    const id = pathway.id || `pw_${Date.now()}`;
    pathway.id = id;
    pathway.lastUpdated = new Date().toISOString();
    await col('pathways').doc(id).set(pathway);
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'PATHWAY_SAVED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip, details: { title: pathway.title } });
    return rpcHandlers.getTrainingPathways();
  },

  async deleteTrainingPathway(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [pwId] = args;
    await col('pathways').doc(pwId).delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'PATHWAY_DELETED', target: pwId, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.getTrainingPathways();
  },

  async bulkAssignPathway(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [emailList, pathwayId, dueDate, sendEmails] = args;
    if (!Array.isArray(emailList) || !pathwayId) throw new Error('Email list and pathway ID required.');

    const [cfg, existingSnap, usersSnap, pwSnap] = await Promise.all([
      getInternalSystemConfig(),
      col('assignments').where('pathwayId', '==', pathwayId).get(),
      col('users').get(),
      col('pathways').doc(pathwayId).get()
    ]);

    const registeredUsers = new Set(usersSnap.docs.map(d => d.id.toLowerCase()));
    const existingEmails = new Set(existingSnap.docs.map(d => String(d.data().userEmail || '').toLowerCase()));
    const pathwayTitle = (pwSnap.exists && pwSnap.data().title) || pathwayId;
    const cleanDue = dueDate ? String(dueDate).trim() : '';

    let count = 0;
    const rejected = [];
    for (const raw of emailList) {
      const email = String(raw || '').trim().toLowerCase();
      if (!email) continue;
      // Phase 1.5 fix: Allow either authorized domain OR explicitly registered users
      if (!isAllowedDomainEmail(email, cfg.allowedDomains) && !registeredUsers.has(email)) {
        rejected.push(email);
        continue;
      }
      if (!existingEmails.has(email)) {
        await col('assignments').add({
          userEmail: email,
          pathwayId,
          assignedBy: user.email,
          assignedDate: new Date().toLocaleDateString(),
          assignedAt: new Date().toISOString(),
          dueDate: cleanDue || null,
          status: 'in_progress'
        });
        existingEmails.add(email);
        count++;
        if (sendEmails) {
          await notifications.sendAssignmentEmail(email, pathwayTitle, cleanDue).catch(() => {});
        }
      }
    }
    if (rejected.length && count === 0) {
      throw new Error(`Rejected non-authorized email(s) (add user in User Roles first): ${rejected.join(', ')}`);
    }
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'PATHWAY_ASSIGNED',
      target: pathwayId,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { count, dueDate: cleanDue || null, rejectedCount: rejected.length }
    });
    return { success: true, count, rejected };
  },

  async deleteAssignment(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [assignmentId] = args;
    if (!assignmentId) throw new Error('Assignment ID required.');
    await col('assignments').doc(assignmentId).delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'ASSIGNMENT_DELETED', target: assignmentId, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return { success: true, id: assignmentId };
  },

  async bulkReassignPathway(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [emailList, pathwayId, dueDate] = args;
    if (!Array.isArray(emailList) || !pathwayId) throw new Error('Email list and pathway ID required.');

    const existingSnap = await col('assignments').where('pathwayId', '==', pathwayId).get();
    const byEmail = {};
    existingSnap.forEach(doc => {
      byEmail[String(doc.data().userEmail || '').toLowerCase()] = doc.ref;
    });

    let count = 0;
    const cleanDue = dueDate ? String(dueDate).trim() : '';
    for (const raw of emailList) {
      const email = String(raw || '').trim().toLowerCase();
      if (!email || !email.includes('@')) continue;
      if (byEmail[email]) {
        await byEmail[email].set({
          status: 'in_progress',
          reassignedBy: user.email,
          assignedDate: new Date().toLocaleDateString(),
          assignedAt: new Date().toISOString(),
          dueDate: cleanDue || null,
          completedDate: null
        }, { merge: true });
      } else {
        await col('assignments').add({
          userEmail: email,
          pathwayId,
          assignedBy: user.email,
          assignedDate: new Date().toLocaleDateString(),
          assignedAt: new Date().toISOString(),
          dueDate: cleanDue || null,
          status: 'in_progress'
        });
      }
      count++;
    }
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'PATHWAY_REASSIGNED',
      target: pathwayId,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { count, dueDate: cleanDue || null }
    });
    return { success: true, count };
  },

  // --- Exams, Enhanced Assessment Engine & Accreditation ---
  async getExams(args, user) {
    const snap = await col('exams').get();
    let list;
    if (!snap.empty) {
      list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } else {
      list = getDefaultExams();
      for (const e of list) await col('exams').doc(e.id).set(e);
    }
    return list.map(ex => sanitizeExamForRole(ex, user));
  },

  async saveExam(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [examData] = args;
    const id = examData.id || `exam_${Date.now()}`;
    examData.id = id;
    examData.passingScore = Number(examData.passingScore) || CONFIG.DEFAULT_PASSING_SCORE;
    examData.timeLimitMinutes = Math.max(0, Number(examData.timeLimitMinutes || 0));
    examData.maxAttempts = Math.max(0, Number(examData.maxAttempts || 0));
    examData.cooldownHours = Math.max(0, Number(examData.cooldownHours || 0));
    examData.shuffleQuestions = Boolean(examData.shuffleQuestions);
    examData.shuffleOptions = Boolean(examData.shuffleOptions);
    examData.lastUpdated = new Date().toISOString();
    await col('exams').doc(id).set(examData);
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'EXAM_SAVED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip, details: { title: examData.title } });
    return rpcHandlers.getExams([], user);
  },

  async deleteExam(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [examId] = args;
    await col('exams').doc(examId).delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'EXAM_DELETED', target: examId, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.getExams([], user);
  },

  async getUserAssignedExams(args, user) {
    const [assignSnap, pathways, exams, resultsSnap] = await Promise.all([
      col('assignments').where('userEmail', '==', user.email).get(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user),
      col('canvas_sync').where('userEmail', '==', user.email).get()
    ]);

    const results = resultsSnap.docs
      .map(d => d.data())
      .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
    const passedPathwayIds = results.filter(r => r.passed).map(r => r.pathwayId);
    const list = [];

    assignSnap.forEach(doc => {
      const a = { id: doc.id, ...doc.data() };
      const pw = pathways.find(p => p.id === a.pathwayId);
      if (!pw) return;

      const missing = (pw.prerequisites || []).filter(pid => !passedPathwayIds.includes(pid));
      const unlocked = missing.length === 0;
      const matched = exams.filter(e => e.pathwayId === pw.id || e.id === pw.examId);

      matched.forEach(exam => {
        const examAttempts = results.filter(r => r.examId === exam.id || r.pathwayId === pw.id);
        const passedAttempt = examAttempts.find(r => r.passed);
        const latestAttempt = passedAttempt || examAttempts[0] || null;
        const maxAttempts = Number(exam.maxAttempts || 0);
        const attemptsExhausted = Boolean(maxAttempts > 0 && !passedAttempt && examAttempts.length >= maxAttempts);
        let cooldownUntil = null;
        if (Number(exam.cooldownHours || 0) > 0 && !passedAttempt && examAttempts[0] && examAttempts[0].timestamp) {
          const nextAllowed = Date.parse(examAttempts[0].timestamp) + Number(exam.cooldownHours) * 3600 * 1000;
          if (nextAllowed > Date.now()) cooldownUntil = new Date(nextAllowed).toISOString();
        }
        list.push({
          exam,
          pathway: pw,
          assignment: a,
          attemptCount: examAttempts.length,
          attemptsExhausted,
          cooldownUntil,
          latestScore: latestAttempt ? latestAttempt.score : null,
          certificateId: passedAttempt ? (passedAttempt.certificateId || null) : null,
          passed: latestAttempt ? Boolean(latestAttempt.passed) : false,
          unlocked,
          missingPrerequisites: missing,
          status: !unlocked
            ? 'Locked by Prerequisite'
            : (passedAttempt ? 'Passed' : (attemptsExhausted ? 'Max Attempts Reached' : (latestAttempt ? 'Retake Required' : 'Pending')))
        });
      });
    });

    return list;
  },

  async submitExamResult(args, user, reqMeta) {
    const [pathwayId, examId, selectedAnswers, meta] = args;
    if (!examId) throw new Error('Exam ID is required.');
    if (!Array.isArray(selectedAnswers)) throw new Error('Submitted answers must be an array.');

    const examSnap = await col('exams').doc(examId).get();
    let exam = examSnap.exists ? { id: examSnap.id, ...examSnap.data() } : null;
    if (!exam) exam = getDefaultExams().find(e => e.id === examId) || null;
    if (!exam) throw new Error('Assessment not found.');

    const resolvedPathwayId = pathwayId || exam.pathwayId || '';
    const isPrivileged = user.role === 'Admin' || user.role === 'Manager';

    // Phase 1.2: Enforce server-side assignment & prerequisite verification
    const [assignSnap, priorResultsSnap, pathways] = await Promise.all([
      col('assignments').where('userEmail', '==', user.email).get(),
      col('canvas_sync').where('userEmail', '==', user.email).get(),
      rpcHandlers.getTrainingPathways()
    ]);

    const userAssignments = assignSnap.docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));
    const priorResults = priorResultsSnap.docs
      .map(d => d.data())
      .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

    if (!isPrivileged && resolvedPathwayId) {
      const hasAssign = userAssignments.some(a => a.pathwayId === resolvedPathwayId);
      if (!hasAssign) {
        throw new Error('Unauthorized: You are not assigned to this assessment pathway.');
      }
      const pw = pathways.find(p => p.id === resolvedPathwayId);
      if (pw && Array.isArray(pw.prerequisites) && pw.prerequisites.length) {
        const passedIds = new Set(priorResults.filter(r => r.passed).map(r => r.pathwayId));
        const missing = pw.prerequisites.filter(pid => !passedIds.has(pid));
        if (missing.length) {
          throw new Error('Prerequisite training pathway(s) must be completed before taking this exam.');
        }
      }
    }

    // Phase 3.4: Max attempts & retake cooldown enforcement
    const priorExamAttempts = priorResults.filter(r => r.examId === exam.id);
    if (!isPrivileged && Number(exam.maxAttempts || 0) > 0 && priorExamAttempts.length >= Number(exam.maxAttempts)) {
      throw new Error(`Maximum assessment attempts (${exam.maxAttempts}) reached. Contact your manager for reassignment.`);
    }
    if (!isPrivileged && Number(exam.cooldownHours || 0) > 0 && priorExamAttempts[0] && priorExamAttempts[0].timestamp) {
      const lastMs = Date.parse(priorExamAttempts[0].timestamp);
      const waitUntil = lastMs + Number(exam.cooldownHours) * 3600 * 1000;
      if (Date.now() < waitUntil) {
        throw new Error(`Retake cooldown active. Next attempt available after ${new Date(waitUntil).toLocaleString()}.`);
      }
    }

    const questions = Array.isArray(exam.questions) ? exam.questions : [];
    if (!questions.length || selectedAnswers.length !== questions.length) {
      throw new Error('Please answer all questions before submitting.');
    }

    // Support shuffled question order and shuffled option mappings while staying backward-compatible
    const qOrder = (meta && Array.isArray(meta.questionOrder) && meta.questionOrder.length === questions.length)
      ? meta.questionOrder.map(n => parseInt(n, 10))
      : questions.map((_, i) => i);
    const optionMaps = (meta && Array.isArray(meta.optionMaps) && meta.optionMaps.length === questions.length)
      ? meta.optionMaps
      : null;

    let correctCount = 0;
    const missedQuestions = [];

    for (let displayIdx = 0; displayIdx < questions.length; displayIdx++) {
      const origQIdx = qOrder[displayIdx];
      const qObj = questions[origQIdx];
      if (!qObj) throw new Error('Invalid question mapping.');
      const displayAnsIdx = parseInt(selectedAnswers[displayIdx], 10);
      const optLen = (qObj.options || []).length;
      if (isNaN(displayAnsIdx) || displayAnsIdx < 0 || displayAnsIdx >= optLen) {
        throw new Error('Please answer all questions before submitting.');
      }
      const origAnsIdx = (optionMaps && Array.isArray(optionMaps[displayIdx]))
        ? parseInt(optionMaps[displayIdx][displayAnsIdx], 10)
        : displayAnsIdx;

      if (origAnsIdx === Number(qObj.correct)) {
        correctCount++;
      } else {
        missedQuestions.push({
          questionIndex: origQIdx,
          questionPrompt: String(qObj.q || '').slice(0, 180),
          remediationSection: qObj.remediationSection || null
        });
      }
    }

    const cfg = await getInternalSystemConfig();
    const passingThreshold = Number(exam.passingScore) || cfg.minPassingScore || CONFIG.DEFAULT_PASSING_SCORE;
    const score = Math.round((correctCount / questions.length) * 100);
    const passed = score >= passingThreshold;

    const nowIso = new Date().toISOString();
    const expDate = new Date();
    expDate.setDate(expDate.getDate() + 365);
    const certificateId = passed
      ? `RM-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
      : null;

    const record = {
      userEmail: user.email,
      pathwayId: resolvedPathwayId,
      examId: exam.id,
      examTitle: exam.title || exam.id,
      score: `${score}%`,
      numericScore: score,
      correctCount,
      totalQuestions: questions.length,
      passed,
      certificateId,
      missedQuestions,
      courseId: exam.canvasCourseId || `RM-HUB-${resolvedPathwayId || exam.id}`,
      assignmentId: exam.canvasAssignmentId || `ASN-${exam.id}`,
      certifiedDate: nowIso,
      expirationDate: expDate.toISOString(),
      status: passed ? 'Passed & Accredited' : 'Retake Required',
      timestamp: nowIso
    };

    await col('canvas_sync').add(record);

    // Phase 1.2: Automatically mark matching assignments as completed when passed
    if (passed && resolvedPathwayId) {
      const matching = userAssignments.filter(a => a.pathwayId === resolvedPathwayId && a.status !== 'completed');
      for (const a of matching) {
        await a.ref.set({ status: 'completed', completedDate: nowIso, certificateId }, { merge: true });
      }
    }

    // Phase 3.5: Real Canvas LMS passback if configured
    if (cfg.canvasBaseUrl && cfg.canvasApiToken && exam.canvasCourseId && exam.canvasAssignmentId) {
      record.canvasSync = await notifications.syncGradeToCanvas({
        canvasBaseUrl: cfg.canvasBaseUrl,
        canvasApiToken: cfg.canvasApiToken,
        courseId: exam.canvasCourseId,
        assignmentId: exam.canvasAssignmentId,
        userEmail: user.email,
        score
      });
    }

    // Phase 3.5: Automated escalation email on 2+ failures
    if (!passed) {
      const failCount = priorExamAttempts.filter(r => !r.passed).length + 1;
      if (failCount >= 2 && cfg.escalationEmail) {
        await notifications.sendEscalationEmail(cfg.escalationEmail, user.email, exam.title || exam.id, failCount).catch(() => {});
      }
    }

    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'EXAM_SUBMITTED',
      target: exam.id,
      status: passed ? 'PASSED' : 'FAILED',
      ip: reqMeta && reqMeta.ip,
      details: { score, passed, pathwayId: resolvedPathwayId, certificateId }
    });

    return record;
  },

  // --- DOPS Evaluations ---
  async submitDopsEvaluation(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [dopsData] = args;
    const traineeEmail = String((dopsData && dopsData.traineeEmail) || '').toLowerCase().trim();
    const [cfg, traineeSnap] = await Promise.all([
      getInternalSystemConfig(),
      col('users').doc(traineeEmail).get()
    ]);

    // Phase 1.5 fix: allow either allowed domain OR registered user
    if (!isAllowedDomainEmail(traineeEmail, cfg.allowedDomains) && !traineeSnap.exists) {
      throw new Error(`Trainee email must belong to an authorized domain (${cfg.allowedDomains.join(', ')}) or be registered in User Roles.`);
    }

    const id = `dops_${Date.now()}`;
    const rating = (dopsData && dopsData.overallRating) || 'Meets Expectations';
    const record = {
      id,
      traineeEmail,
      evaluatorEmail: user.email,
      category: (dopsData && dopsData.category) || 'Registration & MPI',
      overallRating: rating,
      passed: rating !== 'Needs Improvement',
      evaluatorNotes: (dopsData && dopsData.evaluatorNotes) || '',
      evaluationDate: new Date().toLocaleDateString(),
      timestamp: new Date().toISOString()
    };
    await col('dops_evaluations').doc(id).set(record);
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'DOPS_SUBMITTED',
      target: traineeEmail,
      status: 'SUCCESS',
      ip: reqMeta && reqMeta.ip,
      details: { category: record.category, overallRating: rating, passed: record.passed }
    });
    return { success: true, record };
  },

  // --- AI Knowledge Base ---
  async getAiKnowledgeBase() {
    const snap = await col('ai_knowledge_base').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async saveAiKnowledgeItem(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [item] = args;
    const id = item.id || `kb_${Date.now()}`;
    await col('ai_knowledge_base').doc(id).set({
      id,
      title: item.title || 'Clinical Addendum',
      category: item.category || 'General',
      content: item.content || '',
      createdAt: new Date().toISOString(),
      uploadedBy: user.email,
      active: true
    });
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'AI_KB_SAVED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.getAiKnowledgeBase();
  },

  async deleteAiKnowledgeItem(args, user, reqMeta) {
    requireAdminOrManager(user);
    const [id] = args;
    await col('ai_knowledge_base').doc(id).delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'AI_KB_DELETED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.getAiKnowledgeBase();
  },

  // --- Restore Points ---
  async listRestorePoints(args, user) {
    requireAdmin(user);
    const snap = await col('restore_points').get();
    const list = snap.docs.map(d => {
      const data = d.data();
      return {
        id: d.id,
        label: data.label || d.id,
        createdAt: data.createdAt || '',
        createdBy: data.createdBy || 'Admin',
        stats: data.stats || {}
      };
    });
    list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return list;
  },

  async createRestorePoint(args, user, reqMeta) {
    requireAdmin(user);
    const [label] = args;
    const [taxonomy, pathways, exams, aiKb, uiText, sectionsSnap, scenarios] = await Promise.all([
      rpcHandlers.getKnowledgeTree(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user),
      rpcHandlers.getAiKnowledgeBase(),
      rpcHandlers.getUiTextConfig(),
      col('sections').get(),
      rpcHandlers.getDecisionScenarios()
    ]);

    const sections = {};
    sectionsSnap.forEach(d => {
      const data = d.data();
      const origKey = data._sectionKey || d.id.replace(/%2F/g, '/').replace(/%25/g, '%');
      sections[origKey] = data;
    });

    const id = `rp_${Date.now()}`;
    await col('restore_points').doc(id).set({
      id,
      label: (label && label.trim()) || `Snapshot (${new Date().toLocaleString()})`,
      createdAt: new Date().toISOString(),
      createdBy: user.email,
      stats: {
        domains: Object.keys(taxonomy).filter(k => k !== '_domainOrder').length,
        sections: Object.keys(sections).length,
        pathways: pathways.length,
        exams: exams.length,
        scenarios: scenarios.length
      },
      snapshot: { taxonomy, sections, pathways, exams, aiKb, uiText, scenarios }
    });

    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'RESTORE_POINT_CREATED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.listRestorePoints([], user);
  },

  async restoreFromSnapshot(args, user, reqMeta) {
    requireAdmin(user);
    const [rpId] = args;
    const snapDoc = await col('restore_points').doc(rpId).get();
    if (!snapDoc.exists) throw new Error('Restore point not found.');
    const data = snapDoc.data();
    const snap = data.snapshot;

    if (snap.taxonomy) await rpcHandlers.saveKnowledgeTree([snap.taxonomy], user, reqMeta);
    if (snap.uiText) await rpcHandlers.saveUiTextConfig([snap.uiText], user, reqMeta);
    if (snap.sections) {
      for (const secKey of Object.keys(snap.sections)) {
        const docId = encodeSectionDocId(secKey);
        await col('sections').doc(docId).set({
          ...snap.sections[secKey],
          _sectionKey: secKey
        });
      }
    }
    if (Array.isArray(snap.pathways)) {
      for (const p of snap.pathways) await col('pathways').doc(p.id).set(p);
    }
    if (Array.isArray(snap.exams)) {
      for (const e of snap.exams) await col('exams').doc(e.id).set(e);
    }
    if (Array.isArray(snap.scenarios)) {
      for (const sc of snap.scenarios) await col('scenarios').doc(sc.id).set(sc);
    }

    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'RESTORE_POINT_ROLLBACK', target: rpId, status: 'SUCCESS', ip: reqMeta && reqMeta.ip, details: { label: data.label } });
    return { success: true, restoredLabel: data.label };
  },

  async deleteRestorePoint(args, user, reqMeta) {
    requireAdmin(user);
    const [rpId] = args;
    await col('restore_points').doc(rpId).delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'RESTORE_POINT_DELETED', target: rpId, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.listRestorePoints([], user);
  },

  // --- Cloud TTS & Native Vertex AI Gemini Script Drafting ---
  async synthesizeGoogleAiVoice(args) {
    const [scriptText, voiceName] = args;
    if (!scriptText || !scriptText.trim()) throw new Error('Script text cannot be empty.');
    const cleanText = scriptText
      .replace(/\[\d{1,2}:\d{2}\]/g, '')
      .replace(/\[pause\s+(\d+)s?\]/gi, '... ');
    const voice = voiceName || 'en-US-Journey-F';
    const gender = (voice.endsWith('-D') || voice.endsWith('-Q')) ? 'MALE' : 'FEMALE';

    const [response] = await ttsClient.synthesizeSpeech({
      input: { text: cleanText },
      voice: { languageCode: 'en-US', name: voice, ssmlGender: gender },
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.96 }
    });

    return `data:audio/mp3;base64,${response.audioContent.toString('base64')}`;
  },

  async synthesizeSimulatorVoice(args) {
    return rpcHandlers.synthesizeGoogleAiVoice(args);
  },

  async generateScriptWithGemini(args, user) {
    requireAdmin(user);
    const [sectionTitle, rawDirectives] = args;
    const settings = await getInternalSystemConfig();
    return vertexAi.draftNarrationScript({
      projectId: settings.gcpProjectId,
      location: settings.gcpLocation,
      model: settings.vertexModel,
      sectionTitle,
      rawDirectives,
      apiKey: settings.googleApiKey
    });
  },

  // --- Clinical Simulator Scenarios & Server-Computed Telemetry ---
  async getSimulatorBootstrapData(args, user) {
    const [scenarios, tree, pathways, settings] = await Promise.all([
      rpcHandlers.getDecisionScenarios(),
      rpcHandlers.getKnowledgeTree(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getSystemSettings([], user)
    ]);
    const domains = tree._domainOrder || Object.keys(tree).filter(k => k !== '_domainOrder');
    return { scenarios, domains, pathways, settings, currentUser: user, userLogs: [] };
  },

  async getDecisionScenarios() {
    const snap = await col('scenarios').get();
    if (!snap.empty) return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const defaults = getDefaultBranchingScenarios();
    for (const sc of defaults) await col('scenarios').doc(sc.id).set(sc);
    return defaults;
  },

  async saveDecisionScenario(args, user, reqMeta) {
    requireAdmin(user);
    const [sc] = args;
    const id = sc.id || `sc_${Date.now()}`;
    sc.id = id;
    sc.lastModified = new Date().toISOString();
    sc.modifiedBy = user.email;
    await col('scenarios').doc(id).set(sc);
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'SCENARIO_SAVED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.getDecisionScenarios();
  },

  async deleteDecisionScenario(args, user, reqMeta) {
    requireAdmin(user);
    const [id] = args;
    await col('scenarios').doc(id).delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'SCENARIO_DELETED', target: id, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return rpcHandlers.getDecisionScenarios();
  },

  async submitScenarioDecisionStep(args, user) {
    const [arg0, arg1, arg2, arg3] = args;
    const hasLegacyPrefix = args.length >= 4;
    const scenarioId = hasLegacyPrefix ? arg1 : arg0;
    const stepId = hasLegacyPrefix ? arg2 : arg1;
    const choiceId = hasLegacyPrefix ? arg3 : arg2;

    const scenarios = await rpcHandlers.getDecisionScenarios();
    const scenario = scenarios.find(s => s.id === scenarioId);
    if (!scenario) throw new Error('Scenario not found.');
    const step = (scenario.steps || []).find(st => st.id === stepId);
    if (!step) throw new Error('Step not found.');
    const choice = (step.choices || []).find(ch => ch.id === choiceId);
    if (!choice) throw new Error('Choice not found.');

    const isCorrect = Boolean(choice.isCorrect);
    await col('scenario_logs').add({
      userEmail: user.email,
      scenarioId,
      scenarioTitle: scenario.title,
      stepId,
      choiceId,
      isCorrect,
      feedback: choice.feedback || '',
      timestamp: new Date().toISOString()
    });

    return {
      isCorrect,
      feedback: choice.feedback || (isCorrect ? 'Protocol verified.' : 'Deviation from standard procedure.'),
      nextStepId: choice.nextStepId || null,
      isTerminal: Boolean(choice.isTerminal || !choice.nextStepId),
      scoreAwarded: isCorrect ? 10 : 0
    };
  },

  // Phase 1.2: Strictly compute simulator score & pass status on the server from scenario_logs
  async submitSimulatorFinalResult(args, user, reqMeta) {
    const [arg0, arg1] = args;
    const hasLegacyPrefix = args.length >= 4;
    const scenarioId = String(hasLegacyPrefix ? arg1 : arg0 || '').trim();
    if (!scenarioId) throw new Error('Scenario ID is required.');

    const [scenarios, logsSnap, cfg] = await Promise.all([
      rpcHandlers.getDecisionScenarios(),
      col('scenario_logs').where('userEmail', '==', user.email).get(),
      getInternalSystemConfig()
    ]);
    const scenario = scenarios.find(s => s.id === scenarioId);
    if (!scenario) throw new Error('Scenario not found.');

    const cutoffMs = Date.now() - 2 * 60 * 60 * 1000;
    const scenarioLogs = logsSnap.docs
      .map(d => d.data())
      .filter(l => l.scenarioId === scenarioId && Date.parse(l.timestamp || 0) >= cutoffMs)
      .sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));

    if (!scenarioLogs.length) {
      throw new Error('No verified decision steps found for this simulation attempt.');
    }

    // Group latest run steps (take the most recent sequence up to scenario step count * 3)
    const totalAttempts = scenarioLogs.length;
    const correctAttempts = scenarioLogs.filter(l => l.isCorrect).length;
    const scorePct = Math.round((correctAttempts / totalAttempts) * 100);
    const passingThreshold = Number(cfg.minPassingScore) || CONFIG.DEFAULT_PASSING_SCORE;
    const passed = scorePct >= passingThreshold;

    const nowIso = new Date().toISOString();
    const expDate = new Date();
    expDate.setDate(expDate.getDate() + 365);
    const certificateId = passed
      ? `RM-SIM-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
      : null;

    const record = {
      userEmail: user.email,
      pathwayId: scenario.pathwayId || `pw_sim_${scenarioId}`,
      examId: `sim_${scenarioId}`,
      examTitle: `Clinical Simulator: ${scenario.title}`,
      score: `${scorePct}%`,
      numericScore: scorePct,
      correctCount: correctAttempts,
      totalQuestions: totalAttempts,
      passed,
      certificateId,
      courseId: `RM-SIM-${scenarioId}`,
      assignmentId: `SIM-${scenarioId}`,
      certifiedDate: nowIso,
      expirationDate: expDate.toISOString(),
      status: passed ? 'Simulation Accredited' : 'Simulation Retake Required',
      timestamp: nowIso
    };
    await col('canvas_sync').add(record);
    await writeAuditLog({
      actor: user.email,
      actorRole: user.role,
      action: 'SIMULATOR_COMPLETED',
      target: scenarioId,
      status: passed ? 'PASSED' : 'FAILED',
      ip: reqMeta && reqMeta.ip,
      details: { scorePct, passed, totalAttempts, correctAttempts, certificateId }
    });
    return record;
  },

  async getSimulatorAnalytics(args, user) {
    requireAdminOrManager(user);
    const snap = await col('scenario_logs').limit(500).get();
    const logs = snap.docs.map(d => d.data());
    const totalAttempts = logs.length;
    const correctAttempts = logs.filter(l => l.isCorrect).length;
    const accuracyRate = totalAttempts > 0 ? Math.round((correctAttempts / totalAttempts) * 100) : 100;

    const stepStats = {};
    logs.forEach(l => {
      const key = `${l.scenarioTitle || l.scenarioId} — ${l.stepId || 'Step'}`;
      if (!stepStats[key]) stepStats[key] = { label: key, total: 0, misses: 0 };
      stepStats[key].total++;
      if (!l.isCorrect) stepStats[key].misses++;
    });

    const missedHotspots = Object.values(stepStats)
      .filter(s => s.misses > 0)
      .sort((a, b) => b.misses - a.misses)
      .slice(0, 6);

    return { totalAttempts, accuracyRate, missedHotspots };
  },

  // --- Audit Logs, Compliance Analytics, Media Library & My Credentials ---
  async listAuditLogs(args, user) {
    requireAdminOrManager(user);
    const [filters] = args;
    const f = filters && typeof filters === 'object' ? filters : {};
    const snap = await col('audit_logs').orderBy('timestamp', 'desc').limit(300).get();
    let list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (f.action) {
      const act = String(f.action).toUpperCase();
      list = list.filter(l => String(l.action || '').toUpperCase().includes(act));
    }
    if (f.actor) {
      const a = String(f.actor).toLowerCase();
      list = list.filter(l => String(l.actor || '').toLowerCase().includes(a) || String(l.target || '').toLowerCase().includes(a));
    }
    if (f.dateFrom) {
      list = list.filter(l => String(l.timestamp || '') >= String(f.dateFrom));
    }
    if (f.dateTo) {
      list = list.filter(l => String(l.timestamp || '') <= `${String(f.dateTo)}T23:59:59.999Z`);
    }
    return list;
  },

  async getComplianceAnalytics(args, user) {
    requireAdminOrManager(user);
    const [usersMap, assignSnap, syncSnap, simStats, pathways, exams] = await Promise.all([
      rpcHandlers.getAllUserRoles([], user),
      col('assignments').get(),
      col('canvas_sync').get(),
      rpcHandlers.getSimulatorAnalytics([], user),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user)
    ]);

    const scopedEmails = new Set(Object.keys(usersMap));
    const inScope = (email) => user.role === 'Admin' || scopedEmails.has(String(email || '').toLowerCase());

    const assignments = assignSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(a => inScope(a.userEmail));
    const results = syncSnap.docs
      .map(d => d.data())
      .filter(r => inScope(r.userEmail));

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const pwMap = Object.fromEntries(pathways.map(p => [p.id, p.title]));
    const exMap = Object.fromEntries(exams.map(e => [e.id, e.title]));

    const completedAssignments = assignments.filter(a => a.status === 'completed').length;
    const overdueList = assignments.filter(a => {
      if (a.status === 'completed' || !a.dueDate) return false;
      const ms = Date.parse(a.dueDate);
      return !isNaN(ms) && ms < now;
    }).map(a => ({
      id: a.id,
      userEmail: a.userEmail,
      pathwayId: a.pathwayId,
      pathwayTitle: pwMap[a.pathwayId] || a.pathwayId,
      dueDate: a.dueDate,
      daysOverdue: Math.max(1, Math.floor((now - Date.parse(a.dueDate)) / dayMs))
    }));

    const examResults = results.filter(r => !String(r.examId || '').startsWith('sim_'));
    const avgScore = examResults.length
      ? Math.round(examResults.reduce((s, r) => s + Number(r.numericScore || parseInt(r.score, 10) || 0), 0) / examResults.length)
      : 0;

    // Expiration tracking (latest passing credential per user + exam)
    const latestPassByKey = {};
    results.filter(r => r.passed && r.expirationDate).forEach(r => {
      const k = `${r.userEmail}::${r.examId}`;
      if (!latestPassByKey[k] || String(r.timestamp || '') > String(latestPassByKey[k].timestamp || '')) {
        latestPassByKey[k] = r;
      }
    });

    let expiring30 = 0;
    let expiring60 = 0;
    let expiring90 = 0;
    let expiredCount = 0;
    const expiringCredentials = [];

    Object.values(latestPassByKey).forEach(r => {
      const expMs = Date.parse(r.expirationDate);
      if (isNaN(expMs)) return;
      const daysLeft = Math.ceil((expMs - now) / dayMs);
      if (daysLeft <= 0) expiredCount++;
      else if (daysLeft <= 30) expiring30++;
      else if (daysLeft <= 60) expiring60++;
      else if (daysLeft <= 90) expiring90++;

      if (daysLeft <= 90) {
        expiringCredentials.push({
          userEmail: r.userEmail,
          examId: r.examId,
          examTitle: r.examTitle || exMap[r.examId] || r.examId,
          certificateId: r.certificateId || '',
          expirationDate: r.expirationDate,
          daysLeft
        });
      }
    });
    expiringCredentials.sort((a, b) => a.daysLeft - b.daysLeft);

    // Per-question miss rates
    const missCounter = {};
    results.forEach(r => {
      (r.missedQuestions || []).forEach(mq => {
        const key = `${r.examId}::${mq.questionIndex}`;
        if (!missCounter[key]) {
          missCounter[key] = {
            examId: r.examId,
            examTitle: r.examTitle || exMap[r.examId] || r.examId,
            questionPrompt: mq.questionPrompt || `Question #${mq.questionIndex + 1}`,
            remediationSection: mq.remediationSection || '',
            misses: 0
          };
        }
        missCounter[key].misses++;
      });
    });
    const questionMissRates = Object.values(missCounter).sort((a, b) => b.misses - a.misses).slice(0, 12);

    const totalUsers = Object.keys(usersMap).length;
    const activeUsers = Object.values(usersMap).filter(u => !u.disabled).length;
    const completionRate = assignments.length ? Math.round((completedAssignments / assignments.length) * 100) : 100;

    return {
      kpis: {
        totalUsers,
        activeUsers,
        totalAssignments: assignments.length,
        completedAssignments,
        overdueAssignments: overdueList.length,
        completionRate,
        averageExamScore: avgScore,
        simulatorAccuracy: simStats.accuracyRate,
        expiring30,
        expiring60,
        expiring90,
        expiredCount
      },
      overdueList,
      expiringCredentials,
      questionMissRates,
      generatedAt: new Date().toISOString()
    };
  },

  async listMediaObjects(args, user) {
    requireAdmin(user);
    const bucket = storage.bucket(CONFIG.GCS_BUCKET_NAME);
    const [[files], sectionsSnap, scenarios] = await Promise.all([
      bucket.getFiles({ maxResults: 500 }),
      col('sections').get(),
      rpcHandlers.getDecisionScenarios()
    ]);

    const refMap = {};
    const addRef = (url, label) => {
      if (!url || typeof url !== 'string') return;
      const m = url.match(/\/api\/media\/(.+)$/);
      if (!m) return;
      const objPath = decodeURIComponent(m[1]);
      if (!refMap[objPath]) refMap[objPath] = [];
      refMap[objPath].push(label);
    };

    sectionsSnap.forEach(doc => {
      const d = doc.data() || {};
      const title = d.title || d._sectionKey || doc.id;
      (d.videos || []).forEach(v => {
        addRef(v.url, `SOP Video: ${title}`);
        addRef(v.previewUrl, `SOP Video: ${title}`);
      });
      (d.documents || []).forEach(docItem => addRef(docItem.url, `SOP Document: ${title}`));
    });
    scenarios.forEach(sc => {
      (sc.steps || []).forEach(st => addRef(st.bgMediaUrl, `Simulator: ${sc.title}`));
    });

    const objects = files.map(f => {
      const m = f.metadata || {};
      const refs = Array.from(new Set(refMap[f.name] || []));
      return {
        name: f.name,
        size: Number(m.size || 0),
        contentType: m.contentType || 'application/octet-stream',
        updated: m.updated || m.timeCreated || '',
        uploadedBy: (m.metadata && m.metadata.uploadedBy) || 'migrated',
        url: `/api/media/${f.name}`,
        referenceCount: refs.length,
        references: refs,
        orphaned: refs.length === 0
      };
    });
    objects.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
    return { bucket: CONFIG.GCS_BUCKET_NAME, objects };
  },

  async deleteMediaObject(args, user, reqMeta) {
    requireAdmin(user);
    const [rawPath] = args;
    const objectPath = path.posix.normalize(String(rawPath || '')).replace(/^\/+/, '');
    if (!objectPath || objectPath.startsWith('..') || objectPath.includes('..')) {
      throw new Error('Invalid media object path.');
    }
    const file = storage.bucket(CONFIG.GCS_BUCKET_NAME).file(objectPath);
    const [exists] = await file.exists();
    if (!exists) throw new Error('Media object not found.');
    await file.delete();
    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'MEDIA_DELETED', target: objectPath, status: 'SUCCESS', ip: reqMeta && reqMeta.ip });
    return { success: true, deleted: objectPath };
  },

  async getMyCredentials(args, user) {
    const [assignSnap, resultsSnap, dopsSnap, pathways, exams] = await Promise.all([
      col('assignments').where('userEmail', '==', user.email).get(),
      col('canvas_sync').where('userEmail', '==', user.email).get(),
      col('dops_evaluations').where('traineeEmail', '==', user.email).get(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user)
    ]);

    const assignments = assignSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const results = resultsSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
    const dops = dopsSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

    const exMap = Object.fromEntries(exams.map(e => [e.id, e.title]));
    const pwMap = Object.fromEntries(pathways.map(p => [p.id, p]));

    const certificates = results.filter(r => r.passed).map(r => ({
      certificateId: r.certificateId || `RM-LEGACY-${String(r.id || '').slice(0, 8).toUpperCase()}`,
      examId: r.examId,
      examTitle: r.examTitle || exMap[r.examId] || r.examId,
      pathwayTitle: (pwMap[r.pathwayId] && pwMap[r.pathwayId].title) || r.pathwayId || 'Clinical Training',
      score: r.score,
      issuedAt: r.certifiedDate || r.timestamp,
      expirationDate: r.expirationDate || null,
      status: r.status,
      verifyUrl: r.certificateId ? `${CONFIG.PUBLIC_ORIGIN}/api/certificates/verify/${encodeURIComponent(r.certificateId)}` : null
    }));

    return {
      user,
      organization: CONFIG.ORG_NAME,
      platform: CONFIG.SITE_NAME,
      pathways,
      assignments,
      examResults: results,
      dopsEvaluations: dops,
      certificates
    };
  },

  // --- Dashboard & Bulk Sync / Complete Backup ---
  async getDashboardData(args, user) {
    const isAdminUser = user.role === 'Admin';
    const isMgr = isAdminUser || user.role === 'Manager';
    const [resultsSnap, assignSnap, pathways, exams, roles, dopsSnap, restorePoints, systemSettings] = await Promise.all([
      isMgr ? col('canvas_sync').limit(400).get() : col('canvas_sync').where('userEmail', '==', user.email).get(),
      isMgr ? col('assignments').get() : col('assignments').where('userEmail', '==', user.email).get(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user),
      isMgr ? rpcHandlers.getAllUserRoles(args, user) : Promise.resolve({}),
      isMgr ? col('dops_evaluations').limit(200).get() : col('dops_evaluations').where('traineeEmail', '==', user.email).get(),
      isAdminUser ? rpcHandlers.listRestorePoints([], user) : Promise.resolve([]),
      rpcHandlers.getSystemSettings([], user)
    ]);

    const scopedEmails = new Set(Object.keys(roles));
    const filterByScope = (email) => !isMgr || isAdminUser || scopedEmails.has(String(email || '').toLowerCase());

    const results = resultsSnap.docs.map(d => d.data()).filter(r => filterByScope(r.userEmail));
    const assignments = assignSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(a => filterByScope(a.userEmail));
    const dopsEvaluations = dopsSnap.docs.map(d => d.data()).filter(d => filterByScope(d.traineeEmail));

    const userFailMap = {};
    if (isMgr) {
      results.forEach(r => {
        if (r.passed === false) userFailMap[r.userEmail] = (userFailMap[r.userEmail] || 0) + 1;
      });
    }

    return {
      currentUser: user,
      roles,
      assignments,
      examResults: results,
      dopsEvaluations,
      flaggedUsers: isMgr ? Object.keys(userFailMap).filter(e => userFailMap[e] >= 2) : [],
      pathways,
      exams,
      restorePoints,
      systemSettings,
      simulatorUrl: '/simulator',
      cloudRunUrl: systemSettings.cloudRunUrl
    };
  },

  async syncAllAppDataToFirestore(args, user, reqMeta) {
    requireAdmin(user);
    const [payload] = args;
    if (payload.taxonomy) await rpcHandlers.saveKnowledgeTree([payload.taxonomy], user, reqMeta);
    if (payload.sections) {
      for (const k of Object.keys(payload.sections)) {
        await rpcHandlers.saveFullSectionData([k, payload.sections[k]], user, reqMeta);
      }
    }
    if (Array.isArray(payload.pathways)) {
      for (const p of payload.pathways) await col('pathways').doc(p.id).set(p);
    }
    if (Array.isArray(payload.exams)) {
      for (const e of payload.exams) await col('exams').doc(e.id).set(e);
    }
    return { syncedAt: new Date().toLocaleString() };
  },

  // Phase 1.5: Complete Sanitized JSON Backup Export (excludes password hashes & invite hashes)
  async exportFullBackup(args, user, reqMeta) {
    requireAdmin(user);
    const [taxonomy, sectionsSnap, pathways, exams, assignSnap, usersSnap, dopsSnap, scenarios, aiKb, uiText] = await Promise.all([
      rpcHandlers.getKnowledgeTree(),
      col('sections').get(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user),
      col('assignments').get(),
      col('users').get(),
      col('dops_evaluations').get(),
      rpcHandlers.getDecisionScenarios(),
      rpcHandlers.getAiKnowledgeBase(),
      rpcHandlers.getUiTextConfig()
    ]);

    const sections = {};
    sectionsSnap.forEach(d => {
      const data = d.data();
      const origKey = data._sectionKey || d.id.replace(/%2F/g, '/').replace(/%25/g, '%');
      sections[origKey] = data;
    });

    const roles = {};
    usersSnap.forEach(d => {
      const u = d.data() || {};
      // Explicitly strip credentials/salts from backups
      roles[d.id] = {
        role: u.role || 'End User',
        createdDate: u.createdDate || '',
        facility: u.facility || '',
        department: u.department || '',
        managedFacilities: u.managedFacilities || [],
        managedDepartments: u.managedDepartments || [],
        disabled: Boolean(u.disabled),
        completedSections: u.completedSections || []
      };
    });

    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'BACKUP_EXPORTED', target: 'full_json_backup', status: 'SUCCESS', ip: reqMeta && reqMeta.ip });

    return {
      schemaVersion: '3.0.0',
      organization: CONFIG.ORG_NAME,
      platform: CONFIG.SITE_NAME,
      exportedAt: new Date().toISOString(),
      exportedBy: user.email,
      taxonomy,
      sections,
      pathways,
      exams,
      assignments: assignSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      roles,
      dopsEvaluations: dopsSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      scenarios,
      aiKb,
      uiText
    };
  },

  async importFullBackup(args, user, reqMeta) {
    requireAdmin(user);
    const [payload] = args;
    if (!payload || typeof payload !== 'object') throw new Error('Invalid backup payload.');
    const stats = { taxonomy: false, sections: 0, pathways: 0, exams: 0, assignments: 0, users: 0, dops: 0, scenarios: 0, aiKb: 0 };

    if (payload.taxonomy) {
      await rpcHandlers.saveKnowledgeTree([payload.taxonomy], user, reqMeta);
      stats.taxonomy = true;
    }
    if (payload.uiText && typeof payload.uiText === 'object') {
      await rpcHandlers.saveUiTextConfig([payload.uiText], user, reqMeta);
    }
    if (payload.sections && typeof payload.sections === 'object') {
      for (const k of Object.keys(payload.sections)) {
        await rpcHandlers.saveFullSectionData([k, payload.sections[k]], user, reqMeta);
        stats.sections++;
      }
    }
    if (Array.isArray(payload.pathways)) {
      for (const p of payload.pathways) {
        if (p && p.id) {
          await col('pathways').doc(p.id).set(p, { merge: true });
          stats.pathways++;
        }
      }
    }
    if (Array.isArray(payload.exams)) {
      for (const e of payload.exams) {
        if (e && e.id) {
          await col('exams').doc(e.id).set(e, { merge: true });
          stats.exams++;
        }
      }
    }
    if (Array.isArray(payload.assignments)) {
      for (const a of payload.assignments) {
        if (a && a.id) {
          await col('assignments').doc(a.id).set(a, { merge: true });
          stats.assignments++;
        }
      }
    }
    if (payload.roles && typeof payload.roles === 'object') {
      for (const emailKey of Object.keys(payload.roles)) {
        const clean = String(emailKey || '').trim().toLowerCase();
        if (!clean || !clean.includes('@')) continue;
        const entry = payload.roles[emailKey];
        const role = typeof entry === 'object' ? (entry.role || 'End User') : String(entry || 'End User');
        await col('users').doc(clean).set({
          email: clean,
          role: VALID_ROLES.includes(role) ? role : 'End User',
          facility: (typeof entry === 'object' && entry.facility) || '',
          department: (typeof entry === 'object' && entry.department) || '',
          createdDate: (typeof entry === 'object' && entry.createdDate) || new Date().toLocaleDateString()
        }, { merge: true });
        stats.users++;
      }
    }
    if (Array.isArray(payload.dopsEvaluations || payload.dops)) {
      const list = payload.dopsEvaluations || payload.dops;
      for (const d of list) {
        if (d) {
          const id = d.id || `dops_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          await col('dops_evaluations').doc(id).set({ ...d, id }, { merge: true });
          stats.dops++;
        }
      }
    }
    // Phase 1.5 fix: write scenarios to col('scenarios') matching getDecisionScenarios()
    if (Array.isArray(payload.scenarios)) {
      for (const s of payload.scenarios) {
        if (s && s.id) {
          await col('scenarios').doc(s.id).set(s, { merge: true });
          stats.scenarios++;
        }
      }
    }
    if (Array.isArray(payload.aiKb)) {
      for (const item of payload.aiKb) {
        if (item && item.id) {
          await col('ai_knowledge_base').doc(item.id).set(item, { merge: true });
          stats.aiKb++;
        }
      }
    }

    await writeAuditLog({ actor: user.email, actorRole: user.role, action: 'BACKUP_IMPORTED', target: 'full_json_backup', status: 'SUCCESS', ip: reqMeta && reqMeta.ip, details: stats });
    return { importedAt: new Date().toISOString(), stats };
  },

  async testFirestoreConnection(args, user) {
    requireAdmin(user);
    await col('connection_tests').doc('probe_test').set({
      testTimestamp: new Date().toISOString(),
      testedBy: user.email,
      status: 'connected'
    });
    return { success: true };
  }
};

app.post('/api/rpc', async (req, res) => {
  try {
    const { fnName, args } = req.body || {};
    if (!fnName || typeof rpcHandlers[fnName] !== 'function') {
      return res.status(400).json({ error: `Unknown RPC method: ${fnName}` });
    }
    const result = await rpcHandlers[fnName](Array.isArray(args) ? args : [], req.authUser, { ip: req.clientIp });
    res.json({ result });
  } catch (err) {
    const msg = err && err.message ? err.message : 'Server error';
    const status = msg.startsWith('Unauthorized') ? 403 : (msg.includes('not found') ? 404 : 500);
    console.error(`[RPC Error: ${req.body && req.body.fnName}]:`, err);
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 8. DEFAULT SEED HELPERS
// ============================================================================

function getDefaultUiText() {
  return {
    brand_title: 'Radiology Enterprise',
    brand_suffix: 'Training Hub',
    brand_badge: 'Radiology Management LLC',
    brand_subtitle: 'RADIOLOGY MANAGEMENT LLC • ENTERPRISE CLINICAL TRAINING',
    nav_knowledge: 'Sections',
    nav_pathways: 'Training Pathways',
    nav_exams: 'Assessments',
    nav_credentials: 'My Credentials',
    nav_simulator: 'Clinical Simulator',
    nav_recorder: 'Media Studio',
    nav_dashboard: 'Management Suite',
    hdr_pathways_title: 'Clinical Training Pathways',
    hdr_pathways_desc: 'Structured curriculum sequences aligning Onco EMR, INFINITT RIS, and PACS operational competencies.',
    hdr_exams_title: 'Accredited Clinical Assessments',
    hdr_exams_desc: 'Competency exams assigned to your profile. Complete assessments to earn verified clinical credentials.',
    hdr_credentials_title: 'My Clinical Credentials & Transcript',
    hdr_credentials_desc: 'Verified Radiology Management LLC completions, downloadable PDF certificates, and recertification countdowns.',
    hdr_recorder_title: 'Clinical Media Studio & Capture',
    hdr_recorder_desc: 'Record Onco EMR & INFINITT PACS walkthroughs directly in-browser with AI voice narration and timeline editing.',
    hdr_dash_title: 'Radiology Enterprise Training Hub — Administration & Governance Suite',
    hdr_dash_desc: 'Manage pathway assignments, user access, compliance analytics, media library, restore points, and audit logs.'
  };
}

function getDefaultTaxonomy() {
  return {
    _domainOrder: ['Clerical & Registration', 'Technologists', 'Radiologists', 'Imaging IT & PACS Administration'],
    'Clerical & Registration': ['Onco EMR Registration & MPI', 'Onco EMR Cadence Scheduling', 'Insurance Pre-Authorization & ABN'],
    'Technologists': ['INFINITT Modality Worklist (MWL)', 'eGFR Screening & Metformin Holds', 'INFINITT PACS Image Send & Reconciliation'],
    'Radiologists': ['INFINITT PACS Worklists & Filters', 'INFINITT Dictation Macros & Templates', 'Category 1 Critical Results Closed-Loop'],
    'Imaging IT & PACS Administration': {
      'Onco EMR & RIS Integration': ['Onco EMR Procedure & Order Build', 'INFINITT RIS Room & Station Build'],
      'INFINITT PACS & DICOM Engine': ['DICOM C-ECHO, C-STORE, C-FIND Engine', 'HL7 Inbound (ORM/ADT) from Onco EMR']
    }
  };
}

function getDefaultPathways() {
  return [
    {
      id: 'pw_onco_ris_101',
      title: 'Onco EMR Intake & INFINITT RIS Governance',
      description: 'End-to-end workflow for Registration, Insurance Verification, Scheduling, and Workqueues.',
      sections: ['Onco EMR Registration & MPI', 'Onco EMR Cadence Scheduling'],
      prerequisites: [],
      examId: 'exam_onco_ris_101'
    }
  ];
}

function getDefaultExams() {
  return [
    {
      id: 'exam_onco_ris_101',
      title: 'Onco EMR & INFINITT RIS Governance Exam',
      pathwayId: 'pw_onco_ris_101',
      passingScore: 85,
      timeLimitMinutes: 0,
      maxAttempts: 0,
      cooldownHours: 0,
      shuffleQuestions: false,
      shuffleOptions: false,
      questions: [
        {
          q: 'What is strictly required prior to advancing an Onco EMR order status to Scheduled?',
          options: ['Demographic & Insurance Verification', 'Image Auto-routing', 'PACS Re-indexing'],
          correct: 0,
          remediationSection: 'Onco EMR Registration & MPI'
        }
      ]
    }
  ];
}

function generateDefaultSectionData(secKey) {
  return {
    breadcrumb: `Sections > ${secKey}`,
    title: secKey,
    version: '1.0',
    reviewCycleDays: 365,
    nextReviewDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    highlights: `Department operating standards, quality assurance guidelines, and compliance rules for ${secKey}.`,
    videos: [],
    documents: [{ title: `${secKey} Protocol SOP.pdf`, url: '#', desc: 'Official department reference manual.' }],
    links: [{ title: 'Radiology Enterprise Training Hub', url: 'https://radtraining.org', desc: 'Radiology Management LLC Training Portal.' }],
    textSections: [
      { title: 'Clinical Operating Steps', content: '1. Match patient identity across Onco EMR and INFINITT RIS/PACS.\n2. Verify eGFR lab cutoffs prior to IV contrast.\n3. Reconcile accession number with modality worklist.' }
    ],
    revisions: []
  };
}

function getDefaultBranchingScenarios() {
  return [
    {
      id: 'sc_mpi_duplicate_reg',
      title: 'Registration & MPI Duplicate Identity Reconciliation',
      category: 'Clerical & Registration',
      pathwayId: 'pw_onco_ris_101',
      description: 'Patient arrives with hyphenated surname and two conflicting MRNs in Onco EMR.',
      steps: [
        {
          id: 'step_1',
          prompt: "Patient 'Eleanor Vance-Smith' arrives for staging CT. Search in Onco EMR returns duplicate MRNs. What is your required first action?",
          bgType: 'shell_emr',
          bgMediaUrl: '',
          choices: [
            { id: 'c1', text: 'Create a new third MRN #114500', isCorrect: false, feedback: 'Incorrect. Creating duplicate records fragments oncology histories.', nextStepId: 'step_1' },
            { id: 'c2', text: 'Verify photo ID & insurance, then initiate MPI Merge in Onco EMR', isCorrect: true, feedback: 'Correct! MPI Merge unifies longitudinal records.', isTerminal: true }
          ]
        }
      ]
    }
  ];
}

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Radiology Enterprise Training Hub v3.0.0 (Radiology Management LLC) listening on port ${PORT}`);
  });
}

module.exports = {
  app,
  CONFIG,
  VALID_ROLES,
  VALID_DEPARTMENTS,
  isAllowedDomainEmail,
  extractAuthenticatedEmail,
  extractAuthenticatedSession,
  encodeSectionDocId,
  sanitizeSystemSettingsForRole,
  sanitizeExamForRole,
  isUserInManagerScope,
  rpcHandlers
};
