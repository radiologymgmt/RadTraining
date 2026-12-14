/**
 * ============================================================================
 * Radiology Enterprise Training Hub — Notifications & Canvas LMS Sync Service
 *
 * Supports:
 *   1. Email delivery via SendGrid API (SENDGRID_API_KEY) or SMTP
 *      (SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS) with graceful no-op
 *      when credentials are not yet provisioned.
 *   2. Canvas LMS grade passback via Secret Manager / env CANVAS_API_TOKEN.
 * ============================================================================
 */
'use strict';

let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch (_) {
  nodemailer = null;
}

function getEmailProviderStatus() {
  if (process.env.SENDGRID_API_KEY) return { configured: true, provider: 'sendgrid' };
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    return { configured: true, provider: 'smtp' };
  }
  return { configured: false, provider: 'none' };
}

async function sendEmail({ to, subject, text, html }) {
  const recipients = Array.isArray(to) ? to.filter(Boolean) : [to].filter(Boolean);
  if (!recipients.length) return { sent: false, reason: 'No recipients' };

  const fromEmail = process.env.MAIL_FROM || 'noreply@radtraining.org';
  const fromName = 'Radiology Enterprise Training Hub — Radiology Management LLC';

  if (process.env.SENDGRID_API_KEY) {
    const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        personalizations: [{ to: recipients.map(email => ({ email })) }],
        from: { email: fromEmail, name: fromName },
        subject,
        content: [
          { type: 'text/plain', value: text || '' },
          ...(html ? [{ type: 'text/html', value: html }] : [])
        ]
      })
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`SendGrid delivery failed (HTTP ${resp.status}): ${body.slice(0, 200)}`);
    }
    return { sent: true, provider: 'sendgrid', recipients };
  }

  if (nodemailer && process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
      }
    });
    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: recipients.join(', '),
      subject,
      text,
      html
    });
    return { sent: true, provider: 'smtp', recipients };
  }

  return { sent: false, provider: 'none', reason: 'Email transport not configured (set SMTP_* or SENDGRID_API_KEY).' };
}

async function sendInviteEmail(email, inviteCode, activationUrl) {
  return sendEmail({
    to: email,
    subject: 'Invitation: Radiology Enterprise Training Hub (Radiology Management LLC)',
    text: `You have been invited to the Radiology Enterprise Training Hub (Radiology Management LLC).\n\nActivate your account here:\n${activationUrl}\n\nInvitation Code: ${inviteCode}\n(Valid for 7 days.)`
  });
}

async function sendAssignmentEmail(email, pathwayTitle, dueDate) {
  const dueLine = dueDate ? `\nTarget Due Date: ${dueDate}` : '';
  return sendEmail({
    to: email,
    subject: `New Training Assignment: ${pathwayTitle}`,
    text: `A clinical training pathway has been assigned to your Radiology Enterprise Training Hub profile.\n\nPathway: ${pathwayTitle}${dueLine}\n\nSign in at https://radtraining.org to begin.`
  });
}

async function sendEscalationEmail(escalationEmail, traineeEmail, examTitle, failureCount) {
  if (!escalationEmail) return { sent: false, reason: 'No escalation email configured' };
  return sendEmail({
    to: escalationEmail,
    subject: `Compliance Escalation: Multiple Assessment Failures (${traineeEmail})`,
    text: `Compliance Escalation Alert — Radiology Enterprise Training Hub\n\nTrainee: ${traineeEmail}\nAssessment: ${examTitle}\nTotal Failed Attempts: ${failureCount}\n\nPlease review in Management Suite at https://radtraining.org.`
  });
}

async function syncGradeToCanvas({ canvasBaseUrl, canvasApiToken, courseId, assignmentId, userEmail, score }) {
  if (!canvasBaseUrl || !canvasApiToken || !courseId || !assignmentId) {
    return { synced: false, reason: 'Canvas LMS credentials or course mapping not configured.' };
  }
  const base = String(canvasBaseUrl).replace(/\/+$/, '');
  try {
    // Look up Canvas user by login/email
    const lookupRes = await fetch(
      `${base}/api/v1/courses/${encodeURIComponent(courseId)}/search_users?search_term=${encodeURIComponent(userEmail)}`,
      { headers: { Authorization: `Bearer ${canvasApiToken}` } }
    );
    if (!lookupRes.ok) return { synced: false, reason: `Canvas lookup HTTP ${lookupRes.status}` };
    const users = await lookupRes.json();
    const matched = Array.isArray(users) && users.find(u =>
      String(u.login_id || u.email || '').toLowerCase() === String(userEmail).toLowerCase()
    );
    if (!matched) return { synced: false, reason: `Canvas user not found for ${userEmail}` };

    const putRes = await fetch(
      `${base}/api/v1/courses/${encodeURIComponent(courseId)}/assignments/${encodeURIComponent(assignmentId)}/submissions/${encodeURIComponent(matched.id)}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${canvasApiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ submission: { posted_grade: String(score) } })
      }
    );
    return { synced: putRes.ok, status: putRes.status };
  } catch (err) {
    return { synced: false, reason: err.message };
  }
}

module.exports = {
  getEmailProviderStatus,
  sendEmail,
  sendInviteEmail,
  sendAssignmentEmail,
  sendEscalationEmail,
  syncGradeToCanvas
};
