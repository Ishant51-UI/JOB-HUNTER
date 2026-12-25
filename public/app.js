const SKILL_TIER_BADGE_MAP = {
  TIER_1_JAVA_WEB: { label: 'Tier 1: Java / Web', cls: 'badge-tier-1', rank: 3 },
  TIER_2_TESTING_QA: { label: 'Tier 2: Testing / QA', cls: 'badge-tier-2', rank: 2 },
  TIER_3_PYTHON_LOW: { label: 'Tier 3: Python (Low Priority)', cls: 'badge-tier-3', rank: 1 },
};

function inferSkillTierUi(job) {
  const explicit = job?.evaluation?.skillTier || job?.skillTier;
  if (explicit && SKILL_TIER_BADGE_MAP[explicit]) return explicit;
  const title = String(job?.title || '');
  const desc = String(job?.description || '').slice(0, 1200);
  if (/\b(qa|sdet|quality\s+assurance|software\s+test(?:er|ing)?|test\s+engineer|automation\s+test|manual\s+test)\b/i.test(title)) {
    return 'TIER_2_TESTING_QA';
  }
  if (
    /\b(python|django|flask|ml\s+engineer|machine\s+learning|data\s+scientist)\b/i.test(title) &&
    !/\b(java|javascript|node\.?js|html|css|full[-\s]?stack|android)\b/i.test(title)
  ) {
    return 'TIER_3_PYTHON_LOW';
  }
  if (/\b(qa|sdet|quality\s+assurance|software\s+test)\b/i.test(desc) && !/\b(java\s+developer|full[-\s]?stack|node\.?js)\b/i.test(title)) {
    return 'TIER_2_TESTING_QA';
  }
  return 'TIER_1_JAVA_WEB';
}

function getJobPriorityScore(job) {
  return Number(job?.evaluation?.priorityScore ?? job?.priorityScore ?? job?.evaluation?.fitScore ?? 0);
}

const state = {
  jobs: [],
  stats: null,
  profile: null,
  viewFilter: 'all',
  eligibilityFilter: 'eligible',
  roleFilter: 'all',
  evalMode: 'url',
};

const els = {
  cronPill: document.getElementById('cron-status-pill'),
  cronTimesLabel: document.getElementById('cron-times-label'),
  btnScanNow: document.getElementById('btn-scan-now'),
  apiPill: document.getElementById('api-status-pill'),
  btnTestEmail: document.getElementById('btn-test-email'),
  modelBadge: document.getElementById('model-badge'),
  tabNcrCount: document.getElementById('tab-ncr-count'),
  tabWalkInsCount: document.getElementById('tab-walkins-count'),
  resumeUploadForm: document.getElementById('resume-upload-form'),
  resumeFileInput: document.getElementById('resume-file-input'),
  btnUploadResume: document.getElementById('btn-upload-resume'),
  resumeVaultStatus: document.getElementById('resume-vault-status'),
  resumeSourceBadge: document.getElementById('resume-source-badge'),
  resumePreviewText: document.getElementById('resume-preview-text'),
  profileSubtitle: document.getElementById('profile-subtitle'),
  statEligible: document.getElementById('stat-eligible'),
  statRejected: document.getElementById('stat-rejected'),
  statTechMix: document.getElementById('stat-tech-mix'),
  statSemiTechMix: document.getElementById('stat-semitech-mix'),
  searchForm: document.getElementById('search-form'),
  searchQuery: document.getElementById('search-query'),
  searchLocation: document.getElementById('search-location'),
  searchLimit: document.getElementById('search-limit'),
  srcSuperset: document.getElementById('src-superset'),
  srcInternshala: document.getElementById('src-internshala'),
  srcIndeed: document.getElementById('src-indeed'),
  srcIndiaBoards: document.getElementById('src-india-boards'),
  srcWalkIns: document.getElementById('src-walkins'),
  srcWellfound: document.getElementById('src-wellfound'),
  srcCareerlift: document.getElementById('src-careerlift'),
  srcNaukri: document.getElementById('src-naukri'),
  searchStatus: document.getElementById('search-status'),
  btnSearch: document.getElementById('btn-search'),
  evaluateForm: document.getElementById('evaluate-form'),
  evalUrl: document.getElementById('eval-url'),
  pasteTitle: document.getElementById('paste-title'),
  pasteCompany: document.getElementById('paste-company'),
  pasteApplyUrl: document.getElementById('paste-apply-url'),
  pasteDescription: document.getElementById('paste-description'),
  evalStatus: document.getElementById('eval-status'),
  btnEvaluate: document.getElementById('btn-evaluate'),
  modeUrlFields: document.getElementById('mode-url-fields'),
  modePasteFields: document.getElementById('mode-paste-fields'),
  jobsContainer: document.getElementById('jobs-container'),
  diffModal: document.getElementById('diff-modal'),
  diffModalTitle: document.getElementById('diff-modal-title'),
  diffModalSubtitle: document.getElementById('diff-modal-subtitle'),
  diffModalBody: document.getElementById('diff-modal-body'),
  diffPdfLink: document.getElementById('diff-pdf-link'),
  contactModal: document.getElementById('contact-modal'),
  btnEditContact: document.getElementById('btn-edit-contact'),
  contactForm: document.getElementById('contact-form'),
  contactEmail: document.getElementById('contact-email'),
  contactPhone: document.getElementById('contact-phone'),
  contactLocation: document.getElementById('contact-location'),
  contactLinkedin: document.getElementById('contact-linkedin'),
  toastContainer: document.getElementById('toast-container'),
};

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 4500);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function getChecklistState(jobId) {
  try {
    return JSON.parse(localStorage.getItem(`checklist:${jobId}`) || '{}');
  } catch {
    return {};
  }
}

