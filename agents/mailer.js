import fs from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import {
  SKILL_TIER_LABELS,
  classifySkillTierHeuristic,
  compareJobsByPriority,
} from './scraper.js';

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

const IGNORED_EMAIL_PATTERNS = [
  /noreply/i,
  /no-reply/i,
  /donotreply/i,
  /do-not-reply/i,
  /example\.com$/i,
  /sentry\.io$/i,
  /wixpress\.com$/i,
  /^privacy@/i,
  /^abuse@/i,
  /^support@.*greenhouse/i,
];

const PREFERRED_HR_PREFIX =
  /^(hr|careers?|jobs?|recruit(?:ing|ment)?|talent|hiring|intern(?:ships)?|people|hello|team|founder)/i;

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Extracts a likely HR or recruiter email address from a job description.
 */
export function extractHrEmail(text = '') {
  const matches = String(text || '').match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  if (!matches || !matches.length) return null;

  const valid = [...new Set(matches.map((e) => e.trim()))].filter(
    (email) => !IGNORED_EMAIL_PATTERNS.some((re) => re.test(email))
  );
  if (!valid.length) return null;

  const preferred = valid.find((email) => PREFERRED_HR_PREFIX.test(email));
  return preferred || valid[0];
}

export function isBrevoConfigured() {
  const key = process.env.BREVO_API_KEY;
  return Boolean(key && key.trim() && !key.includes('your_brevo'));
}

export function getMailerTransportMode() {
  return isBrevoConfigured() ? 'brevo-https' : 'nodemailer-smtp';
}

/**
 * Returns true if Brevo HTTPS API or SMTP credentials + sender/alert recipient are configured.
 */
export function isMailerConfigured() {
  const sender = process.env.SMTP_EMAIL;
  const pass = process.env.SMTP_APP_PASSWORD;
  const to = process.env.ALERT_TO_EMAIL;
  const hasSender = Boolean(sender && !sender.includes('your_gmail'));
  const hasRecipient = Boolean(to && !to.includes('your_alert_recipient'));
  const hasAuth = isBrevoConfigured() || Boolean(pass && !pass.includes('your_16_char'));
  return hasSender && hasRecipient && hasAuth;
}

function createTransporter() {
  const user = process.env.SMTP_EMAIL;
  const pass = process.env.SMTP_APP_PASSWORD;
  if (!user || !pass || user.includes('your_gmail') || pass.includes('your_16_char')) {
    throw new Error('SMTP_EMAIL or SMTP_APP_PASSWORD is missing or unconfigured in .env.');
  }

  if (process.env.SMTP_HOST) {
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user, pass },
    });
  }

  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });
}

function getAppBaseUrl(overrideUrl = '') {
  const url =
    process.env.APP_BASE_URL ||
    overrideUrl ||
    process.env.BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    'http://localhost:3000';
  return String(url).replace(/\/+$/, '');
}

/**
 * Sends email via Brevo HTTPS API (port 443, Render-safe) if BREVO_API_KEY is present,
 * falling back to nodemailer SMTP when running locally.
 */
