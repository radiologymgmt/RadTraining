/**
 * ============================================================================
 * RADIOLOGY MANAGEMENT LLC — RADIOLOGY ENTERPRISE TRAINING HUB (server.js)
 *
 * Consolidates:
 *   1. Radiology Enterprise Training Hub (/)
 *   2. Clinical Sandbox Studio (/simulator)
 *   3. Authenticated Media Upload & Private GCS Streaming (/api/upload-media, /api/media/*)
 *   4. Native Google Cloud Firestore v1 SDK (Shared Data Layer)
 *   5. Google Cloud Text-to-Speech & Gemini AI Endpoints
 *   6. App-Level Session Sign-In (Email/Password, Invite Activation, Optional Google SSO) & Server-Side RBAC
 * ============================================================================
 */

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const { Firestore } = require('@google-cloud/firestore');
const { Storage } = require('@google-cloud/storage');
const textToSpeech = require('@google-cloud/text-to-speech');

const app = express();
const PORT = process.env.PORT || 8080;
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
  CLOUD_RUN_RAD_AI_URL: process.env.CLOUD_RUN_RAD_AI_URL || 'https://rad-help-gem-256519557164.us-east1.run.app',
  VERTEX_MODEL: process.env.VERTEX_MODEL || 'gemini-1.5-flash',
  DEFAULT_PASSING_SCORE: 85,
  BRAND_VERSION: 2,
  SITE_NAME: 'Radiology Enterprise Training Hub',
  ORG_NAME: 'Radiology Management LLC',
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
  ALLOW_LOCAL_DEV: process.env.ALLOW_LOCAL_DEV === 'true'
};

const VALID_ROLES = ['Admin', 'Manager', 'IT Users', 'End User'];

const db = new Firestore({ projectId: CONFIG.GCP_PROJECT_ID });
const storage = new Storage({ projectId: CONFIG.GCP_PROJECT_ID });
const ttsClient = new textToSpeech.TextToSpeechClient();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 }
});

app.use(cors({ origin: false }));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

function col(collectionName) {
  return db.collection(`artifacts/${CONFIG.APP_ID}/public/data/${collectionName}`);
}

function encodeSectionDocId(sectionKey) {
  const raw = String(sectionKey || '').trim();
  if (!raw || raw === '.' || raw === '..') {
    throw new Error('Invalid section key.');
  }
  return raw.replace(/%/g, '%25').replace(/\//g, '%2F');
}

// ============================================================================
// 2. APP-LEVEL SESSION AUTH, PASSWORD HASHING & ROLE-BASED ACCESS CONTROL
// ============================================================================

const authRateLimits = new Map();

function checkRateLimit(key, maxAttempts = 12, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const entry = authRateLimits.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  authRateLimits.set(key, entry);
  return entry.count <= maxAttempts;
}

function clearRateLimit(key) {
  authRateLimits.delete(key);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch (_) {
        out[k] = v;
      }
    }
  });
  return out;
}

function signSessionToken(email) {
  const payload = Buffer.from(JSON.stringify({
    email: String(email).toLowerCase().trim(),
    exp: Date.now() + CONFIG.SESSION_TTL_MS
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', CONFIG.SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', CONFIG.SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.email || !parsed.exp || Date.now() > Number(parsed.exp)) return null;
    return String(parsed.email).toLowerCase().trim();
  } catch (_) {
    return null;
  }
}

function setSessionCookie(req, res, email) {
  const token = signSessionToken(email);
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

function hashSecret(plainText) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plainText), salt, 64).toString('hex');
  return { salt, hash };
}

function verifySecret(plainText, salt, expectedHex) {
  if (!plainText || !salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(String(plainText), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (_) {
    return false;
  }
}

function isAllowedDomainEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const clean = email.toLowerCase().trim();
  if (CONFIG.INITIAL_ADMIN_EMAILS.includes(clean)) return true;
  const atIdx = clean.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === clean.length - 1) return false;
  const domain = clean.slice(atIdx + 1);
  return CONFIG.ALLOWED_DOMAINS.includes(domain);
}