function setChecklistItem(jobId, idx, checked) {
  const current = getChecklistState(jobId);
  current[idx] = checked;
  localStorage.setItem(`checklist:${jobId}`, JSON.stringify(current));
}

function renderStats() {
  const s = state.stats || {
    eligibleCount: 0,
    rejectedCount: 0,
    ncrCount: 0,
    walkInCount: 0,
    techPercent: 0,
    semiTechPercent: 0,
  };
  els.statEligible.textContent = String(s.eligibleCount);
  els.statRejected.textContent = String(s.rejectedCount);
  els.statTechMix.innerHTML = `${s.techPercent}% <span class="stat-target">/ 85% target</span>`;
  els.statSemiTechMix.innerHTML = `${s.semiTechPercent}% <span class="stat-target">/ 15% target</span>`;
  if (els.tabNcrCount) {
    els.tabNcrCount.textContent = `NCR Priority (${s.ncrCount ?? 0})`;
  }
  if (els.tabWalkInsCount) {
    els.tabWalkInsCount.textContent = `Walk-In Drives (${s.walkInCount ?? 0})`;
  }
}

function getFitClass(score) {
  if (score >= 75) return 'fit-high';
  if (score >= 50) return 'fit-mid';
  return 'fit-low';
}

function renderJobs() {
  const filtered = state.jobs
    .filter((job) => {
      const isEligible = Boolean(job.evaluation?.eligible);
      if (state.eligibilityFilter === 'eligible' && !isEligible) return false;
      if (state.eligibilityFilter === 'rejected' && isEligible) return false;

      const category = job.evaluation?.roleCategory || job.roleType || 'Tech';
      if (state.roleFilter !== 'all' && category !== state.roleFilter) return false;

      const isNcr = Boolean(job.isDelhiNCR || job.evaluation?.isDelhiNCR);
      if (state.viewFilter === 'ncr' && !isNcr) return false;
      if (state.viewFilter === 'walkins' && !job.isWalkIn) return false;

      return true;
    })
    .sort((a, b) => {
      const pDiff = getJobPriorityScore(b) - getJobPriorityScore(a);
      if (pDiff !== 0) return pDiff;
      const tierDiff =
        (SKILL_TIER_BADGE_MAP[inferSkillTierUi(b)]?.rank || 0) -
        (SKILL_TIER_BADGE_MAP[inferSkillTierUi(a)]?.rank || 0);
      if (tierDiff !== 0) return tierDiff;
      const aNcr = Boolean(a.isDelhiNCR || a.evaluation?.isDelhiNCR);
      const bNcr = Boolean(b.isDelhiNCR || b.evaluation?.isDelhiNCR);
      if (aNcr !== bNcr) return aNcr ? -1 : 1;
      return (b.evaluation?.fitScore || 0) - (a.evaluation?.fitScore || 0);
    });

  if (!filtered.length) {
    els.jobsContainer.innerHTML = `
      <div class="empty-state">
        <p>No jobs match the current filter. Run a search, click "Run Scan Now", or switch tabs above.</p>
      </div>`;
    return;
  }

  els.jobsContainer.innerHTML = filtered
    .map((job) => {
      const ev = job.evaluation || {};
      const eligible = Boolean(ev.eligible);
      const roleCat = ev.roleCategory || job.roleType || 'Tech';
      const score = ev.fitScore ?? 0;
      const priorityScore = getJobPriorityScore(job);
      const skillTierKey = inferSkillTierUi(job);
      const tierMeta = SKILL_TIER_BADGE_MAP[skillTierKey] || SKILL_TIER_BADGE_MAP.TIER_1_JAVA_WEB;
      const matched = ev.matchedSkills || [];
      const missing = ev.missingSkillsToLearn || [];
      const checklist = ev.revisionChecklist || [];
      const questions = ev.likelyInterviewQuestions || [];
      const savedChecks = getChecklistState(job.id);
      const hasTailored = Boolean(job.tailoring?.pdfPath);
      const ats = job.tailoring?.atsAnalysis;
      const appReport = job.application;
      const hasHrEmail = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(job.description || '');
      const canApply = Boolean(job.applyUrl || hasHrEmail);
      const isNcr = Boolean(job.isDelhiNCR || ev.isDelhiNCR);
      const stipend = ev.stipendOrSalary || job.stipendOrSalary || job.stipend || 'Paid - Not Disclosed';
      const hasPPO = Boolean(ev.hasPPO || job.hasPPO);
      const ppoDetails = ev.ppoDetails || job.ppoDetails || '';

      return `
        <article class="card job-card ${eligible ? '' : 'rejected'}" data-job-id="${escapeHtml(job.id)}">
          <div class="job-top">
            <div>
              <div class="job-title">${escapeHtml(job.title)}</div>
              <div class="job-meta">
                ${escapeHtml(job.company)} &bull; ${escapeHtml(job.location)}${
                  job.batchEligibility ? ` &bull; ${escapeHtml(job.batchEligibility)}` : ''
                }${job.deadline && !job.isWalkIn ? ` &bull; Deadline: ${escapeHtml(job.deadline)}` : ''}${
                  job.source ? ` &bull; ${escapeHtml(job.source)}` : ''
                }
              </div>
            </div>
            <div class="badge-cluster">
              <span class="role-pill ${roleCat === 'Semi-Tech' ? 'semi' : 'tech'}">${escapeHtml(roleCat)}</span>
              <span class="fit-badge ${getFitClass(priorityScore)}" title="Weighted Skill-Tier + NCR Priority Score">Priority ${priorityScore}/100</span>
              <span class="fit-badge ${getFitClass(score)}" title="Base Skill Match Score">Fit ${score}/100</span>
            </div>
          </div>

          <div class="card-badges-row">
            <span class="${tierMeta.cls}">${escapeHtml(tierMeta.label)}</span>
            ${isNcr ? '<span class="badge-ncr">NCR Priority</span>' : ''}
            ${job.isWalkIn ? '<span class="badge-walkin">Walk-In Drive</span>' : ''}
            <span class="badge-stipend">${escapeHtml(stipend)}</span>
            ${
              hasPPO
                ? `<span class="badge-ppo" title="${escapeHtml(ppoDetails || 'PPO Available')}">PPO Available</span>`
                : ''
            }
          </div>

          ${
            job.isWalkIn
              ? `<div class="walkin-details-box">
                  <div><strong>Venue / City:</strong> ${escapeHtml(job.venue || job.location)}</div>
                  <div><strong>Drive Date &amp; Time:</strong> ${escapeHtml(job.driveDateTime || job.deadline || 'Check source link')}</div>
                  <div><strong>Source:</strong> ${escapeHtml(job.source || 'Walk-In Portal')}</div>
                </div>`
              : ''
          }

          ${
            !eligible
              ? `<div class="rejection-box"><strong>Filtered Out:</strong> ${escapeHtml(
                  ev.rejectionReason || 'Does not meet CGPA, 2027 batch, or experience rules.'
                )}</div>`
              : ''
          }

          <div class="skills-grid">
            <div>
              <div class="section-title">Matched Skills (${matched.length})</div>
              <div class="chips">
                ${
                  matched.length
                    ? matched.map((s) => `<span class="chip chip-match">${escapeHtml(s)}</span>`).join('')
                    : '<span class="helper-text">None detected</span>'
                }
              </div>
            </div>
            <div>
              <div class="section-title">Missing Skills to Learn (${missing.length})</div>
              <div class="chips">
                ${
                  missing.length
                    ? missing.map((s) => `<span class="chip chip-miss">${escapeHtml(s)}</span>`).join('')
                    : '<span class="helper-text">No major gaps</span>'
                }
              </div>
            </div>
          </div>

          ${
            checklist.length
              ? `
            <div>
              <div class="section-title">Revision Checklist</div>
              <ul class="checklist">
                ${checklist
                  .map((item, idx) => {
                    const isChecked = Boolean(savedChecks[idx]);
                    return `
                      <li class="${isChecked ? 'checked' : ''}">
                        <label>
                          <input type="checkbox" data-check-job="${escapeHtml(job.id)}" data-check-idx="${idx}" ${
                            isChecked ? 'checked' : ''
                          } />
                          <span>${escapeHtml(item)}</span>
                        </label>
                      </li>`;
                  })
                  .join('')}
              </ul>
            </div>`
              : ''
          }

          ${
            questions.length
              ? `
            <details class="questions-box">
              <summary>Likely Interview Questions (${questions.length})</summary>
              <ol>
                ${questions.map((q) => `<li>${escapeHtml(q)}</li>`).join('')}
              </ol>
            </details>`
              : ''
          }

          ${
            ats
              ? `
            <div class="ats-bar">
              <span class="ats-pill ats-before">Before ATS: ${ats.beforeAtsScore}/100</span>
              <span class="helper-text">&rarr;</span>
              <span class="ats-pill ats-after">After ATS: ${ats.afterAtsScore}/100${
                ats.passesRun ? ` (${ats.passesRun} pass${ats.passesRun > 1 ? 'es' : ''})` : ''
              }</span>
              ${
                ats.missingKeywordsAdded?.length
                  ? `<span class="helper-text">Added: ${escapeHtml(
                      ats.missingKeywordsAdded.slice(0, 6).join(', ')
                    )}</span>`
                  : ''
              }
            </div>`
              : ''
          }

          ${
            appReport
              ? appReport.status === 'Applied via Email'
                ? `
            <div class="applied-email-banner">
              <strong>Applied via Email:</strong> Sent tailored PDF to
              <strong>${escapeHtml(appReport.hrEmailSentTo || 'HR')}</strong>
            </div>`
                : appReport.status === 'skipped_headless_cloud'
                  ? `
            <div class="walkin-details-box">
              <strong>Cloud Mode Notice:</strong> ${escapeHtml(appReport.message)}
            </div>`
                  : `
            <div class="autofill-banner">
              <strong>Browser Ready for Review:</strong>
              Filled ${appReport.filledFields?.length || 0} fields
              (${escapeHtml((appReport.filledFields || []).join(', ') || 'none detected')}) &bull;
              PDF Attached: ${appReport.pdfAttached ? 'Yes' : 'Attach manually'}
              ${
                appReport.warnings?.length
                  ? `<br/><em>Note: ${escapeHtml(appReport.warnings.join(' '))}</em>`
                  : ''
              }
            </div>`
              : ''
          }

          <div class="card-actions">
            <button
              type="button"
              class="btn btn-primary"
              data-action="tailor"
              data-job-id="${escapeHtml(job.id)}"
            >
              ${hasTailored ? 'Re-Tailor &amp; ATS Score' : 'Tailor Resume &amp; ATS Score'}
            </button>

            ${
              hasTailored
                ? `
              <button
                type="button"
                class="btn btn-secondary"
                data-action="view-diff"
                data-job-id="${escapeHtml(job.id)}"
              >
                Inspect Diff
              </button>
              <a
                class="btn btn-ghost"
                href="${escapeHtml(job.tailoring.publicUrl)}"
                target="_blank"
                rel="noopener"
              >
                1-Page PDF
              </a>`
                : ''
            }

            <button
              type="button"
              class="btn btn-secondary"
              data-action="apply"
              data-job-id="${escapeHtml(job.id)}"
              ${!canApply ? 'disabled' : ''}
              title="${
                !canApply
                  ? 'No Apply URL or HR email available'
                  : 'Runs ATS tailor if needed, then sends HR email or launches persistent browser autofill'
              }"
            >
              ${hasHrEmail ? 'Tailor &amp; Email HR' : 'Auto-Fill / Apply'}
            </button>

            ${
              job.applyUrl
                ? `<a class="btn btn-ghost" href="${escapeHtml(job.applyUrl)}" target="_blank" rel="noopener">Open Link</a>`
                : ''
            }

            <button
              type="button"
              class="btn btn-danger-text"
              data-action="delete"
              data-job-id="${escapeHtml(job.id)}"
            >
              Remove
            </button>
          </div>
        </article>`;
    })
    .join('');
}

