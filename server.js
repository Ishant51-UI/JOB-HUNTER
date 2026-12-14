import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import express from 'express';
import cors from 'cors';
import cron from 'node-cron';
import multer from 'multer';
import mammoth from 'mammoth';

import {
  searchJobs,
  searchWalkInDrives,
  scrapeJobUrl,
  classifyRoleTypeHeuristic,
  makeJobId,
  normalizeJobUrl,
  normalizeTitleCompanyKey,
} from './agents/scraper.js';
import { evaluateJob } from './agents/evaluator.js';
import { tailorResume } from './agents/resumeTailor.js';
import { launchAndAutofill } from './agents/applier.js';
import { getGeminiModel, isGeminiConfigured } from './agents/geminiClient.js';
import {
  UPLOADED_RESUME_DIR,
  UPLOADED_RESUME_META_PATH,
  loadUploadedResumeMeta,
  buildBaselineResumeText,
} from './agents/atsOptimizer.js';
import {
  extractHrEmail,
  isMailerConfigured,
  getMailerTransportMode,
  sendNewJobsAlertEmail,
  sendHeartbeatEmail,
  sendColdApplicationEmail,
} from './agents/mailer.js';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const APP_BASE_URL = (
  process.env.APP_BASE_URL ||
  process.env.BASE_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  `http://localhost:${PORT}`
).replace(/\/+$/, '');
const CRON_SCHEDULE = process.env.CRON_SCHEDULE || '0 * * * *';

const ROOT_DIR = process.cwd();
const PROFILE_PATH = path.resolve(ROOT_DIR, 'profile', 'master_profile.json');
const DATA_DIR = path.resolve(ROOT_DIR, 'data');
const JOBS_STORE_PATH = path.resolve(DATA_DIR, 'jobs.json');
const CRON_STATUS_PATH = path.resolve(DATA_DIR, 'cron_status.json');
const OUTPUT_DIR = path.resolve(ROOT_DIR, 'output');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');

/**
 * Ensures data/, output/, and profile/uploaded_resume/ exist across ephemeral restarts
 * (e.g. Render redeploys), and initializes baseline resume metadata from master_profile.json
 * if no uploaded resume exists yet.
 */
async function ensureRuntimeEnvironment() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await fs.mkdir(UPLOADED_RESUME_DIR, { recursive: true });

  try {
    await fs.access(JOBS_STORE_PATH);
  } catch {
    await fs.writeFile(JOBS_STORE_PATH, '[]', 'utf-8');
  }

  const existingMeta = await loadUploadedResumeMeta();
  if (!existingMeta) {
    try {
      const profileRaw = await fs.readFile(PROFILE_PATH, 'utf-8');
      const profile = JSON.parse(profileRaw);
      const extractedText = buildBaselineResumeText(profile);
      const baselineMeta = {
        fileName: 'master_profile.json',
        originalName: 'master_profile.json (Auto-Initialized Baseline)',
        fileType: 'PROFILE',
        filePath: PROFILE_PATH,
        uploadedAt: new Date().toISOString(),
        charCount: extractedText.length,
        preview: extractedText.slice(0, 320),
        extractedText,
        isDefaultBaseline: true,
      };
      await fs.writeFile(UPLOADED_RESUME_META_PATH, JSON.stringify(baselineMeta, null, 2), 'utf-8');
      console.log('[Startup] Initialized baseline resume text from profile/master_profile.json');
    } catch (err) {
      console.warn('[Startup] Could not auto-initialize baseline resume:', err.message);
    }
  }
}

