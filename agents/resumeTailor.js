import fs from 'node:fs/promises';
import path from 'node:path';
import { launchChromium } from './browserHelper.js';
import {
  analyzeAndOptimizeAts,
  buildBaselineResumeText,
  loadUploadedResumeMeta,
} from './atsOptimizer.js';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFilePart(str = '') {
  return String(str)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
}

/**
 * Formats baseline and tailored sections as comparable plain-text blocks and computes line diff.
 */
function buildResumeDiff(profile, tailoredData) {
  const formatSkillsText = (groups) =>
    (groups || []).map((g) => `${g.category}: ${(g.items || []).join(', ')}`).join('\n');

  const formatProjectsText = (projects) =>
    (projects || [])
      .map(
        (p) =>
          `${p.name} (${p.year || ''})\n` +
          (p.bullets || []).map((b) => `  - ${b}`).join('\n')
      )
      .join('\n\n');

  const original = {
    summary: profile.baselineSummary || '',
    skills: formatSkillsText(profile.skillGroups),
    projects: formatProjectsText(profile.projects),
  };

  const tailored = {
    summary: tailoredData.tailoredSummary || '',
    skills: formatSkillsText(tailoredData.skillGroups),
    projects: formatProjectsText(tailoredData.projects),
  };

  const computeLineDiff = (beforeText, afterText) => {
    const a = beforeText.split('\n');
    const b = afterText.split('\n');
    const lines = [];
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      const left = a[i];
      const right = b[i];
      if (left === right && left !== undefined) {
        lines.push({ type: 'same', text: `  ${left}` });
      } else {
        if (left !== undefined) lines.push({ type: 'removed', text: `- ${left}` });
        if (right !== undefined) lines.push({ type: 'added', text: `+ ${right}` });
      }
    }
    return lines;
  };

  return {
    sections: {
      summary: {
        before: original.summary,
        after: tailored.summary,
        lines: computeLineDiff(original.summary, tailored.summary),
      },
      skills: {
        before: original.skills,
        after: tailored.skills,
        lines: computeLineDiff(original.skills, tailored.skills),
      },
      projects: {
        before: original.projects,
        after: tailored.projects,
        lines: computeLineDiff(original.projects, tailored.projects),
      },
    },
    unifiedText: [
      '=== SUMMARY ===',
      ...computeLineDiff(original.summary, tailored.summary).map((l) => l.text),
      '',
      '=== SKILLS ===',
      ...computeLineDiff(original.skills, tailored.skills).map((l) => l.text),
      '',
      '=== PROJECTS ===',
      ...computeLineDiff(original.projects, tailored.projects).map((l) => l.text),
    ].join('\n'),
  };
}

/**
 * Injects all 7 locked resume sections into profile/resume_template.html
 * (matching Ishant's exact uploaded PDF layout) and renders a 1-page PDF in output/.
 */