function extractAuthenticatedEmail(req) {
  // 1. Primary: App-level signed HttpOnly session cookie
  const cookies = parseCookies(req);
  const sessionToken = cookies[CONFIG.SESSION_COOKIE_NAME];
  if (sessionToken) {
    const verifiedEmail = verifySessionToken(sessionToken);
    if (verifiedEmail) return verifiedEmail;
  }

  // 2. Fallback: IAP header if ever fronted by IAP
  const iapHeader = req.headers['x-goog-authenticated-user-email'];
  if (iapHeader && typeof iapHeader === 'string') {
    const cleaned = iapHeader.replace(/^accounts\.google\.com:/i, '').toLowerCase().trim();
    if (cleaned.includes('@')) return cleaned;
  }

  // 3. Local dev testing only
  if (CONFIG.ALLOW_LOCAL_DEV) {
    const devEmail = req.headers['x-dev-user-email'] || process.env.DEV_USER_EMAIL || '';
    if (devEmail && typeof devEmail === 'string' && devEmail.includes('@')) {
      return devEmail.toLowerCase().trim();
    }
  }

  return null;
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
    await docRef.set({ lastActive: new Date().toISOString() }, { merge: true });
    return {
      email: cleanEmail,
      role: resolvedRole,
      createdDate: data.createdDate || new Date().toLocaleDateString(),
      completedSections: Array.isArray(data.completedSections) ? data.completedSections : [],
      mustChangePassword: Boolean(data.mustChangePassword)
    };
  }

  if (!options.allowExternal && !isAllowedDomainEmail(cleanEmail)) {
    throw new Error('Unauthorized email domain.');
  }

  const newUser = {
    email: cleanEmail,
    role: defaultRole,
    createdDate: new Date().toLocaleDateString(),
    lastActive: new Date().toISOString(),
    completedSections: []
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

// Health check stays unauthenticated for Cloud Run startup/liveness probes
app.get('/healthz', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'radtraining-hub',
    brand: CONFIG.SITE_NAME,
    organization: CONFIG.ORG_NAME,
    timestamp: new Date().toISOString()
  });
});

// Public brand assets (logos/favicon/interactive canvas emblem) needed by /login
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));

// Public App-Level Sign-In Page
app.get('/login', (req, res) => {
  const existingEmail = extractAuthenticatedEmail(req);
  if (existingEmail) {
    const nextUrl = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//')
      ? req.query.next
      : '/';
    return res.redirect(nextUrl);
  }
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Public Auth Configuration (non-secret metadata)
app.get('/api/auth/config', (req, res) => {
  res.json({
    siteName: CONFIG.SITE_NAME,
    organization: CONFIG.ORG_NAME,
    googleClientId: CONFIG.GOOGLE_OAUTH_CLIENT_ID || null,
    allowedDomains: CONFIG.ALLOWED_DOMAINS
  });
});

// Email + Password Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const password = String((req.body && req.body.password) || '');
    const rlKey = `login:${req.ip || 'unknown'}:${email}`;

    if (!checkRateLimit(rlKey)) {
      return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' });
    }
    if (!email || !password) {
      return res.status(400).json({ error: 'Work email and password are required.' });
    }

    const docRef = col('users').doc(email);
    const snap = await docRef.get();
    const userData = snap.exists ? (snap.data() || {}) : null;

    let authenticated = false;
    let markMustChange = false;

    if (userData && userData.passwordHash && userData.passwordSalt) {
      authenticated = verifySecret(password, userData.passwordSalt, userData.passwordHash);
    } else if (CONFIG.INITIAL_ADMIN_EMAILS.includes(email) && CONFIG.BOOTSTRAP_ADMIN_PASSWORD) {
      const a = Buffer.from(password);
      const b = Buffer.from(CONFIG.BOOTSTRAP_ADMIN_PASSWORD);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        authenticated = true;
        markMustChange = true;
      }
    }

    if (!authenticated) {
      return res.status(401).json({
        error: 'Invalid email or password. If this is your first login, use Activate Account with an administrator invitation code.'
      });
    }

    clearRateLimit(rlKey);
    const userRecord = await resolveUserRecord(email, { allowExternal: Boolean(userData) });
    if (markMustChange && !userData?.passwordHash) {
      await docRef.set({ mustChangePassword: true }, { merge: true });
      userRecord.mustChangePassword = true;
    }

    setSessionCookie(req, res, email);
    res.json({ success: true, user: userRecord });
  } catch (err) {
    console.error('[Auth Login Error]:', err);
    res.status(500).json({ error: 'Unable to complete sign-in.' });
  }
});

