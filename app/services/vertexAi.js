/**
 * ============================================================================
 * Radiology Enterprise Training Hub — Native Vertex AI Gemini Service
 *
 * Uses Cloud Run runtime service account ADC (roles/aiplatform.user) to call
 * Vertex AI Gemini (gemini-2.5-flash) with zero plaintext API keys in Firestore.
 * Falls back cleanly to x-goog-api-key header if GOOGLE_API_KEY env var is set.
 * ============================================================================
 */
'use strict';

async function getMetadataAccessToken() {
  try {
    const resp = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' } }
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    return data && data.access_token ? data.access_token : null;
  } catch (_) {
    return null;
  }
}

async function draftNarrationScript({ projectId, location, model, sectionTitle, rawDirectives, apiKey }) {
  const targetModel = (!model || model === 'gemini-1.5-flash') ? 'gemini-2.5-flash' : model;
  const prompt =
    `You are the Clinical Imaging Training Director for Radiology Management LLC (Radiology Enterprise Training Hub).\n` +
    `Target Module: "${sectionTitle}"\nDirectives:\n${rawDirectives || ''}\n` +
    `Draft a concise 3 to 5 step screen-recording voiceover script with [pause 4s] markers and optional [00:00] chapter timestamps after user actions. Output plain text only.`;

  // 1. Prefer native Vertex AI via IAM ADC (no API key required)
  const accessToken = await getMetadataAccessToken();
  if (accessToken && projectId) {
    const loc = location || 'us-east1';
    const vertexUrl = `https://${loc}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(targetModel)}:generateContent`;
    try {
      const res = await fetch(vertexUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }]
        })
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text.trim();
      }
    } catch (err) {
      console.warn('[Vertex AI fallback]:', err.message);
    }
  }

  // 2. Fallback: Gemini REST API with x-goog-api-key header (never query string!)
  const key = process.env.GOOGLE_API_KEY || apiKey || '';
  if (key) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key
        },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text.trim();
      }
    } catch (err) {
      console.warn('[Gemini API fallback]:', err.message);
    }
  }

  // 3. Deterministic clinical script fallback
  return `[00:00] Step 1: Open ${sectionTitle} and locate the patient record in the modality worklist. [pause 4s]\n` +
         `[00:15] Step 2: Cross-reference patient MRN and order accession against Onco EMR. [pause 3s]\n` +
         `[00:30] Step 3: Complete image acquisition reconciliation and verify study delivery to INFINITT PACS archive. [pause 2s]`;
}

module.exports = { draftNarrationScript };