function renderUploadedResume(uploadedResume) {
  if (!uploadedResume) {
    els.resumeVaultStatus.textContent =
      'Baseline: Using profile/master_profile.json (upload .pdf or .docx to customize)';
    els.resumeSourceBadge.textContent = 'Master Profile Fallback';
    els.resumePreviewText.classList.add('hidden');
    return;
  }

  els.resumeVaultStatus.textContent = `Uploaded: ${uploadedResume.originalName} (${uploadedResume.fileType}, ${uploadedResume.charCount} chars extracted on ${new Date(
    uploadedResume.uploadedAt
  ).toLocaleString()})`;
  els.resumeSourceBadge.textContent = `Active: ${uploadedResume.fileType} Resume`;
  els.resumePreviewText.textContent = `${uploadedResume.preview}...`;
  els.resumePreviewText.classList.remove('hidden');
}

function openDiffModal(job) {
  const diff = job.tailoring?.diff;
  if (!diff) return;

  const ats = job.tailoring?.atsAnalysis;
  els.diffModalTitle.textContent = `Resume Diff — ${job.title}`;
  els.diffModalSubtitle.textContent = `${job.company}${
    ats ? ` • ATS: ${ats.beforeAtsScore}/100 → ${ats.afterAtsScore}/100` : ''
  } • Generated ${new Date(job.tailoring.tailoredAt).toLocaleString()}`;
  els.diffPdfLink.href = job.tailoring.publicUrl || '#';

  const atsBreakdownHtml = ats?.afterBreakdown
    ? `<div><strong>Multi-Factor Breakdown:</strong> Keywords ${ats.afterBreakdown.keywordMatchScore}/50 &bull; Title/Summary ${ats.afterBreakdown.roleSummaryScore}/20 &bull; Verbs/Depth ${ats.afterBreakdown.actionVerbDepthScore}/15 &bull; Completeness ${ats.afterBreakdown.completenessScore}/15</div>`
    : '';

  const atsHtml = ats
    ? `
      <div class="diff-section">
        <div class="diff-section-head">ATS Optimization Summary (${ats.beforeAtsScore}/100 &rarr; ${ats.afterAtsScore}/100 &bull; ${ats.passesRun || 1} Pass)</div>
        <div class="diff-lines">
          ${atsBreakdownHtml}
          <div><strong>Matched Keywords:</strong> ${escapeHtml((ats.matchedKeywords || []).join(', ') || 'None')}</div>
          <div><strong>Keywords Added:</strong> ${escapeHtml((ats.missingKeywordsAdded || []).join(', ') || 'None')}</div>
          ${(ats.sectionImprovements || [])
            .map((imp) => `<div>&bull; <strong>${escapeHtml(imp.section)}:</strong> ${escapeHtml(imp.improvement)}</div>`)
            .join('')}
        </div>
      </div>`
    : '';

  const sections = [
    { key: 'summary', label: 'Professional Summary' },
    { key: 'skills', label: 'Skills Ordering' },
    { key: 'projects', label: 'Projects & Bullets' },
  ];

  els.diffModalBody.innerHTML =
    atsHtml +
    sections
      .map(({ key, label }) => {
        const lines = diff.sections?.[key]?.lines || [];
        return `
          <div class="diff-section">
            <div class="diff-section-head">${escapeHtml(label)}</div>
            <div class="diff-lines">
              ${lines
                .map(
                  (line) =>
                    `<span class="diff-line-${escapeHtml(line.type)}">${escapeHtml(line.text)}</span>`
                )
                .join('')}
            </div>
          </div>`;
      })
      .join('');

  els.diffModal.classList.remove('hidden');
}