// First-Time Account Activation via Administrator Invite Code
app.post('/api/auth/activate', async (req, res) => {
  try {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const inviteCode = String((req.body && req.body.inviteCode) || '').trim().toUpperCase();
    const password = String((req.body && req.body.password) || '');
    const rlKey = `activate:${req.ip || 'unknown'}:${email}`;

    if (!checkRateLimit(rlKey)) {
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
    if (!data.inviteCodeHash || !data.inviteCodeSalt) {
      return res.status(403).json({ error: 'No active invitation code for this account. Contact your administrator.' });
    }
    if (data.inviteExpiresAt && Date.now() > Date.parse(data.inviteExpiresAt)) {
      return res.status(403).json({ error: 'Invitation code has expired. Request a new code from your administrator.' });
    }
    if (!verifySecret(inviteCode, data.inviteCodeSalt, data.inviteCodeHash)) {
      return res.status(401).json({ error: 'Invalid invitation code.' });
    }

    const { salt, hash } = hashSecret(password);
    await docRef.set({
      email,
      passwordHash: hash,
      passwordSalt: salt,
      mustChangePassword: false,
      inviteCodeHash: null,
      inviteCodeSalt: null,
      inviteExpiresAt: null,
      activatedAt: new Date().toISOString(),
      lastActive: new Date().toISOString()
    }, { merge: true });

    clearRateLimit(rlKey);
    const userRecord = await resolveUserRecord(email, { allowExternal: true });
    setSessionCookie(req, res, email);
    res.json({ success: true, user: userRecord });
  } catch (err) {
    console.error('[Auth Activate Error]:', err);
    res.status(500).json({ error: 'Unable to activate account.' });
  }
});

// Optional Google Sign-In Verification (when GOOGLE_OAUTH_CLIENT_ID is configured)
app.post('/api/auth/google', async (req, res) => {
  try {
    if (!CONFIG.GOOGLE_OAUTH_CLIENT_ID) {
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
    if (tokenInfo.aud !== CONFIG.GOOGLE_OAUTH_CLIENT_ID || tokenInfo.email_verified !== 'true') {
      return res.status(401).json({ error: 'Invalid Google sign-in token.' });
    }

    const email = String(tokenInfo.email || '').toLowerCase().trim();
    const snap = await col('users').doc(email).get();
    if (!snap.exists && !isAllowedDomainEmail(email)) {
      return res.status(403).json({
        error: `Access denied for ${email}. Allowed domains: ${CONFIG.ALLOWED_DOMAINS.join(', ')}.`
      });
    }

    const userRecord = await resolveUserRecord(email, { allowExternal: snap.exists });
    setSessionCookie(req, res, email);
    res.json({ success: true, user: userRecord });
  } catch (err) {
    console.error('[Google Auth Error]:', err);
    res.status(500).json({ error: 'Google sign-in failed.' });
  }
});

// Sign Out
app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ success: true });
});

// Enforce app-level session authentication on all remaining application and API routes
async function requireAuthorizedDomainUser(req, res, next) {
  const isApi = req.path.startsWith('/api/');
  const email = extractAuthenticatedEmail(req);

  if (!email) {
    if (isApi) return res.status(401).json({ error: 'Authentication required. Please sign in.', loginUrl: '/login' });
    const nextParam = encodeURIComponent(req.originalUrl || '/');
    return res.redirect(`/login?next=${nextParam}`);
  }

  try {
    const snap = await col('users').doc(email).get();
    if (!snap.exists && !isAllowedDomainEmail(email)) {
      clearSessionCookie(req, res);
      if (isApi) {
        return res.status(403).json({
          error: `Access denied for ${email}. Allowed domains: ${CONFIG.ALLOWED_DOMAINS.join(', ')}.`
        });
      }
      return res.status(403).send(
        `Access denied. Your account must belong to one of the authorized domains (${CONFIG.ALLOWED_DOMAINS.join(', ')}).`
      );
    }

    req.authEmail = email;
    req.authUser = await resolveUserRecord(email, { allowExternal: snap.exists });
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
    const { salt, hash } = hashSecret(newPassword);
    await col('users').doc(req.authUser.email).set({
      passwordHash: hash,
      passwordSalt: salt,
      mustChangePassword: false,
      passwordUpdatedAt: new Date().toISOString()
    }, { merge: true });
    res.json({ success: true });
  } catch (err) {
    console.error('[Change Password Error]:', err);
    res.status(500).json({ error: 'Unable to update password.' });
  }
});

// ============================================================================
// 3. STATIC ROUTES (/ AND /simulator)
// ============================================================================

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/simulator', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'simulator.html'));
});

// ============================================================================
// 4. DIRECT STREAMING MEDIA UPLOAD & AUTHENTICATED PRIVATE MEDIA PROXY
// ============================================================================

const ALLOWED_MEDIA_MIME_PREFIXES = ['video/', 'image/'];