async function sendMailMessage({
  fromName = 'AI Job Hunter',
  to,
  replyTo,
  subject,
  html,
  text,
  attachments = [],
}) {
  const senderEmail = process.env.SMTP_EMAIL;
  if (!senderEmail || senderEmail.includes('your_gmail')) {
    throw new Error('SMTP_EMAIL sender address is missing or unconfigured in .env.');
  }

  if (isBrevoConfigured()) {
    const payload = {
      sender: { name: fromName, email: senderEmail },
      to: [{ email: to }],
      subject,
    };
    if (replyTo) {
      payload.replyTo = { email: replyTo };
    }
    if (html) payload.htmlContent = html;
    if (text) payload.textContent = text;

    if (attachments.length) {
      payload.attachment = await Promise.all(
        attachments.map(async (att) => {
          const buf = await fs.readFile(path.resolve(att.path));
          return {
            name: att.filename || path.basename(att.path),
            content: buf.toString('base64'),
          };
        })
      );
    }

    const res = await fetch(BREVO_API_URL, {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY.trim(),
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const rawBody = await res.text();
    if (!res.ok) {
      throw new Error(`Brevo API error (${res.status}): ${rawBody || res.statusText}`);
    }

    let data = {};
    try {
      data = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      data = {};
    }
    const messageId = data.messageId || `brevo-${Date.now()}`;
    console.log(
      `[Mailer][Brevo] Delivered via HTTPS (status=${res.status}, messageId=${messageId}, to=${to})`
    );

    return {
      messageId,
      status: res.status,
      transport: 'brevo-https',
    };
  }

  const transporter = createTransporter();
  const info = await transporter.sendMail({
    from: `"${fromName}" <${senderEmail}>`,
    replyTo,
    to,
    subject,
    html,
    text,
    attachments,
  });

  return {
    messageId: info.messageId,
    transport: 'nodemailer-smtp',
  };
}

/**
 * Sends an HTML email alert for newly discovered eligible jobs with one-click
 * "Yes, Tailor Resume & Apply" approval buttons.
 */
export async function sendNewJobsAlertEmail({
  jobs = [],
  baseUrl = '',
  approvalSecret = '',
  isTest = false,
}) {
  const to = process.env.ALERT_TO_EMAIL;
  if (!to || to.includes('your_alert_recipient')) {
    throw new Error('ALERT_TO_EMAIL is missing or unconfigured in .env.');
  }
  if (!approvalSecret || approvalSecret.includes('change_this')) {
    throw new Error('APPROVAL_SECRET must be configured in .env before sending approval links.');
  }

  const cleanBase = getAppBaseUrl(baseUrl);

  const sortedJobs = [...jobs].sort(compareJobsByPriority);

  const jobCardsHtml = sortedJobs
    .map((job) => {
      const ev = job.evaluation || {};
      const matched = (ev.matchedSkills || []).join(', ') || 'None detected';
      const missing = (ev.missingSkillsToLearn || []).join(', ') || 'None';
      const checklistHtml = (ev.revisionChecklist || [])
        .map((item) => `<li style="margin-bottom:4px;">${escapeHtml(item)}</li>`)
        .join('');
      const approveUrl = `${cleanBase}/api/approve-apply/${encodeURIComponent(
        job.id
      )}?token=${encodeURIComponent(approvalSecret)}`;
      const directLinkHtml = job.applyUrl
        ? `<a href="${escapeHtml(job.applyUrl)}" style="display:inline-block;background:#262626;color:#f3f3f3;border:1px solid #444;text-decoration:none;font-weight:600;padding:10px 14px;border-radius:7px;font-size:13px;margin-left:8px;">Direct Portal / Source Link</a>`
        : '';

      const isNcr = Boolean(job.isDelhiNCR || ev.isDelhiNCR);
      const stipend = ev.stipendOrSalary || job.stipendOrSalary || job.stipend || 'Paid - Not Disclosed';
      const hasPPO = Boolean(ev.hasPPO || job.hasPPO);
      const ppoDetails = ev.ppoDetails || job.ppoDetails || '';
      const skillTier = ev.skillTier || job.skillTier || classifySkillTierHeuristic(job.title, job.description);
      const tierLabel = SKILL_TIER_LABELS[skillTier] || SKILL_TIER_LABELS.TIER_1_JAVA_WEB;
      const priorityScore = ev.priorityScore ?? job.priorityScore ?? ev.fitScore ?? 0;

      const tierStyle =
        skillTier === 'TIER_1_JAVA_WEB'
          ? 'background:#2ec4b626;color:#2ec4b6;border:1px solid #2ec4b680;'
          : skillTier === 'TIER_2_TESTING_QA'
            ? 'background:#f4a26126;color:#f4a261;border:1px solid #f4a26180;'
            : 'background:#3f3f4640;color:#a1a1aa;border:1px solid #52525b;';

      const badgesHtml = [
        `<span style="${tierStyle}padding:3px 9px;border-radius:999px;font-weight:700;font-size:11px;margin-right:6px;">${escapeHtml(tierLabel)}</span>`,
        isNcr
          ? `<span style="background:#e6394626;color:#ff858f;border:1px solid #e6394680;padding:3px 9px;border-radius:999px;font-weight:700;font-size:11px;margin-right:6px;">NCR Priority</span>`
          : '',
        job.isWalkIn
          ? `<span style="background:#f4a26126;color:#f4a261;border:1px solid #f4a26180;padding:3px 9px;border-radius:999px;font-weight:700;font-size:11px;margin-right:6px;">Walk-In Drive</span>`
          : '',
        `<span style="background:#262626;color:#e4e4e7;border:1px solid #3f3f46;padding:3px 9px;border-radius:999px;font-weight:600;font-size:11px;margin-right:6px;">${escapeHtml(stipend)}</span>`,
        hasPPO
          ? `<span style="background:#2ec4b622;color:#2ec4b6;border:1px solid #2ec4b666;padding:3px 9px;border-radius:999px;font-weight:700;font-size:11px;">PPO Available${
              ppoDetails ? ` (${escapeHtml(ppoDetails.slice(0, 45))})` : ''
            }</span>`
          : '',
      ]
        .filter(Boolean)
        .join('');

      return `
        <div style="background:#1a1a1a;border:1px solid #2e2e2e;border-radius:10px;padding:18px;margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;">
            <h2 style="margin:0;color:#ffffff;font-size:18px;">${escapeHtml(job.title)}</h2>
            <div style="white-space:nowrap;">
              <span style="background:#e6394626;color:#ff99a1;border:1px solid #e6394666;padding:4px 10px;border-radius:999px;font-weight:bold;font-size:12px;margin-right:6px;">
                Priority: ${priorityScore}/100
              </span>
              <span style="background:#2ec4b622;color:#2ec4b6;border:1px solid #2ec4b666;padding:4px 10px;border-radius:999px;font-weight:bold;font-size:12px;">
                Fit: ${ev.fitScore ?? 0}/100
              </span>
            </div>
          </div>
          <div style="margin:0 0 8px 0;">${badgesHtml}</div>
          <p style="margin:0 0 8px 0;color:#a1a1aa;font-size:14px;">
            <strong>${escapeHtml(job.company)}</strong> &bull; ${escapeHtml(job.location)}
            ${job.batchEligibility ? ` &bull; Batch: ${escapeHtml(job.batchEligibility)}` : ''}
            ${job.driveDateTime ? ` &bull; <span style="color:#f4a261;">Drive: ${escapeHtml(job.driveDateTime)}</span>` : ''}
            ${job.deadline && !job.isWalkIn ? ` &bull; <span style="color:#f4a261;">Deadline: ${escapeHtml(job.deadline)}</span>` : ''}
            ${job.source ? ` &bull; ${escapeHtml(job.source)}` : ''}
          </p>
          <p style="margin:0 0 6px 0;color:#d4d4d8;font-size:13px;">
            <strong style="color:#2ec4b6;">Matched Skills:</strong> ${escapeHtml(matched)}
          </p>
          <p style="margin:0 0 10px 0;color:#d4d4d8;font-size:13px;">
            <strong style="color:#ff99a1;">Missing Skills:</strong> ${escapeHtml(missing)}
          </p>
          ${
            checklistHtml
              ? `<div style="margin-bottom:14px;color:#d4d4d8;font-size:13px;">
                  <strong>Revision Checklist:</strong>
                  <ul style="margin:6px 0 0 18px;padding:0;">${checklistHtml}</ul>
                 </div>`
              : ''
          }
          <a href="${approveUrl}"
             style="display:inline-block;background:#e63946;color:#ffffff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:7px;font-size:14px;">
            Yes, Tailor Resume &amp; Apply
          </a>
          ${directLinkHtml}
        </div>`;
    })
    .join('');

  const subjectPrefix = isTest ? '[TEST ALERT] ' : '';
  const subject = `${subjectPrefix}${sortedJobs.length} New Eligible Job${
    sortedJobs.length === 1 ? '' : 's'
  } Found — Job Hunter Agent`;

  const html = `
    <div style="background:#111111;color:#f3f3f3;font-family:'Segoe UI',Arial,sans-serif;padding:24px;">
      <div style="max-width:680px;margin:0 auto;">
        <h1 style="margin:0 0 6px 0;font-size:20px;color:#ffffff;">
          AI Job Hunter &mdash; ${isTest ? 'Test Alert' : 'New Eligible Matches (NCR Prioritized)'}
        </h1>
        <p style="margin:0 0 12px 0;color:#a1a1aa;font-size:14px;">
          Click <strong>Yes, Tailor Resume &amp; Apply</strong> on any card to run ATS optimization, generate your 1-page tailored PDF, and auto-send via HR email or launch browser autofill.
        </p>
        <p style="margin:0 0 20px 0;font-size:13px;">
          <a href="${escapeHtml(cleanBase)}" style="color:#e63946;font-weight:700;text-decoration:none;">Open Job Hunter Dashboard &rarr;</a>
        </p>
        ${jobCardsHtml}
      </div>
    </div>`;

  const info = await sendMailMessage({
    fromName: 'AI Job Hunter',
    to,
    subject,
    html,
  });

  return {
    messageId: info.messageId,
    status: info.status,
    transport: info.transport,
    to,
    jobCount: sortedJobs.length,
  };
}

/**
 * Sends a brief hourly heartbeat email when a scan finds 0 new eligible jobs or walk-ins.
 */
export async function sendHeartbeatEmail({
  scanAt = new Date().toISOString(),
  triggerType = 'cron',
  rawTotal = 0,
  schedule = '0 * * * *',
  nextScanAt = '',
  baseUrl = '',
} = {}) {
  const to = process.env.ALERT_TO_EMAIL;
  if (!to || to.includes('your_alert_recipient')) {
    throw new Error('ALERT_TO_EMAIL is missing or unconfigured in .env.');
  }

  const cleanBase = getAppBaseUrl(baseUrl);
  const formattedTime = new Date(scanAt).toLocaleString();
  const formattedNext = nextScanAt ? new Date(nextScanAt).toLocaleString() : 'Next scheduled hour';

  const html = `
    <div style="background:#111111;color:#f3f3f3;font-family:'Segoe UI',Arial,sans-serif;padding:24px;">
      <div style="max-width:600px;margin:0 auto;background:#1a1a1a;border:1px solid #2e2e2e;border-radius:10px;padding:20px;">
        <h2 style="margin:0 0 8px 0;color:#ffffff;font-size:18px;">Job Hunter Hourly Update: No new jobs for this hour</h2>
        <p style="margin:0 0 10px 0;color:#a1a1aa;font-size:14px;">
          Your automated scanner ran cleanly and checked <strong>${rawTotal}</strong> listings across India, Delhi NCR, Superset off-campus, and Walk-In sources. All paid eligible matches were already seen and tracked in <code>data/jobs.json</code>.
        </p>
        <p style="margin:0 0 14px 0;color:#d4d4d8;font-size:13px;">
          <strong>Scan Time:</strong> ${escapeHtml(formattedTime)} (${escapeHtml(triggerType)})<br/>
          <strong>Schedule:</strong> ${escapeHtml(schedule)}<br/>
          <strong>Next Scan:</strong> ${escapeHtml(formattedNext)}
        </p>
        <a href="${escapeHtml(cleanBase)}" style="color:#e63946;font-weight:700;text-decoration:none;font-size:13px;">Open Job Hunter Dashboard &rarr;</a>
      </div>
    </div>`;

  const info = await sendMailMessage({
    fromName: 'AI Job Hunter',
    to,
    subject: 'Job Hunter Hourly Update: No new jobs for this hour',
    html,
  });

  return {
    messageId: info.messageId,
    status: info.status,
    transport: info.transport,
    to,
    heartbeat: true,
    scanAt,
  };
}

/**
 * Sends a personalized cold-application email directly to an extracted HR/recruiter email
 * with the tailored 1-page PDF resume attached.
 */
export async function sendColdApplicationEmail({ toEmail, job, profile, pdfPath, tailoredSummary }) {
  const fileName = path.basename(pdfPath);

  const subject = `Application for ${job.title} — ${profile.name} (${profile.education?.degree || 'B.Tech CSE'} ${profile.education?.graduationYear || 2027})`;

  const bodyText = [
    `Dear Hiring Team at ${job.company},`,
    '',
    `I am writing to express my interest in the ${job.title} opening (${job.location || 'Remote / India'}).`,
    '',
    tailoredSummary || profile.baselineSummary,
    '',
    `Key Highlights:`,
    `- Education: ${profile.education?.degree || 'B.Tech in Computer Science'} (${profile.education?.university || 'AKTU'}, ${profile.education?.graduationYear || 2027} Batch, ${profile.education?.cgpa || 6.7} CGPA)`,
    `- Core Stack: ${(profile.coreStack || []).slice(0, 10).join(', ')}`,
    `- GitHub: ${profile.github}`,
    profile.phone ? `- Phone: ${profile.phone}` : '',
    '',
    `I have attached my tailored 1-page resume (${fileName}) for your review. I would welcome the opportunity to discuss how I can contribute to ${job.company}.`,
    '',
    `Best regards,`,
    profile.name,
    profile.email,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const info = await sendMailMessage({
    fromName: profile.name,
    replyTo: profile.email || process.env.SMTP_EMAIL,
    to: toEmail,
    subject,
    text: bodyText,
    attachments: [
      {
        filename: fileName,
        path: path.resolve(pdfPath),
        contentType: 'application/pdf',
      },
    ],
  });

  return {
    messageId: info.messageId,
    status: info.status,
    transport: info.transport,
    toEmail,
    fileName,
  };
}