function closeModal(modalId) {
  document.getElementById(modalId)?.classList.add('hidden');
}

function formatCronTime(iso) {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

function renderCronStatus(cron) {
  if (!els.cronPill) return;
  if (cron?.active) {
    els.cronPill.textContent = cron.inProgress
      ? 'Hourly Scanner: Scanning...'
      : `Hourly Scanner: Active (${cron.schedule})`;
    els.cronPill.className = 'status-pill ok';
  } else {
    els.cronPill.textContent = 'Hourly Scanner: Inactive';
    els.cronPill.className = 'status-pill warn';
  }
  if (els.cronTimesLabel) {
    const lastText = cron?.lastScanAt
      ? `${formatCronTime(cron.lastScanAt)} (${cron.lastNewEligibleCount ?? 0} new)`
      : 'Never';
    const nextText = cron?.nextScanAt ? formatCronTime(cron.nextScanAt) : 'Pending';
    els.cronTimesLabel.textContent = `Last Scan: ${lastText} • Next Scan: ${nextText}`;
  }
}

async function loadInitialData() {
  try {
    const [health, profileData, jobsData, resumeData] = await Promise.all([
      apiFetch('/api/health'),
      apiFetch('/api/profile'),
      apiFetch('/api/jobs'),
      apiFetch('/api/resume'),
    ]);

    const modelName = health.geminiModel || 'gemini-3.5-flash-lite';
    if (els.modelBadge) {
      els.modelBadge.textContent = `Playwright + ${modelName}`;
    }

    renderCronStatus(health.cron);

    if (health.geminiConfigured) {
      els.apiPill.textContent = `${modelName} Ready`;
      els.apiPill.className = 'status-pill ok';
    } else {
      els.apiPill.textContent = 'Set GEMINI_API_KEY in .env';
      els.apiPill.className = 'status-pill warn';
    }

    state.profile = profileData.profile;
    const p = state.profile;
    els.profileSubtitle.textContent = `${p.name} • ${p.education.degree} (${p.education.graduationYear}) • ${p.education.cgpa} CGPA • ${p.targetRoles.techRatioPercent}% Tech / ${p.targetRoles.semiTechRatioPercent}% Semi-Tech`;

    renderUploadedResume(resumeData.uploadedResume);

    state.jobs = jobsData.jobs || [];
    state.stats = jobsData.stats || null;
    renderStats();
    renderJobs();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// Resume Vault Upload (.pdf / .docx)
els.resumeUploadForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = els.resumeFileInput?.files?.[0];
  if (!file) {
    showToast('Choose a .pdf or .docx file first.', 'error');
    return;
  }

  els.btnUploadResume.disabled = true;
  els.btnUploadResume.textContent = 'Extracting...';
  try {
    const formData = new FormData();
    formData.append('resume', file);
    const res = await fetch('/api/resume/upload', {
      method: 'POST',
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Resume upload failed');
    }
    renderUploadedResume(data.uploadedResume);
    showToast(`Uploaded & extracted ${data.uploadedResume.originalName}`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    els.btnUploadResume.disabled = false;
    els.btnUploadResume.textContent = 'Upload & Extract Resume';
  }
});

// Manual "Run Scan Now" pipeline trigger (same as hourly cron + email alert/heartbeat)
els.btnScanNow?.addEventListener('click', async () => {
  els.btnScanNow.disabled = true;
  els.btnScanNow.textContent = 'Scanning...';
  try {
    const data = await apiFetch('/api/scan-now', { method: 'POST' });
    state.jobs = data.jobs;
    state.stats = data.stats;
    renderStats();
    renderJobs();
    if (data.cron) renderCronStatus(data.cron);
    let emailNote = '';
    if (data.emailResult?.heartbeat) {
      emailNote = ' • Heartbeat email sent (no new jobs)';
    } else if (data.emailResult?.jobCount) {
      emailNote = ` • Alert email sent (${data.emailResult.jobCount})`;
    }
    showToast(
      `Scan complete: ${data.addedCount} new job(s), ${data.eligibleAddedCount} eligible${emailNote}.`,
      'success'
    );
    if (data.warnings?.length) showToast(data.warnings[0]);
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    els.btnScanNow.disabled = false;
    els.btnScanNow.textContent = 'Run Scan Now';
  }
});

// Test Email Alert
els.btnTestEmail?.addEventListener('click', async () => {
  els.btnTestEmail.disabled = true;
  els.btnTestEmail.textContent = 'Sending Test...';
  try {
    const data = await apiFetch('/api/email/test', { method: 'POST' });
    showToast(`Test email alert sent to ${data.to} (${data.jobCount} card).`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    els.btnTestEmail.disabled = false;
    els.btnTestEmail.textContent = 'Test Email Alert';
  }
});

async function runSearch() {
  const sources = {
    supersetOffCampus: Boolean(els.srcSuperset?.checked),
    internshala: Boolean(els.srcInternshala?.checked),
    indeedIndia: Boolean(els.srcIndeed?.checked),
    indiaTechBoards: Boolean(els.srcIndiaBoards?.checked),
    walkIns: Boolean(els.srcWalkIns?.checked),
    wellfound: Boolean(els.srcWellfound?.checked),
    careerlift: Boolean(els.srcCareerlift?.checked),
    naukri: Boolean(els.srcNaukri?.checked),
  };

  if (
    !sources.supersetOffCampus &&
    !sources.internshala &&
    !sources.indeedIndia &&
    !sources.indiaTechBoards &&
    !sources.walkIns &&
    !sources.wellfound &&
    !sources.careerlift &&
    !sources.naukri
  ) {
    showToast('Select at least one India job source checkbox.', 'error');
    return;
  }

  els.btnSearch.disabled = true;
  els.searchStatus.textContent =
    sources.naukri || sources.indeedIndia
      ? 'Scanning India/Superset + persistent browser boards (Indeed/Naukri) & evaluating...'
      : 'Scraping India & Superset off-campus boards & evaluating...';
  try {
    const data = await apiFetch('/api/search', {
      method: 'POST',
      body: JSON.stringify({
        query: els.searchQuery.value.trim(),
        location: els.searchLocation.value.trim(),
        limit: Number(els.searchLimit.value) || 8,
        sources,
      }),
    });
    state.jobs = data.jobs;
    state.stats = data.stats;
    renderStats();
    renderJobs();
    const summaryText = `Evaluated ${data.addedCount} new India job(s) (${data.eligibleAddedCount ?? 0} eligible).`;
    els.searchStatus.textContent = summaryText;
    showToast(summaryText, 'success');
    if (data.warnings?.length) {
      showToast(data.warnings[0]);
    }
  } catch (err) {
    els.searchStatus.textContent = '';
    showToast(err.message, 'error');
  } finally {
    els.btnSearch.disabled = false;
  }
}

// Search Public Job Boards
els.searchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await runSearch();
});

// One-click quick search pills
document.querySelectorAll('.quick-pill').forEach((pill) => {
  pill.addEventListener('click', async () => {
    document.querySelectorAll('.quick-pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    els.searchQuery.value = pill.dataset.query || '';
    els.searchLocation.value = pill.dataset.location || 'All Locations';
    await runSearch();
  });
});

// Switch URL vs Paste JD Mode
document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.evalMode = btn.dataset.mode;
    els.modeUrlFields.classList.toggle('hidden', state.evalMode !== 'url');
    els.modePasteFields.classList.toggle('hidden', state.evalMode !== 'paste');
  });
});