app.post('/api/upload-media', upload.single('file'), async (req, res) => {
  try {
    requireAdmin(req.authUser);

    if (!req.file) {
      return res.status(400).json({ error: 'No media file attached.' });
    }
    if (!ALLOWED_MEDIA_MIME_PREFIXES.some(p => (req.file.mimetype || '').startsWith(p))) {
      return res.status(400).json({ error: 'Only image and video uploads are allowed.' });
    }

    const folder = (req.body.folder || 'media').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeName = `${Date.now()}_${req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const objectPath = `${folder}/${safeName}`;

    const bucket = storage.bucket(CONFIG.GCS_BUCKET_NAME);
    const [bucketExists] = await bucket.exists();
    if (!bucketExists) {
      await storage.createBucket(CONFIG.GCS_BUCKET_NAME, {
        location: CONFIG.GCP_LOCATION,
        storageClass: 'STANDARD',
        iamConfiguration: {
          uniformBucketLevelAccess: { enabled: true },
          publicAccessPrevention: 'enforced'
        }
      });
    }

    const blob = bucket.file(objectPath);
    await blob.save(req.file.buffer, {
      contentType: req.file.mimetype,
      resumable: false,
      metadata: {
        cacheControl: 'private, max-age=86400',
        metadata: {
          uploadedBy: req.authUser.email
        }
      }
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
  }
});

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
// 5. UNIFIED RPC GATEWAY (/api/rpc)
// ============================================================================

async function getInternalSystemConfig() {
  const snap = await col('settings').doc('system_config').get();
  const base = snap.exists ? snap.data() : {};
  return {
    gcpProjectId: base.gcpProjectId || CONFIG.GCP_PROJECT_ID,
    gcpLocation: base.gcpLocation || CONFIG.GCP_LOCATION,
    cloudRunUrl: base.cloudRunUrl || CONFIG.CLOUD_RUN_RAD_AI_URL,
    simulatorUrl: '/simulator',
    googleApiKey: process.env.GOOGLE_API_KEY || base.googleApiKey || '',
    gcsBucketName: base.gcsBucketName || CONFIG.GCS_BUCKET_NAME,
    canvasBaseUrl: base.canvasBaseUrl || '',
    canvasApiToken: process.env.CANVAS_API_TOKEN || base.canvasApiToken || '',
    minPassingScore: Number(base.minPassingScore) || CONFIG.DEFAULT_PASSING_SCORE,
    escalationEmail: base.escalationEmail || 'clinical.staff@nyimaging.com',
    vertexModel: base.vertexModel || CONFIG.VERTEX_MODEL
  };
}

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
      hasGoogleApiKey: Boolean(fullCfg.googleApiKey),
      hasCanvasApiToken: Boolean(fullCfg.canvasApiToken)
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
    questions: (exam.questions || []).map(q => ({
      q: q.q,
      options: q.options || []
    }))
  };
}

const rpcHandlers = {
  // --- Identity & Roles ---
  async getUserRole(args, user) {
    return user;
  },

  async getAllUserRoles(args, user) {
    requireAdminOrManager(user);
    const snap = await col('users').get();
    const map = {};
    snap.forEach(doc => {
      const d = doc.data();
      map[doc.id] = {
        role: d.role || 'End User',
        createdDate: d.createdDate || 'N/A',
        lastActive: d.lastActive || 'N/A',
        hasPassword: Boolean(d.passwordHash && d.passwordSalt),
        hasPendingInvite: Boolean(d.inviteCodeHash && d.inviteExpiresAt && Date.now() < Date.parse(d.inviteExpiresAt))
      };
    });
    return map;
  },

  async updateUserRole(args, user) {
    requireAdmin(user);
    const [targetEmail, newRole] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      throw new Error('Valid user email is required.');
    }
    if (!VALID_ROLES.includes(newRole)) {
      throw new Error(`Invalid role: ${newRole}`);
    }
    if (clean === user.email && newRole !== 'Admin') {
      throw new Error('Cannot demote your own active Admin account.');
    }

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() : {};
    await docRef.set({
      ...existing,
      email: clean,
      role: newRole,
      createdDate: existing.createdDate || new Date().toLocaleDateString(),
      lastModifiedBy: user.email,
      lastModifiedAt: new Date().toISOString()
    }, { merge: true });
    return { success: true, email: clean, role: newRole };
  },

  async setUserPassword(args, user) {
    requireAdmin(user);
    const [targetEmail, newPassword] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    const pwd = String(newPassword || '');
    if (!clean || !clean.includes('@')) throw new Error('Valid user email is required.');
    if (pwd.length < 10) throw new Error('Password must be at least 10 characters long.');

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() : {};
    const { salt, hash } = hashSecret(pwd);
    await docRef.set({
      email: clean,
      role: existing.role || 'End User',
      createdDate: existing.createdDate || new Date().toLocaleDateString(),
      passwordHash: hash,
      passwordSalt: salt,
      mustChangePassword: false,
      inviteCodeHash: null,
      inviteCodeSalt: null,
      inviteExpiresAt: null,
      passwordUpdatedAt: new Date().toISOString(),
      lastModifiedBy: user.email
    }, { merge: true });
    return { success: true, email: clean };
  },

  async generateUserInvite(args, user) {
    requireAdmin(user);
    const [targetEmail, role] = args;
    const clean = String(targetEmail || '').trim().toLowerCase();
    const assignedRole = VALID_ROLES.includes(role) ? role : 'End User';
    if (!clean || !clean.includes('@')) throw new Error('Valid user email is required.');

    const rawCode = `RAD-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const { salt, hash } = hashSecret(rawCode);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const docRef = col('users').doc(clean);
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() : {};
    await docRef.set({
      email: clean,
      role: existing.role || assignedRole,
      createdDate: existing.createdDate || new Date().toLocaleDateString(),
      inviteCodeHash: hash,
      inviteCodeSalt: salt,
      inviteExpiresAt: expiresAt,
      invitedBy: user.email,
      invitedAt: new Date().toISOString()
    }, { merge: true });

    return { success: true, email: clean, inviteCode: rawCode, expiresAt };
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
      // Upgrade migrated legacy RADMANAGEMENT branding to Radiology Enterprise Training Hub / Radiology Management LLC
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

  async saveUiTextConfig(args, user) {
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
    return merged;
  },

  async getSystemSettings(args, user) {
    const fullCfg = await getInternalSystemConfig();
    return sanitizeSystemSettingsForRole(fullCfg, user);
  },

  async saveSystemSettings(args, user) {
    requireAdmin(user);
    const [newSettings] = args;
    const incoming = newSettings || {};
    const current = await getInternalSystemConfig();
    const merged = {
      ...current,
      gcpProjectId: incoming.gcpProjectId || current.gcpProjectId,
      gcpLocation: incoming.gcpLocation || current.gcpLocation,
      cloudRunUrl: incoming.cloudRunUrl !== undefined ? incoming.cloudRunUrl : current.cloudRunUrl,
      gcsBucketName: incoming.gcsBucketName || current.gcsBucketName,
      canvasBaseUrl: incoming.canvasBaseUrl !== undefined ? incoming.canvasBaseUrl : current.canvasBaseUrl,
      minPassingScore: Number(incoming.minPassingScore) || current.minPassingScore,
      escalationEmail: incoming.escalationEmail !== undefined ? incoming.escalationEmail : current.escalationEmail,
      vertexModel: incoming.vertexModel || current.vertexModel,
      googleApiKey: (incoming.googleApiKey && String(incoming.googleApiKey).trim())
        ? String(incoming.googleApiKey).trim()
        : current.googleApiKey,
      canvasApiToken: (incoming.canvasApiToken && String(incoming.canvasApiToken).trim())
        ? String(incoming.canvasApiToken).trim()
        : current.canvasApiToken,
      simulatorUrl: '/simulator',
      updatedAt: new Date().toISOString(),
      updatedBy: user.email
    };
    await col('settings').doc('system_config').set(merged, { merge: true });
    return sanitizeSystemSettingsForRole(merged, user);
  },

  async getSimulatorUrl() {
    return '/simulator';
  },

  async getSimulatorSettings(args, user) {
    return rpcHandlers.getSystemSettings(args, user);
  },

  async saveSimulatorSettings(args, user) {
    return rpcHandlers.saveSystemSettings(args, user);
  },

  // --- Knowledge Taxonomy & SOP Sections ---
  async getKnowledgeTree() {
    const snap = await col('taxonomy').doc('knowledge_tree').get();
    if (snap.exists && snap.data().tree) return snap.data().tree;
    const defaultTree = getDefaultTaxonomy();
    await col('taxonomy').doc('knowledge_tree').set({ tree: defaultTree, updatedAt: new Date().toISOString() });
    return defaultTree;
  },

  async saveKnowledgeTree(args, user) {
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

  async saveFullSectionData(args, user) {
    requireAdmin(user);
    const [sectionKey, fullData] = args;
    if (!sectionKey || typeof sectionKey !== 'string') throw new Error('Section key required.');
    const docId = encodeSectionDocId(sectionKey);
    const payload = {
      ...(fullData || {}),
      _sectionKey: sectionKey,
      lastUpdated: new Date().toISOString(),
      updatedBy: user.email
    };
    await col('sections').doc(docId).set(payload);
    return { success: true };
  },

  // --- Pathways & Assignments ---
  async getTrainingPathways() {
    const snap = await col('pathways').get();
    if (!snap.empty) return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const seed = getDefaultPathways();
    for (const p of seed) await col('pathways').doc(p.id).set(p);
    return seed;
  },

  async saveTrainingPathway(args, user) {
    requireAdminOrManager(user);
    const [pathway] = args;
    const id = pathway.id || `pw_${Date.now()}`;
    pathway.id = id;
    pathway.lastUpdated = new Date().toISOString();
    await col('pathways').doc(id).set(pathway);
    return rpcHandlers.getTrainingPathways();
  },

  async deleteTrainingPathway(args, user) {
    requireAdminOrManager(user);
    const [pwId] = args;
    await col('pathways').doc(pwId).delete();
    return rpcHandlers.getTrainingPathways();
  },

  async bulkAssignPathway(args, user) {
    requireAdminOrManager(user);
    const [emailList, pathwayId] = args;
    if (!Array.isArray(emailList) || !pathwayId) throw new Error('Email list and pathway ID required.');
    const existingSnap = await col('assignments').where('pathwayId', '==', pathwayId).get();
    const existingEmails = new Set(existingSnap.docs.map(d => d.data().userEmail));

    let count = 0;
    const rejected = [];
    for (const raw of emailList) {
      const email = String(raw || '').trim().toLowerCase();
      if (!email) continue;
      if (!isAllowedDomainEmail(email)) {
        rejected.push(email);
        continue;
      }
      if (!existingEmails.has(email)) {
        await col('assignments').add({
          userEmail: email,
          pathwayId,
          assignedBy: user.email,
          assignedDate: new Date().toLocaleDateString(),
          status: 'in_progress'
        });
        existingEmails.add(email);
        count++;
      }
    }
    if (rejected.length && count === 0) {
      throw new Error(`Rejected non-authorized domain email(s): ${rejected.join(', ')}`);
    }
    return { success: true, count, rejected };
  },

  // --- Exams & Accreditation ---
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

  async saveExam(args, user) {
    requireAdminOrManager(user);
    const [examData] = args;
    const id = examData.id || `exam_${Date.now()}`;
    examData.id = id;
    examData.lastUpdated = new Date().toISOString();
    await col('exams').doc(id).set(examData);
    return rpcHandlers.getExams([], user);
  },

  async deleteExam(args, user) {
    requireAdminOrManager(user);
    const [examId] = args;
    await col('exams').doc(examId).delete();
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
      const a = doc.data();
      const pw = pathways.find(p => p.id === a.pathwayId);
      if (!pw) return;

      const missing = (pw.prerequisites || []).filter(pid => !passedPathwayIds.includes(pid));
      const unlocked = missing.length === 0;
      const matched = exams.filter(e => e.pathwayId === pw.id || e.id === pw.examId);

      matched.forEach(exam => {
        const examAttempts = results.filter(r => r.examId === exam.id || r.pathwayId === pw.id);
        const passedAttempt = examAttempts.find(r => r.passed);
        const latestAttempt = passedAttempt || examAttempts[0] || null;
        list.push({
          exam,
          pathway: pw,
          assignment: a,
          latestScore: latestAttempt ? latestAttempt.score : null,
          passed: latestAttempt ? Boolean(latestAttempt.passed) : false,
          unlocked,
          missingPrerequisites: missing,
          status: !unlocked
            ? 'Locked by Prerequisite'
            : (latestAttempt ? (latestAttempt.passed ? 'Passed' : 'Retake Required') : 'Pending')
        });
      });
    });

    return list;
  },

  async submitExamResult(args, user) {
    const [pathwayId, examId, selectedAnswers] = args;
    if (!examId) throw new Error('Exam ID is required.');
    if (!Array.isArray(selectedAnswers)) throw new Error('Submitted answers must be an array.');

    const examSnap = await col('exams').doc(examId).get();
    let exam = examSnap.exists ? { id: examSnap.id, ...examSnap.data() } : null;
    if (!exam) {
      exam = getDefaultExams().find(e => e.id === examId) || null;
    }
    if (!exam) throw new Error('Assessment not found.');

    const questions = Array.isArray(exam.questions) ? exam.questions : [];
    if (!questions.length || selectedAnswers.length !== questions.length) {
      throw new Error('Please answer all questions before submitting.');
    }

    let correctCount = 0;
    for (let i = 0; i < questions.length; i++) {
      const answerIdx = parseInt(selectedAnswers[i], 10);
      if (isNaN(answerIdx) || answerIdx < 0 || answerIdx >= (questions[i].options || []).length) {
        throw new Error('Please answer all questions before submitting.');
      }
      if (answerIdx === Number(questions[i].correct)) {
        correctCount++;
      }
    }

    const cfg = await getInternalSystemConfig();
    const passingThreshold = Number(exam.passingScore) || cfg.minPassingScore || CONFIG.DEFAULT_PASSING_SCORE;
    const score = Math.round((correctCount / questions.length) * 100);
    const passed = score >= passingThreshold;

    const expDate = new Date();
    expDate.setDate(expDate.getDate() + 365);

    const record = {
      userEmail: user.email,
      pathwayId: pathwayId || exam.pathwayId || '',
      examId: exam.id,
      score: `${score}%`,
      numericScore: score,
      correctCount,
      totalQuestions: questions.length,
      passed,
      courseId: 'CRS-NYI-802',
      assignmentId: `ASN-${exam.id}`,
      certifiedDate: new Date().toISOString(),
      expirationDate: expDate.toISOString(),
      status: passed ? 'Passed & Accredited' : 'Retake Required',
      timestamp: new Date().toISOString()
    };

    await col('canvas_sync').add(record);
    return record;
  },

  // --- DOPS Evaluations ---
  async submitDopsEvaluation(args, user) {
    requireAdminOrManager(user);
    const [dopsData] = args;
    const traineeEmail = String((dopsData && dopsData.traineeEmail) || '').toLowerCase().trim();
    if (!isAllowedDomainEmail(traineeEmail)) {
      throw new Error(`Trainee email must belong to an authorized domain (${CONFIG.ALLOWED_DOMAINS.join(', ')}).`);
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
    return { success: true, record };
  },

  // --- AI Knowledge Base ---
  async getAiKnowledgeBase() {
    const snap = await col('ai_knowledge_base').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async saveAiKnowledgeItem(args, user) {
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
    return rpcHandlers.getAiKnowledgeBase();
  },

  async deleteAiKnowledgeItem(args, user) {
    requireAdminOrManager(user);
    const [id] = args;
    await col('ai_knowledge_base').doc(id).delete();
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

  async createRestorePoint(args, user) {
    requireAdmin(user);
    const [label] = args;
    const [taxonomy, pathways, exams, aiKb, uiText, sectionsSnap] = await Promise.all([
      rpcHandlers.getKnowledgeTree(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user),
      rpcHandlers.getAiKnowledgeBase(),
      rpcHandlers.getUiTextConfig(),
      col('sections').get()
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
        exams: exams.length
      },
      snapshot: { taxonomy, sections, pathways, exams, aiKb, uiText }
    });

    return rpcHandlers.listRestorePoints([], user);
  },

  async restoreFromSnapshot(args, user) {
    requireAdmin(user);
    const [rpId] = args;
    const snapDoc = await col('restore_points').doc(rpId).get();
    if (!snapDoc.exists) throw new Error('Restore point not found.');
    const data = snapDoc.data();
    const snap = data.snapshot;

    if (snap.taxonomy) await rpcHandlers.saveKnowledgeTree([snap.taxonomy], user);
    if (snap.uiText) await rpcHandlers.saveUiTextConfig([snap.uiText], user);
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

    return { success: true, restoredLabel: data.label };
  },

  async deleteRestorePoint(args, user) {
    requireAdmin(user);
    const [rpId] = args;
    await col('restore_points').doc(rpId).delete();
    return rpcHandlers.listRestorePoints([], user);
  },

  // --- Cloud TTS & Gemini Script / Scenario Drafting ---
  async synthesizeGoogleAiVoice(args) {
    const [scriptText, voiceName] = args;
    if (!scriptText || !scriptText.trim()) throw new Error('Script text cannot be empty.');
    const cleanText = scriptText.replace(/\[pause\s+(\d+)s?\]/gi, '... ');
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
    const prompt =
      `You are the Clinical Imaging Training Director for RADMANAGEMENT LLC.\n` +
      `Target Module: "${sectionTitle}"\nDirectives:\n${rawDirectives || ''}\n` +
      `Draft a concise 3 to 5 step screen-recording voiceover script with [pause 4s] markers after user actions. Output plain text only.`;

    if (settings.googleApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${settings.vertexModel}:generateContent?key=${settings.googleApiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
      });
      const json = await res.json();
      if (json.candidates && json.candidates[0]) {
        return json.candidates[0].content.parts[0].text.trim();
      }
    }

    return `Step 1: Open ${sectionTitle} and locate the patient record in the modality worklist. [pause 4s]\n` +
           `Step 2: Cross-reference patient MRN and order accession against Onco EMR. [pause 3s]\n` +
           `Step 3: Complete image acquisition reconciliation and deliver study to INFINITT PACS archive. [pause 2s]`;
  },

  // --- Clinical Simulator Scenarios & Telemetry ---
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

  async saveDecisionScenario(args, user) {
    requireAdmin(user);
    const [sc] = args;
    const id = sc.id || `sc_${Date.now()}`;
    sc.id = id;
    sc.lastModified = new Date().toISOString();
    sc.modifiedBy = user.email;
    await col('scenarios').doc(id).set(sc);
    return rpcHandlers.getDecisionScenarios();
  },

  async deleteDecisionScenario(args, user) {
    requireAdmin(user);
    const [id] = args;
    await col('scenarios').doc(id).delete();
    return rpcHandlers.getDecisionScenarios();
  },

  async submitScenarioDecisionStep(args, user) {
    const [arg0, arg1, arg2, arg3] = args;
    // Support both [scenarioId, stepId, choiceId] and legacy [ignoredUserEmail, scenarioId, stepId, choiceId]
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

  async submitSimulatorFinalResult(args, user) {
    const [arg0, arg1, arg2, arg3] = args;
    const hasLegacyPrefix = args.length >= 4;
    const scenarioId = hasLegacyPrefix ? arg1 : arg0;
    const scorePct = Number(hasLegacyPrefix ? arg2 : arg1) || 0;
    const passed = Boolean(hasLegacyPrefix ? arg3 : arg2);

    const record = {
      userEmail: user.email,
      pathwayId: `pw_sim_${scenarioId}`,
      examId: `sim_${scenarioId}`,
      score: `${scorePct}%`,
      numericScore: scorePct,
      passed,
      courseId: 'SIM-RADMGMT-101',
      assignmentId: `SIM-${scenarioId}`,
      certifiedDate: new Date().toISOString(),
      status: passed ? 'Simulation Accredited' : 'Simulation Retake Required',
      timestamp: new Date().toISOString()
    };
    await col('canvas_sync').add(record);
    return record;
  },

  async getSimulatorAnalytics(args, user) {
    requireAdminOrManager(user);
    const snap = await col('scenario_logs').limit(300).get();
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

  // --- Dashboard & Bulk Sync ---
  async getDashboardData(args, user) {
    const isAdminUser = user.role === 'Admin';
    const isMgr = isAdminUser || user.role === 'Manager';
    const [resultsSnap, assignSnap, pathways, exams, roles, dopsSnap, restorePoints, systemSettings] = await Promise.all([
      isMgr ? col('canvas_sync').limit(200).get() : col('canvas_sync').where('userEmail', '==', user.email).get(),
      isMgr ? col('assignments').get() : col('assignments').where('userEmail', '==', user.email).get(),
      rpcHandlers.getTrainingPathways(),
      rpcHandlers.getExams([], user),
      isMgr ? rpcHandlers.getAllUserRoles(args, user) : Promise.resolve({}),
      isMgr ? col('dops_evaluations').limit(100).get() : col('dops_evaluations').where('traineeEmail', '==', user.email).get(),
      isAdminUser ? rpcHandlers.listRestorePoints([], user) : Promise.resolve([]),
      rpcHandlers.getSystemSettings([], user)
    ]);

    const results = resultsSnap.docs.map(d => d.data());
    const userFailMap = {};
    if (isMgr) {
      results.forEach(r => {
        if (r.passed === false) userFailMap[r.userEmail] = (userFailMap[r.userEmail] || 0) + 1;
      });
    }

    return {
      currentUser: user,
      roles,
      assignments: assignSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      examResults: results,
      dopsEvaluations: dopsSnap.docs.map(d => d.data()),
      flaggedUsers: isMgr ? Object.keys(userFailMap).filter(e => userFailMap[e] >= 2) : [],
      pathways,
      exams,
      restorePoints,
      systemSettings,
      simulatorUrl: '/simulator',
      cloudRunUrl: systemSettings.cloudRunUrl
    };
  },

  async syncAllAppDataToFirestore(args, user) {
    requireAdmin(user);
    const [payload] = args;
    if (payload.taxonomy) await rpcHandlers.saveKnowledgeTree([payload.taxonomy], user);
    if (payload.sections) {
      for (const k of Object.keys(payload.sections)) {
        await rpcHandlers.saveFullSectionData([k, payload.sections[k]], user);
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

  async importFullBackup(args, user) {
    requireAdmin(user);
    const [payload] = args;
    if (!payload || typeof payload !== 'object') throw new Error('Invalid backup payload.');
    const stats = { taxonomy: false, sections: 0, pathways: 0, exams: 0, assignments: 0, users: 0, dops: 0, scenarios: 0 };

    if (payload.taxonomy) {
      await rpcHandlers.saveKnowledgeTree([payload.taxonomy], user);
      stats.taxonomy = true;
    }
    if (payload.sections && typeof payload.sections === 'object') {
      for (const k of Object.keys(payload.sections)) {
        await rpcHandlers.saveFullSectionData([k, payload.sections[k]], user);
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
    if (Array.isArray(payload.scenarios)) {
      for (const s of payload.scenarios) {
        if (s && s.id) {
          await col('simulator_scenarios').doc(s.id).set(s, { merge: true });
          stats.scenarios++;
        }
      }
    }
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
    const result = await rpcHandlers[fnName](Array.isArray(args) ? args : [], req.authUser);
    res.json({ result });
  } catch (err) {
    const status = (err.message || '').startsWith('Unauthorized') ? 403 : 500;
    console.error(`[RPC Error: ${req.body && req.body.fnName}]:`, err);
    res.status(status).json({ error: err.message || 'Server error' });
  }
});

// ============================================================================
// 6. DEFAULT SEED HELPERS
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
    nav_simulator: 'Clinical Simulator',
    nav_recorder: 'Media Studio',
    nav_dashboard: 'Management Suite',
    hdr_pathways_title: 'Clinical Training Pathways',
    hdr_pathways_desc: 'Structured curriculum sequences aligning Onco EMR, INFINITT RIS, and PACS operational competencies.',
    hdr_exams_title: 'Accredited Clinical Assessments',
    hdr_exams_desc: 'Competency exams assigned to your profile. Complete assessments to earn verified clinical credentials.',
    hdr_recorder_title: 'Clinical Media Studio & Capture',
    hdr_recorder_desc: 'Record Onco EMR & INFINITT PACS walkthroughs directly in-browser with AI voice narration and timeline editing.',
    hdr_dash_title: 'Radiology Enterprise Training Hub — Administration & Governance Suite',
    hdr_dash_desc: 'Manage pathway assignments, user access, restore points, system settings, and compliance audit logs.'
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
      questions: [
        {
          q: 'What is strictly required prior to advancing an Onco EMR order status to Scheduled?',
          options: ['Demographic & Insurance Verification', 'Image Auto-routing', 'PACS Re-indexing'],
          correct: 0
        }
      ]
    }
  ];
}

function generateDefaultSectionData(secKey) {
  return {
    breadcrumb: `Sections > ${secKey}`,
    title: secKey,
    highlights: `Department operating standards, quality assurance guidelines, and compliance rules for ${secKey}.`,
    videos: [],
    documents: [{ title: `${secKey} Protocol SOP.pdf`, url: '#', desc: 'Official department reference manual.' }],
    links: [{ title: 'Radiology Enterprise Training Hub', url: 'https://radtraining.org', desc: 'Radiology Management LLC Training Portal.' }],
    textSections: [
      { title: 'Clinical Operating Steps', content: '1. Match patient identity across Onco EMR and INFINITT RIS/PACS.\n2. Verify eGFR lab cutoffs prior to IV contrast.\n3. Reconcile accession number with modality worklist.' }
    ]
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
    console.log(`Radiology Enterprise Training Hub (Radiology Management LLC) listening on port ${PORT}`);
  });
}

module.exports = {
  app,
  CONFIG,
  VALID_ROLES,
  isAllowedDomainEmail,
  extractAuthenticatedEmail,
  encodeSectionDocId,
  sanitizeSystemSettingsForRole,
  sanitizeExamForRole,
  rpcHandlers
};
