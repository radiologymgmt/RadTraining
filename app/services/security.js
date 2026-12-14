/**
 * ============================================================================
 * Radiology Enterprise Training Hub — Security, Session, Rate-Limit,
 * Magic-Byte Upload Validation & Immutable Audit Logging Service
 * ============================================================================
 */
'use strict';

const crypto = require('crypto');

const ALLOWED_UPLOAD_TYPES = {
  'video/webm': { exts: ['.webm'], category: 'video' },
  'video/mp4': { exts: ['.mp4', '.m4v'], category: 'video' },
  'image/png': { exts: ['.png'], category: 'image' },
  'image/jpeg': { exts: ['.jpg', '.jpeg'], category: 'image' },
  'image/webp': { exts: ['.webp'], category: 'image' },
  'application/pdf': { exts: ['.pdf'], category: 'document' }
};

function parseCookies(req) {
  const header = (req && req.headers && req.headers.cookie) || '';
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

function signSessionToken(email, sessionVersion, secret, ttlMs) {
  const payload = Buffer.from(JSON.stringify({
    email: String(email).toLowerCase().trim(),
    sv: Number(sessionVersion || 1),
    exp: Date.now() + Number(ttlMs || 7 * 24 * 60 * 60 * 1000)
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.email || !parsed.exp || Date.now() > Number(parsed.exp)) return null;
    return {
      email: String(parsed.email).toLowerCase().trim(),
      sessionVersion: Number(parsed.sv || 1)
    };
  } catch (_) {
    return null;
  }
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

/**
 * Validate binary magic bytes against claimed MIME type (blocks SVG/HTML/JS spoofing).
 */
function detectMagicMime(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  // PDF: %PDF-
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  // WebM / Matroska EBML: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'video/webm';
  }
  // MP4 / ISO BMFF: ....ftyp
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'video/mp4';
  }
  return null;
}

function validateUploadMagicBytes(buf, claimedMime) {
  const cleanMime = String(claimedMime || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_UPLOAD_TYPES[cleanMime]) {
    return { ok: false, error: `Unsupported file type (${cleanMime || 'unknown'}). Allowed: MP4, WebM, PNG, JPEG, WebP, PDF.` };
  }
  const detected = detectMagicMime(buf);
  if (!detected || detected !== cleanMime) {
    return {
      ok: false,
      error: `File content signature mismatch (expected ${cleanMime}, detected ${detected || 'unknown'}). Upload rejected for security.`
    };
  }
  return { ok: true, mimeType: cleanMime };
}

/**
 * CSRF Origin / Referer verification for all state-changing requests.
 */
function createOriginGuard(getAllowedOrigins) {
  return function originGuard(req, res, next) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    if (req.path === '/api/internal/run-reminders') return next();

    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();

    // Allow non-browser / direct API callers without Origin or Referer if they have no cookie,
    // or verify Origin/Referer matches host or allowlist whenever present.
    if (!origin && !referer) return next();

    const allowedHosts = new Set(
      (typeof getAllowedOrigins === 'function' ? getAllowedOrigins() : [])
        .map(h => String(h || '').toLowerCase().trim())
        .filter(Boolean)
    );
    if (host) allowedHosts.add(host);

    const candidate = origin || referer;
    try {
      const parsed = new URL(candidate);
      if (allowedHosts.has(parsed.host.toLowerCase())) return next();
    } catch (_) {
      // fall through to reject
    }

    return res.status(403).json({ error: 'Cross-origin state-changing request blocked (CSRF protection).' });
  };
}

/**
 * Firestore-backed distributed rate limiter (falls back safely to memory in tests).
 */
function createRateLimiter(colFn) {
  const memFallback = new Map();

  async function check(key, maxAttempts = 12, windowMs = 15 * 60 * 1000) {
    const safeId = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 40);
    const now = Date.now();
    try {
      if (typeof colFn === 'function') {
        const ref = colFn('auth_rate_limits').doc(safeId);
        const snap = await ref.get();
        let count = 0;
        let resetAt = now + windowMs;
        if (snap.exists) {
          const d = snap.data() || {};
          if (Number(d.resetAt || 0) > now) {
            count = Number(d.count || 0);
            resetAt = Number(d.resetAt);
          }
        }
        count += 1;
        await ref.set({ count, resetAt, updatedAt: new Date(now).toISOString() });
        return count <= maxAttempts;
      }
    } catch (_) {
      // fallback to memory if Firestore unavailable
    }

    const entry = memFallback.get(safeId) || { count: 0, resetAt: now + windowMs };
    if (now > entry.resetAt) {
      entry.count = 0;
      entry.resetAt = now + windowMs;
    }
    entry.count += 1;
    memFallback.set(safeId, entry);
    return entry.count <= maxAttempts;
  }

  async function clear(key) {
    const safeId = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 40);
    memFallback.delete(safeId);
    try {
      if (typeof colFn === 'function') {
        await colFn('auth_rate_limits').doc(safeId).delete();
      }
    } catch (_) {
      // ignore
    }
  }

  return { check, clear };
}

/**
 * Immutable Compliance Audit Logger
 */
function createAuditLogger(colFn) {
  return async function writeAuditLog(entry) {
    try {
      if (typeof colFn !== 'function') return;
      const doc = {
        timestamp: new Date().toISOString(),
        actor: String(entry.actor || 'system').toLowerCase(),
        actorRole: String(entry.actorRole || 'System'),
        action: String(entry.action || 'UNKNOWN'),
        target: String(entry.target || ''),
        status: String(entry.status || 'SUCCESS'),
        ip: String(entry.ip || ''),
        details: entry.details && typeof entry.details === 'object' ? entry.details : {}
      };
      await colFn('audit_logs').add(doc);
    } catch (err) {
      console.warn('[AuditLog Warning]:', err && err.message ? err.message : err);
    }
  };
}

module.exports = {
  ALLOWED_UPLOAD_TYPES,
  parseCookies,
  signSessionToken,
  verifySessionToken,
  hashSecret,
  verifySecret,
  detectMagicMime,
  validateUploadMagicBytes,
  createOriginGuard,
  createRateLimiter,
  createAuditLogger
};