// Evaluate URL or Pasted JD
els.evaluateForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.btnEvaluate.disabled = true;
  els.evalStatus.textContent =
    state.evalMode === 'url' ? 'Scraping URL & evaluating...' : 'Evaluating JD with Gemini...';

  try {
    const payload =
      state.evalMode === 'url'
        ? { url: els.evalUrl.value.trim() }
        : {
            title: els.pasteTitle.value.trim(),
            company: els.pasteCompany.value.trim(),
            applyUrl: els.pasteApplyUrl.value.trim(),
            description: els.pasteDescription.value.trim(),
          };

    const data = await apiFetch('/api/evaluate-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    state.jobs = data.jobs;
    state.stats = data.stats;
    if (data.job && !data.job.evaluation?.eligible) {
      state.eligibilityFilter = 'rejected';
      document.querySelectorAll('.filter-tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.eligibility === 'rejected');
      });
    }
    renderStats();
    renderJobs();
    els.evalStatus.textContent = `Evaluated: ${data.job?.title || 'Done'}`;
    showToast(
      data.job?.evaluation?.eligible
        ? `Eligible (${data.job.evaluation.fitScore}/100): ${data.job.title}`
        : `Filtered out: ${data.job?.evaluation?.rejectionReason}`,
      data.job?.evaluation?.eligible ? 'success' : 'info'
    );
  } catch (err) {
    els.evalStatus.textContent = '';
    showToast(err.message, 'error');
  } finally {
    els.btnEvaluate.disabled = false;
  }
});