export async function renderResumePdfFromData({ profile, tailoredData, outputFileName }) {
  const templatePath = path.resolve(process.cwd(), 'profile', 'resume_template.html');
  const outputDir = path.resolve(process.cwd(), 'output');
  await fs.mkdir(outputDir, { recursive: true });

  const templateHtml = await fs.readFile(templatePath, 'utf-8');

  const contactParts = [
    profile.location ? escapeHtml(profile.location) : '',
    profile.phone ? escapeHtml(profile.phone) : '',
    profile.email ? escapeHtml(profile.email) : '',
    profile.github
      ? `GitHub: <a href="${escapeHtml(profile.github)}">${escapeHtml(profile.github.replace(/^https?:\/\//, ''))}</a>`
      : '',
    profile.linkedin
      ? `<a href="${escapeHtml(profile.linkedin)}">${escapeHtml(profile.linkedin.replace(/^https?:\/\//, ''))}</a>`
      : '',
  ].filter(Boolean);

  const secondaryRow = profile.secondaryEducation
    ? `<tr>
        <td><strong>${escapeHtml(profile.secondaryEducation.degree)}</strong></td>
        <td>${escapeHtml(profile.secondaryEducation.institution)}</td>
        <td>CGPA: ${escapeHtml(String(profile.secondaryEducation.cgpa))} | ${escapeHtml(profile.secondaryEducation.duration)}</td>
      </tr>`
    : '';

  const educationHtml = `
    <table class="edu-table">
      <thead>
        <tr>
          <th>Degree / Qualification</th>
          <th>Institution</th>
          <th>Score / Year</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>${escapeHtml(profile.education.degree)}</strong></td>
          <td>${escapeHtml(profile.education.university)}</td>
          <td>CGPA: ${escapeHtml(String(profile.education.cgpa))} | ${escapeHtml(profile.education.duration || '2023–2027')}</td>
        </tr>
        ${secondaryRow}
      </tbody>
    </table>`;

  const skillsHtml = `<ul class="skills-list">${(tailoredData.skillGroups || [])
    .map(
      (g) =>
        `<li><span class="skill-cat">${escapeHtml(g.category)}:</span> ${escapeHtml((g.items || []).join(', '))}</li>`
    )
    .join('')}</ul>`;

  const experienceHtml = (profile.experience || [])
    .map(
      (exp) => `
      <div class="entry">
        <div class="entry-header">
          <span>${escapeHtml(exp.title)}</span>
          <span class="entry-meta">${escapeHtml(exp.duration)}</span>
        </div>
        <ul>
          ${(exp.details || []).map((d) => `<li>${escapeHtml(d)}</li>`).join('')}
        </ul>
      </div>`
    )
    .join('');

  const projectsHtml = (tailoredData.projects || [])
    .map(
      (proj) => `
      <div class="entry">
        <div class="entry-header">
          <span>${escapeHtml(proj.name)}</span>
          <span class="entry-meta">${escapeHtml(proj.year || '')}</span>
        </div>
        <ul>
          ${(proj.bullets || []).map((b) => `<li>${escapeHtml(b)}</li>`).join('')}
        </ul>
      </div>`
    )
    .join('');

  const certificationsHtml = `<ul class="cert-list">${(profile.certifications || [])
    .map((c) => `<li>${escapeHtml(c)}</li>`)
    .join('')}</ul>`;

  const renderedHtml = templateHtml
    .replaceAll('{{NAME}}', escapeHtml(profile.name))
    .replaceAll('{{HEADLINE}}', escapeHtml(profile.headline || 'Software Engineer | Core Java & Full-Stack Web Developer'))
    .replaceAll('{{CONTACT_LINE}}', contactParts.join(' &nbsp;|&nbsp; '))
    .replaceAll('{{SUMMARY}}', escapeHtml(tailoredData.tailoredSummary))
    .replaceAll('{{EDUCATION_SECTION}}', educationHtml)
    .replaceAll('{{SKILLS_SECTION}}', skillsHtml)
    .replaceAll('{{EXPERIENCE_SECTION}}', experienceHtml)
    .replaceAll('{{PROJECTS_SECTION}}', projectsHtml)
    .replaceAll('{{CERTIFICATIONS_SECTION}}', certificationsHtml);

  const safeName = outputFileName.endsWith('.pdf') ? outputFileName : `${outputFileName}.pdf`;
  const pdfPath = path.join(outputDir, safeName);

  const browser = await launchChromium({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 816, height: 1056 },
    });
    await page.setContent(renderedHtml, { waitUntil: 'load' });

    const contentHeight = await page.evaluate(() => {
      const el = document.querySelector('.resume-page') || document.body;
      return el.getBoundingClientRect().height;
    });

    const maxPrintablePx = 975;
    const scale =
      contentHeight > maxPrintablePx
        ? Math.max(0.82, Number((maxPrintablePx / contentHeight).toFixed(3)))
        : 1;

    await page.pdf({
      path: pdfPath,
      format: 'Letter',
      printBackground: true,
      scale,
      margin: {
        top: '0.35in',
        bottom: '0.35in',
        left: '0.42in',
        right: '0.42in',
      },
      pageRanges: '1',
    });

    return {
      pdfPath,
      fileName: safeName,
      publicUrl: `/output/${encodeURIComponent(safeName)}`,
      scaleUsed: scale,
    };
  } finally {
    await browser.close();
  }
}

/**
 * Runs the iterative ATS scorer & surgical tailoring pipeline (preserving all 7 sections
 * and all 3 projects without Unity/C#), renders a 1-page PDF in output/, and returns
 * before/after ATS scores, exact keywords added, diff, and PDF metadata.
 */
export async function tailorResume(job, profile) {
  const uploadedMeta = await loadUploadedResumeMeta();
  const baselineText = uploadedMeta?.extractedText || buildBaselineResumeText(profile);

  const atsResult = await analyzeAndOptimizeAts({
    resumeText: baselineText,
    job,
    profile,
  });

  const diff = buildResumeDiff(profile, atsResult.tailoredData);

  const fileName = `${sanitizeFilePart(profile.name)}_${sanitizeFilePart(job.company)}_${sanitizeFilePart(job.title)}_${job.id}.pdf`;
  const pdfResult = await renderResumePdfFromData({
    profile,
    tailoredData: atsResult.tailoredData,
    outputFileName: fileName,
  });

  return {
    tailoredData: atsResult.tailoredData,
    atsAnalysis: {
      beforeAtsScore: atsResult.beforeAtsScore,
      afterAtsScore: atsResult.afterAtsScore,
      passesRun: atsResult.passesRun,
      beforeBreakdown: atsResult.beforeBreakdown,
      afterBreakdown: atsResult.afterBreakdown,
      matchedKeywords: atsResult.matchedKeywords,
      missingKeywordsAdded: atsResult.missingKeywordsAdded,
      remainingMissingKeywords: atsResult.remainingMissingKeywords,
      sectionImprovements: atsResult.sectionImprovements,
    },
    usedUploadedResume: Boolean(uploadedMeta),
    uploadedResumeName: uploadedMeta?.originalName || null,
    diff,
    ...pdfResult,
    tailoredAt: new Date().toISOString(),
  };
}