await ensureRuntimeEnvironment();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADED_RESUME_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `base_resume_${Date.now()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.pdf' || ext === '.docx') {
      cb(null, true);
    } else {
      cb(new Error('Only .pdf and .docx resume files are supported.'));
    }
  },
});

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));
app.use('/output', express.static(OUTPUT_DIR));

function computeNextScanIso(schedule, fromDate = new Date()) {
  const parts = String(schedule || '').trim().split(/\s+/);
  const next = new Date(fromDate.getTime());
  next.setSeconds(0, 0);

  if (parts.length >= 2) {
    const minField = parts[0];
    if (minField.startsWith('*/')) {
      const step = Math.max(1, Number(minField.slice(2)) || 60);
      const curMin = next.getMinutes();
      const nextMin = Math.floor(curMin / step) * step + step;
      next.setMinutes(nextMin);
      return next.toISOString();
    }
    const targetMin = /^\d+$/.test(minField) ? Number(minField) : 0;
    if (parts[1] === '*') {
      if (next.getMinutes() >= targetMin) {
        next.setHours(next.getHours() + 1);
      }
      next.setMinutes(targetMin);
      return next.toISOString();
    }
  }

  next.setHours(next.getHours() + 1, 0, 0, 0);
  return next.toISOString();
}

const SCAN_LOCK_TTL_MS = 3 * 60 * 1000;

const cronState = {
  active: false,
  schedule: CRON_SCHEDULE,
  scanStartedAt: null,
  lastScanAt: null,
  nextScanAt: computeNextScanIso(CRON_SCHEDULE),
  lastTriggerType: null,
  lastRawCount: 0,
  lastNewEligibleCount: 0,
  lastEmailSent: false,
  lastError: null,
};

function isScanLockActive() {
  if (!cronState.scanStartedAt) return false;
  const elapsed = Date.now() - Number(cronState.scanStartedAt);
  if (elapsed >= SCAN_LOCK_TTL_MS || Number.isNaN(elapsed)) {
    console.warn(`[Cron] Scan lock auto-expired after ${Math.round(elapsed / 1000)}s; resetting.`);
    cronState.scanStartedAt = null;
    return false;
  }
  return true;
}

async function loadCronStatus() {
  try {
    const raw = await fs.readFile(CRON_STATUS_PATH, 'utf-8');
    const saved = JSON.parse(raw);
    Object.assign(cronState, saved, {
      schedule: CRON_SCHEDULE,
      scanStartedAt: null,
    });
  } catch {
    // No prior cron_status.json yet
  }
}

async function saveCronStatus() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(CRON_STATUS_PATH, JSON.stringify(cronState, null, 2), 'utf-8');
}

await loadCronStatus();

async function loadProfile() {
  const raw = await fs.readFile(PROFILE_PATH, 'utf-8');
  return JSON.parse(raw);
}

async function loadJobs() {
  try {
    const raw = await fs.readFile(JOBS_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveJobs(jobs) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(JOBS_STORE_PATH, JSON.stringify(jobs, null, 2), 'utf-8');
}

async function upsertJobs(newRecords) {
  const existing = await loadJobs();
  const byId = new Map(existing.map((j) => [j.id, j]));
  for (const record of newRecords) {
    const prev = byId.get(record.id) || {};
    byId.set(record.id, {
      ...prev,
      ...record,
      normalizedUrl: record.normalizedUrl || prev.normalizedUrl || normalizeJobUrl(record.applyUrl || record.sourceUrl),
      dedupeKey: record.dedupeKey || prev.dedupeKey || normalizeTitleCompanyKey(record.title, record.company),
      emailedAt: record.emailedAt ?? prev.emailedAt ?? null,
    });
  }
  const merged = Array.from(byId.values()).sort((a, b) => {
    const aNcr = Boolean(a.isDelhiNCR || a.evaluation?.isDelhiNCR);
    const bNcr = Boolean(b.isDelhiNCR || b.evaluation?.isDelhiNCR);
    if (aNcr !== bNcr) return aNcr ? -1 : 1;
    const scoreDiff = (b.evaluation?.fitScore || 0) - (a.evaluation?.fitScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(b.scrapedAt || '').localeCompare(String(a.scrapedAt || ''));
  });
  await saveJobs(merged);
  return merged;
}

function computeStats(jobs) {
  const eligible = jobs.filter((j) => j.evaluation?.eligible);
  const tech = eligible.filter((j) => (j.evaluation?.roleCategory || j.roleType) === 'Tech');
  const semiTech = eligible.filter((j) => (j.evaluation?.roleCategory || j.roleType) === 'Semi-Tech');
  const ncrCount = eligible.filter((j) => j.isDelhiNCR || j.evaluation?.isDelhiNCR).length;
  const walkInCount = eligible.filter((j) => j.isWalkIn).length;
  const eligibleTotal = eligible.length || 0;
  return {
    total: jobs.length,
    eligibleCount: eligible.length,
    rejectedCount: jobs.length - eligible.length,
    ncrCount,
    walkInCount,
    techCount: tech.length,
    semiTechCount: semiTech.length,
    techPercent: eligibleTotal ? Math.round((tech.length / eligibleTotal) * 100) : 0,
    semiTechPercent: eligibleTotal ? Math.round((semiTech.length / eligibleTotal) * 100) : 0,
  };
}

/**
 * Shared pipeline for scraping, deduplicating against data/jobs.json BEFORE Gemini,
 * evaluating brand-new jobs, and automatically sending alert or heartbeat emails.
 */
async function runJobScanPipeline({
  query = 'Software Engineer Intern 2027',
  location = 'All India',
  limit = 10,
  sources = {
    supersetOffCampus: true,
    internshala: true,
    indeedIndia: true,
    indiaTechBoards: true,
    walkIns: true,
    naukri: false,
  },
  dedupeAgainstStore = true,
  sendEmailOnScan = false,
  triggerType = 'manual',
} = {}) {
  const profile = await loadProfile();
  const existingJobs = dedupeAgainstStore ? await loadJobs() : [];

  const { jobs: scrapedJobs, warnings, sourceCounts } = await searchJobs({
    query,
    location,
    limit,
    sources,
    existingJobs,
  });

  const rawTotal = Object.values(sourceCounts || {}).reduce((acc, s) => acc + (s?.raw || 0), 0);

  const evaluated = [];
  const evalWarnings = [...warnings];

  for (const job of scrapedJobs) {
    try {
      const evaluation = await evaluateJob(job, profile);
      evaluated.push({
        ...job,
        isDelhiNCR: Boolean(job.isDelhiNCR || evaluation.isDelhiNCR),
        stipendOrSalary: evaluation.stipendOrSalary || job.stipendOrSalary || job.stipend,
        hasPPO: Boolean(job.hasPPO || evaluation.hasPPO),
        ppoDetails: evaluation.ppoDetails || job.ppoDetails || '',
        emailedAt: null,
        evaluation,
      });
    } catch (err) {
      evalWarnings.push(`Evaluation failed for "${job.title}": ${err.message}`);
    }
  }

  const newEligible = evaluated
    .filter((j) => j.evaluation?.eligible)
    .sort((a, b) => {
      if (Boolean(a.isDelhiNCR) !== Boolean(b.isDelhiNCR)) return a.isDelhiNCR ? -1 : 1;
      return (b.evaluation?.fitScore || 0) - (a.evaluation?.fitScore || 0);
    });
  const rejectedCount = evaluated.length - newEligible.length;
  if (sourceCounts.indeedIndia) {
    console.log(
      `[Server][Indeed India] Raw=${sourceCounts.indeedIndia.raw} | PassedDedupe=${sourceCounts.indeedIndia.afterDedupe ?? sourceCounts.indeedIndia.filtered}`
    );
  }
  console.log(
    `[Server][Scan] Sources=${JSON.stringify(sourceCounts)} | BrandNew=${scrapedJobs.length} | Evaluated=${evaluated.length} | Eligible=${newEligible.length} | Rejected=${rejectedCount}`
  );

  let allJobs = await upsertJobs(evaluated);

  let emailResult = null;
  if (sendEmailOnScan && isMailerConfigured()) {
    const scanAt = new Date().toISOString();
    const toEmail = newEligible.filter((j) => !j.emailedAt);

    if (toEmail.length > 0) {
      if (process.env.APPROVAL_SECRET && !process.env.APPROVAL_SECRET.includes('change_this')) {
        try {
          emailResult = await sendNewJobsAlertEmail({
            jobs: toEmail,
            baseUrl: APP_BASE_URL,
            approvalSecret: process.env.APPROVAL_SECRET,
          });
          const emailedAt = new Date().toISOString();
          allJobs = await upsertJobs(toEmail.map((j) => ({ ...j, emailedAt })));
          console.log(`[Cron][Mailer] Sent HTML alert email for ${toEmail.length} new eligible job(s) and marked emailedAt.`);
        } catch (err) {
          evalWarnings.push(`Alert email failed: ${err.message}`);
          console.error('[Cron][Mailer] Alert email failed:', err.message);
        }
      } else {
        evalWarnings.push('APPROVAL_SECRET not configured; skipped sending approval alert email.');
      }
    } else {
      try {
        emailResult = await sendHeartbeatEmail({
          scanAt,
          triggerType,
          rawTotal,
          schedule: CRON_SCHEDULE,
          nextScanAt: computeNextScanIso(CRON_SCHEDULE),
          baseUrl: APP_BASE_URL,
        });
        console.log('[Cron][Mailer] Sent heartbeat email: No new jobs for this hour.');
      } catch (err) {
        evalWarnings.push(`Heartbeat email failed: ${err.message}`);
        console.error('[Cron][Mailer] Heartbeat email failed:', err.message);
      }
    }
  }

  return {
    rawTotal,
    addedCount: evaluated.length,
    eligibleAddedCount: newEligible.length,
    rejectedAddedCount: rejectedCount,
    sourceCounts,
    emailResult,
    jobs: allJobs,
    stats: computeStats(allJobs),
    warnings: evalWarnings,
  };
}

/**
 * Shared automated India + Superset + Walk-In scan runner used by both hourly cron
 * and the dashboard "Run Scan Now" button. Logs timestamps to console & data/cron_status.json.
 */
async function executeScheduledScan(triggerType = 'cron') {
  if (isScanLockActive()) {
    throw new Error('A scheduled or manual scan is already in progress.');
  }

  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  cronState.scanStartedAt = startedAtMs;
  cronState.lastTriggerType = triggerType;
  cronState.lastError = null;
  await saveCronStatus();

  console.log(
    `[Cron][${triggerType.toUpperCase()}] Triggered at ${startedAtIso} (schedule="${CRON_SCHEDULE}")`
  );

  try {
    const result = await runJobScanPipeline({
      query: 'Software Engineer Intern 2027 Delhi NCR',
      location: 'All India',
      limit: 12,
      sources: {
        supersetOffCampus: true,
        internshala: true,
        indeedIndia: true,
        indiaTechBoards: true,
        walkIns: true,
        naukri: true,
      },
      dedupeAgainstStore: true,
      sendEmailOnScan: true,
      triggerType,
    });

    cronState.lastScanAt = new Date().toISOString();
    cronState.nextScanAt = computeNextScanIso(CRON_SCHEDULE);
    cronState.lastRawCount = result.rawTotal || 0;
    cronState.lastNewEligibleCount = result.eligibleAddedCount || 0;
    cronState.lastEmailSent = Boolean(result.emailResult);
    cronState.lastError = null;
    return {
      ...result,
      cron: {
        ...cronState,
        inProgress: false,
      },
    };
  } catch (err) {
    cronState.lastScanAt = new Date().toISOString();
    cronState.nextScanAt = computeNextScanIso(CRON_SCHEDULE);
    cronState.lastError = err.message;
    throw err;
  } finally {
    cronState.scanStartedAt = null;
    await saveCronStatus().catch(() => {});
  }
}

/**
 * Shared one-click execution pipeline for GET /api/approve-apply/:jobId and POST /api/apply/:jobId:
 * 1) Ensures ATS-optimized 1-page PDF resume exists (generating if missing)
 * 2) Sends HR cold-application email if an HR/recruiter email is found in the JD
 * 3) Otherwise launches persistent Playwright Chromium autofill and pauses for review
 */
async function executeApproveAndApply(jobId) {
  const jobs = await loadJobs();
  let job = jobs.find((j) => j.id === jobId);
  if (!job) {
    const err = new Error(`Job "${jobId}" not found.`);
    err.statusCode = 404;
    throw err;
  }

  const profile = await loadProfile();

  // 1. Auto-run ATS optimizer & generate tailored 1-page PDF if not already generated
  let needsTailor = !job.tailoring?.pdfPath;
  if (!needsTailor) {
    try {
      await fs.access(job.tailoring.pdfPath);
    } catch {
      needsTailor = true;
    }
  }

  if (needsTailor) {
    const tailoring = await tailorResume(job, profile);
    job = { ...job, tailoring };
    await upsertJobs([job]);
  }

  // 2. Check for HR/recruiter email in the job description
  const hrEmail = extractHrEmail(job.description || '');
  const canSendEmail = Boolean(
    process.env.SMTP_EMAIL &&
      process.env.SMTP_APP_PASSWORD &&
      !process.env.SMTP_EMAIL.includes('your_gmail')
  );

  let report;
  if (hrEmail && canSendEmail) {
    const emailInfo = await sendColdApplicationEmail({
      toEmail: hrEmail,
      job,
      profile,
      pdfPath: job.tailoring.pdfPath,
      tailoredSummary: job.tailoring?.tailoredData?.tailoredSummary,
    });
    report = {
      status: 'Applied via Email',
      method: 'email',
      hrEmailSentTo: hrEmail,
      messageId: emailInfo.messageId,
      pdfPath: job.tailoring.pdfPath,
      publicUrl: job.tailoring.publicUrl,
      atsAnalysis: job.tailoring.atsAnalysis,
      message: `Sent tailored resume (${emailInfo.fileName}) directly to HR email: ${hrEmail}`,
    };
  } else {
    if (!job.applyUrl) {
      const err = new Error(
        hrEmail
          ? `Found HR email (${hrEmail}) in JD, but SMTP credentials are not configured in .env and no Apply URL is present.`
          : 'This job has no HR email or Apply URL.'
      );
      err.statusCode = 400;
      throw err;
    }

    const browserReport = await launchAndAutofill({
      job,
      profile,
      pdfPath: job.tailoring.pdfPath,
    });
    if (hrEmail && !canSendEmail) {
      browserReport.warnings = [
        ...(browserReport.warnings || []),
        `Detected HR email (${hrEmail}), but SMTP is unconfigured in .env — opened portal autofill instead.`,
      ];
    }
    report = {
      ...browserReport,
      method: 'browser',
      publicUrl: job.tailoring.publicUrl,
      atsAnalysis: job.tailoring.atsAnalysis,
    };
  }

  const updatedJob = {
    ...job,
    application: {
      ...report,
      launchedAt: new Date().toISOString(),
    },
  };
  const allJobs = await upsertJobs([updatedJob]);

  return {
    job: updatedJob,
    report,
    jobs: allJobs,
    stats: computeStats(allJobs),
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: isGeminiConfigured(),
    geminiModel: getGeminiModel(),
    mailerConfigured: isMailerConfigured(),
    mailerTransport: getMailerTransportMode(),
    appBaseUrl: APP_BASE_URL,
    cron: {
      ...cronState,
      inProgress: isScanLockActive(),
    },
    port: PORT,
  });
});

app.get('/api/profile', async (_req, res) => {
  try {
    const profile = await loadProfile();
    res.json({ profile });
  } catch (err) {
    res.status(500).json({ error: `Failed to load profile: ${err.message}` });
  }
});

app.put('/api/profile', async (req, res) => {
  try {
    const profile = await loadProfile();
    const { email, phone, location, linkedin } = req.body || {};
    if (typeof email === 'string') profile.email = email.trim();
    if (typeof phone === 'string') profile.phone = phone.trim();
    if (typeof location === 'string') profile.location = location.trim();
    if (typeof linkedin === 'string') profile.linkedin = linkedin.trim();
    await fs.writeFile(PROFILE_PATH, JSON.stringify(profile, null, 2), 'utf-8');
    res.json({ profile });
  } catch (err) {
    res.status(500).json({ error: `Failed to update profile: ${err.message}` });
  }
});

// Resume Vault: GET current uploaded resume status
app.get('/api/resume', async (_req, res) => {
  try {
    const meta = await loadUploadedResumeMeta();
    if (!meta) {
      return res.json({ uploadedResume: null });
    }
    res.json({
      uploadedResume: {
        fileName: meta.fileName,
        originalName: meta.originalName,
        fileType: meta.fileType,
        uploadedAt: meta.uploadedAt,
        charCount: meta.charCount,
        preview: meta.preview,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Resume Vault: Upload .pdf or .docx resume & extract baseline text
app.post('/api/resume/upload', upload.single('resume'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload a .pdf or .docx resume file.' });
    }

    const ext = path.extname(req.file.originalname).toLowerCase();
    const buffer = await fs.readFile(req.file.path);
    let extractedText = '';

    if (ext === '.pdf') {
      const parsed = await pdfParse(buffer);
      extractedText = String(parsed.text || '').trim();
    } else if (ext === '.docx') {
      const result = await mammoth.extractRawText({ buffer });
      extractedText = String(result.value || '').trim();
    }

    if (!extractedText || extractedText.length < 40) {
      return res.status(400).json({
        error: 'Could not extract readable text from the uploaded file. Ensure it is not a scanned image PDF.',
      });
    }

    const meta = {
      fileName: req.file.filename,
      originalName: req.file.originalname,
      fileType: ext.replace('.', '').toUpperCase(),
      filePath: req.file.path,
      uploadedAt: new Date().toISOString(),
      charCount: extractedText.length,
      preview: extractedText.slice(0, 320),
      extractedText,
    };

    await fs.writeFile(UPLOADED_RESUME_META_PATH, JSON.stringify(meta, null, 2), 'utf-8');

    res.json({
      ok: true,
      uploadedResume: {
        fileName: meta.fileName,
        originalName: meta.originalName,
        fileType: meta.fileType,
        uploadedAt: meta.uploadedAt,
        charCount: meta.charCount,
        preview: meta.preview,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/jobs', async (_req, res) => {
  try {
    const jobs = await loadJobs();
    res.json({ jobs, stats: computeStats(jobs) });
  } catch (err) {
    res.status(500).json({ error: `Failed to load jobs: ${err.message}` });
  }
});

app.post('/api/search', async (req, res) => {
  try {
    const {
      query = 'Software Engineer Intern 2027',
      location = 'All India',
      limit = 10,
      sources = {
        supersetOffCampus: true,
        internshala: true,
        indeedIndia: true,
        indiaTechBoards: true,
        walkIns: true,
        naukri: false,
      },
    } = req.body || {};

    console.log(
      `[Server][Search] Starting India-only search query="${query}" location="${location || 'All India'}" limit=${limit} sources=${JSON.stringify(sources)}`
    );

    const result = await runJobScanPipeline({
      query,
      location,
      limit,
      sources,
      dedupeAgainstStore: true,
      sendEmailOnScan: false,
    });

    res.json(result);
  } catch (err) {
    console.error('[Server][Search] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Dedicated Walk-In Drives scan endpoint
app.post('/api/walkins', async (req, res) => {
  try {
    const { query = 'walk-in drive software developer fresher', location = 'Delhi NCR', limit = 8 } =
      req.body || {};
    const profile = await loadProfile();
    const existingJobs = await loadJobs();
    const { jobs: walkIns, rawCount } = await searchWalkInDrives({
      query,
      location,
      limit,
      existingJobs,
    });

    const evaluated = [];
    for (const job of walkIns) {
      const evaluation = await evaluateJob(job, profile);
      evaluated.push({
        ...job,
        isDelhiNCR: Boolean(job.isDelhiNCR || evaluation.isDelhiNCR),
        stipendOrSalary: evaluation.stipendOrSalary || job.stipendOrSalary,
        hasPPO: Boolean(job.hasPPO || evaluation.hasPPO),
        ppoDetails: evaluation.ppoDetails || job.ppoDetails || '',
        emailedAt: null,
        evaluation,
      });
    }

    const allJobs = await upsertJobs(evaluated);
    res.json({
      rawCount,
      addedCount: evaluated.length,
      eligibleAddedCount: evaluated.filter((j) => j.evaluation?.eligible).length,
      jobs: allJobs,
      stats: computeStats(allJobs),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manual trigger for the exact hourly scan + email report pipeline
app.post('/api/scan-now', async (_req, res) => {
  try {
    const result = await executeScheduledScan('manual');
    res.json(result);
  } catch (err) {
    console.error('[Server][ScanNow] Error:', err.message);
    res.status(err.message.includes('already in progress') ? 409 : 500).json({ error: err.message });
  }
});

app.post('/api/evaluate-url', async (req, res) => {
  try {
    const { url, description, title, company, location, applyUrl } = req.body || {};
    if (!url && !description) {
      return res.status(400).json({ error: 'Provide either a job URL or a pasted job description.' });
    }

    const profile = await loadProfile();
    let job;

    if (url && String(url).trim()) {
      job = await scrapeJobUrl(String(url).trim());
    } else {
      const cleanDesc = String(description).trim();
      const cleanTitle = String(title || 'Pasted Role').trim();
      const cleanCompany = String(company || 'Target Company').trim();
      job = {
        id: makeJobId(`${cleanTitle}::${cleanCompany}::${cleanDesc.slice(0, 120)}`),
        title: cleanTitle,
        company: cleanCompany,
        location: String(location || 'Not specified').trim(),
        roleType: classifyRoleTypeHeuristic(cleanTitle, cleanDesc),
        applyUrl: String(applyUrl || '').trim(),
        sourceUrl: 'manual-paste',
        description: cleanDesc.slice(0, 14000),
        scrapedAt: new Date().toISOString(),
      };
    }

    const evaluation = await evaluateJob(job, profile);
    const evaluatedJob = { ...job, evaluation };
    const allJobs = await upsertJobs([evaluatedJob]);

    res.json({
      job: evaluatedJob,
      jobs: allJobs,
      stats: computeStats(allJobs),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Approval Gate #1: Tailor Resume with ATS Score Optimizer & Generate 1-page PDF
app.post('/api/tailor/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    const jobs = await loadJobs();
    const job = jobs.find((j) => j.id === jobId);
    if (!job) {
      return res.status(404).json({ error: `Job "${jobId}" not found.` });
    }

    const profile = await loadProfile();
    const tailoring = await tailorResume(job, profile);
    const updatedJob = {
      ...job,
      tailoring,
    };

    const allJobs = await upsertJobs([updatedJob]);
    res.json({
      job: updatedJob,
      tailoring,
      jobs: allJobs,
      stats: computeStats(allJobs),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Approval Gate #2 (Dashboard POST): ATS Tailor if needed + HR Email OR Playwright Autofill
app.post('/api/apply/:jobId', async (req, res) => {
  try {
    const result = await executeApproveAndApply(req.params.jobId);
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// One-click "Yes, Tailor Resume & Apply" Email Approval Link
app.get('/api/approve-apply/:jobId', async (req, res) => {
  const expectedSecret = process.env.APPROVAL_SECRET;
  const providedToken = String(req.query.token || '');

  if (!expectedSecret || expectedSecret.includes('change_this') || providedToken !== expectedSecret) {
    return res.status(401).send(`
      <html><body style="background:#111;color:#f3f3f3;font-family:Segoe UI,sans-serif;padding:40px;">
        <h2 style="color:#e63946;">Unauthorized Approval Token</h2>
        <p>The approval token is missing, invalid, or APPROVAL_SECRET is not configured in .env.</p>
      </body></html>
    `);
  }

  try {
    const { job, report } = await executeApproveAndApply(req.params.jobId);
    const ats = report.atsAnalysis || job.tailoring?.atsAnalysis;
    const isCloudSkip = report.status === 'skipped_headless_cloud';
    const headingColor = isCloudSkip ? '#f4a261' : '#2ec4b6';
    const headingText = isCloudSkip
      ? `Resume Tailored — Manual / Local Apply Needed: ${job.title}`
      : `Approved &amp; Executed: ${job.title}`;
    return res.send(`
      <html><body style="background:#111;color:#f3f3f3;font-family:Segoe UI,sans-serif;padding:40px;">
        <div style="max-width:640px;margin:0 auto;background:#1a1a1a;border:1px solid #2e2e2e;border-radius:10px;padding:24px;">
          <h2 style="color:${headingColor};margin-top:0;">${headingText}</h2>
          <p><strong>Company:</strong> ${job.company} &bull; <strong>Location:</strong> ${job.location}</p>
          ${
            ats
              ? `<p><strong>ATS Score:</strong> ${ats.beforeAtsScore}/100 &rarr; <span style="color:#2ec4b6;">${ats.afterAtsScore}/100</span></p>`
              : ''
          }
          <p><strong>Status:</strong> ${report.status}</p>
          <p>${report.message}</p>
          ${
            report.publicUrl
              ? `<p><a href="${report.publicUrl}" style="color:#e63946;font-weight:bold;">View Tailored 1-Page PDF</a></p>`
              : ''
          }
          ${
            job.applyUrl
              ? `<p><a href="${job.applyUrl}" style="color:#2ec4b6;font-weight:bold;">Open Career Portal / Apply Link</a></p>`
              : ''
          }
          <p><a href="/" style="color:#a1a1aa;">Return to Job Hunter Dashboard</a></p>
        </div>
      </body></html>
    `);
  } catch (err) {
    return res.status(err.statusCode || 500).send(`
      <html><body style="background:#111;color:#f3f3f3;font-family:Segoe UI,sans-serif;padding:40px;">
        <h2 style="color:#e63946;">Application Execution Failed</h2>
        <p>${err.message}</p>
        <p><a href="/" style="color:#a1a1aa;">Return to Dashboard</a></p>
      </body></html>
    `);
  }
});

// Test Email Alert trigger from Dashboard
app.post('/api/email/test', async (_req, res) => {
  try {
    const jobs = await loadJobs();
    const eligible = jobs.filter((j) => j.evaluation?.eligible).slice(0, 2);
    const sampleJobs = eligible.length
      ? eligible
      : [
          {
            id: 'sample-test-job',
            title: 'Software Engineer Intern (Test Alert)',
            company: 'Sample NCR Tech Startup',
            location: 'Noida / Remote',
            stipend: '₹15,000 /month',
            source: 'Test Preview',
            evaluation: {
              fitScore: 86,
              matchedSkills: ['Java', 'Node.js', 'Express.js', 'MySQL'],
              missingSkillsToLearn: ['Docker'],
              revisionChecklist: ['Review Node.js event loop & Express middleware', 'Revise SQL joins & indexing'],
            },
          },
        ];

    const result = await sendNewJobsAlertEmail({
      jobs: sampleJobs,
      baseUrl: APP_BASE_URL,
      approvalSecret: process.env.APPROVAL_SECRET || '',
      isTest: true,
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/jobs/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    const jobs = await loadJobs();
    const filtered = jobs.filter((j) => j.id !== jobId);
    await saveJobs(filtered);
    res.json({ jobs: filtered, stats: computeStats(filtered) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Hourly Cron Scanner (India-only + Superset Off-Campus)
if (cron.validate(CRON_SCHEDULE)) {
  cron.schedule(
    CRON_SCHEDULE,
    async () => {
      try {
        await executeScheduledScan('cron');
      } catch (err) {
        console.error('[Cron] Scheduled scan skipped/failed:', err.message);
      }
    },
    { scheduled: true }
  );
  cronState.active = true;
  cronState.nextScanAt = computeNextScanIso(CRON_SCHEDULE);
  await saveCronStatus();
  console.log(
    `[Cron] Hourly scanner active (${CRON_SCHEDULE}). Next scan at ${cronState.nextScanAt}`
  );
} else {
  cronState.active = false;
  cronState.lastError = `Invalid CRON_SCHEDULE: ${CRON_SCHEDULE}`;
  await saveCronStatus();
  console.warn(`[Cron] Invalid schedule "${CRON_SCHEDULE}", hourly scanner disabled.`);
}

app.listen(PORT, () => {
  console.log(`AI Job Hunter & Resume Tailoring Agent running at ${APP_BASE_URL} (port ${PORT})`);
});