// Filters
document.querySelectorAll('.view-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.view-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.viewFilter = tab.dataset.view;
    renderJobs();
  });
});

document.querySelectorAll('.filter-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.eligibilityFilter = tab.dataset.eligibility;
    renderJobs();
  });
});

document.querySelectorAll('.role-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.role-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.roleFilter = tab.dataset.role;
    renderJobs();
  });
});

// Job Card Interactions (Delegated)
els.jobsContainer.addEventListener('change', (e) => {
  const input = e.target;
  if (input.matches('input[type="checkbox"][data-check-job]')) {
    const jobId = input.dataset.checkJob;
    const idx = input.dataset.checkIdx;
    setChecklistItem(jobId, idx, input.checked);
    input.closest('li')?.classList.toggle('checked', input.checked);
  }
});

els.jobsContainer.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const jobId = btn.dataset.jobId;
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return;

  if (action === 'view-diff') {
    openDiffModal(job);
    return;
  }

  if (action === 'tailor') {
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Optimizing ATS & Generating PDF...';
    try {
      const data = await apiFetch(`/api/tailor/${encodeURIComponent(jobId)}`, {
        method: 'POST',
      });
      state.jobs = data.jobs;
      state.stats = data.stats;
      renderJobs();
      openDiffModal(data.job);
      const ats = data.tailoring?.atsAnalysis;
      showToast(
        ats
          ? `ATS: ${ats.beforeAtsScore}/100 → ${ats.afterAtsScore}/100 • Saved ${data.tailoring.fileName}`
          : `1-page tailored PDF saved: ${data.tailoring.fileName}`,
        'success'
      );
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
    return;
  }

  if (action === 'apply') {
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Running ATS Tailor & Apply...';
    try {
      const data = await apiFetch(`/api/apply/${encodeURIComponent(jobId)}`, {
        method: 'POST',
      });
      state.jobs = data.jobs;
      state.stats = data.stats;
      renderJobs();
      if (data.report?.status === 'Applied via Email') {
        showToast(`Applied via Email to ${data.report.hrEmailSentTo}!`, 'success');
      } else if (data.report?.status === 'skipped_headless_cloud') {
        showToast(data.report.message, 'info');
      } else {
        showToast('Browser opened & autofilled. Review and manually click Submit.', 'success');
      }
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
    return;
  }

  if (action === 'delete') {
    try {
      const data = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'DELETE',
      });
      state.jobs = data.jobs;
      state.stats = data.stats;
      renderStats();
      renderJobs();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }
});

// Modal close listeners
document.querySelectorAll('[data-close-modal]').forEach((el) => {
  el.addEventListener('click', () => closeModal(el.dataset.closeModal));
});

// Contact Modal
els.btnEditContact.addEventListener('click', () => {
  if (!state.profile) return;
  els.contactEmail.value = state.profile.email || '';
  els.contactPhone.value = state.profile.phone || '';
  els.contactLocation.value = state.profile.location || '';
  els.contactLinkedin.value = state.profile.linkedin || '';
  els.contactModal.classList.remove('hidden');
});

els.contactForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await apiFetch('/api/profile', {
      method: 'PUT',
      body: JSON.stringify({
        email: els.contactEmail.value.trim(),
        phone: els.contactPhone.value.trim(),
        location: els.contactLocation.value.trim(),
        linkedin: els.contactLinkedin.value.trim(),
      }),
    });
    state.profile = data.profile;
    closeModal('contact-modal');
    showToast('Contact info updated in profile/master_profile.json.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

loadInitialData();
