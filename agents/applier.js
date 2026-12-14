import fs from 'node:fs/promises';
import path from 'node:path';
import { getPersistentChromiumContext, isHeadlessCloudEnvironment } from './browserHelper.js';

/**
 * Ensures the persistent Playwright context directory exists and opens a visible browser
 * with saved logins, autofills standard application fields, attaches the tailored PDF,
 * and leaves the browser open without clicking Submit.
 * On Render/headless cloud environments, skips opening a visible browser window and advises
 * using direct HR email apply or running portal autofill locally.
 */
export async function launchAndAutofill({ job, profile, pdfPath }) {
  if (!job?.applyUrl) {
    throw new Error('Job does not have an applyUrl.');
  }

  const resolvedPdfPath = path.resolve(pdfPath);
  try {
    await fs.access(resolvedPdfPath);
  } catch {
    throw new Error(`Tailored resume PDF not found at ${resolvedPdfPath}. Please tailor the resume first.`);
  }

  if (isHeadlessCloudEnvironment()) {
    return {
      status: 'skipped_headless_cloud',
      applyUrl: job.applyUrl,
      pdfAttached: false,
      pdfPath: resolvedPdfPath,
      filledFields: [],
      warnings: [
        'Interactive portal autofill is unavailable on Render/headless cloud (no desktop display).',
      ],
      message:
        'Running on Render/cloud environment without an interactive desktop screen. Use direct HR email apply or run portal autofill locally to review and submit.',
    };
  }

  const context = await getPersistentChromiumContext({
    headless: false,
    viewport: null,
    args: ['--start-maximized'],
  });

  const page = await context.newPage();
  await page.goto(job.applyUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  // Give client-side ATS embeds (Greenhouse/Lever/Ashby/etc.) a moment to mount
  await page.waitForTimeout(2000);

  const nameParts = String(profile.name || 'Ishant').trim().split(/\s+/);
  const firstName = nameParts[0] || '';
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

  const candidateData = {
    fullName: profile.name || 'Ishant',
    firstName,
    lastName,
    email: profile.email || '',
    phone: profile.phone || '',
    github: profile.github || '',
    linkedin: profile.linkedin || '',
    location: profile.location || '',
    cgpa: String(profile.education?.cgpa ?? '6.7'),
    degree: profile.education?.degree || 'B.Tech in Computer Science',
    university: profile.education?.university || 'AKTU',
    graduationYear: String(profile.education?.graduationYear ?? '2027'),
  };

  const filledFields = [];
  let resumeAttached = false;

  const frames = page.frames();
  for (const frame of frames) {
    try {
      const frameResult = await frame.evaluate((data) => {
        const filled = [];

        const getFieldSignal = (el) => {
          const id = el.id || '';
          let labelText = '';
          if (id) {
            const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (label) labelText = label.textContent || '';
          }
          if (!labelText) {
            const parentLabel = el.closest('label');
            if (parentLabel) labelText = parentLabel.textContent || '';
          }
          if (!labelText && el.parentElement) {
            const siblingLabel = el.parentElement.querySelector('label, .label, [class*="label"]');
            if (siblingLabel) labelText = siblingLabel.textContent || '';
          }
          return [
            labelText,
            el.getAttribute('aria-label') || '',
            el.getAttribute('placeholder') || '',
            el.getAttribute('name') || '',
            id,
            el.getAttribute('autocomplete') || '',
          ]
            .join(' ')
            .toLowerCase();
        };

        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          return (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            !el.disabled &&
            el.type !== 'hidden'
          );
        };

        const setInputValue = (el, val) => {
          if (!val) return false;
          if (el.value && el.value.trim().length > 0) return false;
          const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
          if (proto && proto.set) {
            proto.set.call(el, val);
          } else {
            el.value = val;
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        };

        const inputs = Array.from(document.querySelectorAll('input, textarea'));
        for (const el of inputs) {
          if (!isVisible(el)) continue;
          const type = (el.type || '').toLowerCase();
          if (['file', 'submit', 'button', 'checkbox', 'radio', 'hidden'].includes(type)) {
            continue;
          }

          const sig = getFieldSignal(el);
          let matchedKey = null;
          let value = '';

          if (/first[\s_-]?name|given[\s_-]?name/.test(sig)) {
            matchedKey = 'firstName';
            value = data.firstName;
          } else if (/last[\s_-]?name|family[\s_-]?name|surname/.test(sig)) {
            matchedKey = 'lastName';
            value = data.lastName;
          } else if (/\bemail\b|e-mail/.test(sig) || type === 'email') {
            matchedKey = 'email';
            value = data.email;
          } else if (/\bphone\b|\bmobile\b|\btel\b|contact number/.test(sig) || type === 'tel') {
            matchedKey = 'phone';
            value = data.phone;
          } else if (/github/.test(sig)) {
            matchedKey = 'github';
            value = data.github;
          } else if (/linkedin/.test(sig)) {
            matchedKey = 'linkedin';
            value = data.linkedin;
          } else if (/cgpa|\bgpa\b|grade/.test(sig)) {
            matchedKey = 'cgpa';
            value = data.cgpa;
          } else if (/graduation|grad[\s_-]?year|passout|batch/.test(sig)) {
            matchedKey = 'graduationYear';
            value = data.graduationYear;
          } else if (/university|college|school|institute/.test(sig)) {
            matchedKey = 'university';
            value = data.university;
          } else if (/degree|qualification|major|discipline/.test(sig)) {
            matchedKey = 'degree';
            value = data.degree;
          } else if (/portfolio|website|personal[\s_-]?url/.test(sig)) {
            matchedKey = 'github';
            value = data.github;
          } else if (/\bcity\b|\blocation\b|\baddress\b/.test(sig)) {
            matchedKey = 'location';
            value = data.location;
          } else if (/full[\s_-]?name|\byour name\b|\bname\b/.test(sig) && !/company|organization/.test(sig)) {
            matchedKey = 'fullName';
            value = data.fullName;
          }

          if (matchedKey && value && setInputValue(el, value)) {
            filled.push(matchedKey);
          }
        }

        return filled;
      }, candidateData);

      filledFields.push(...frameResult);

      // Check for resume file input in this frame
      if (!resumeAttached) {
        const fileInputs = await frame.locator('input[type="file"]').all();
        for (const fileInput of fileInputs) {
          const meta = await fileInput.evaluate((el) => {
            return `${el.name || ''} ${el.id || ''} ${el.accept || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
          });
          if (
            fileInputs.length === 1 ||
            /resume|cv|pdf|document|attachment/.test(meta)
          ) {
            await fileInput.setInputFiles(resolvedPdfPath);
            resumeAttached = true;
            break;
          }
        }
      }
    } catch {
      // Cross-origin frame or transient DOM state; continue scanning other frames
    }
  }

  const warnings = [];
  if (candidateData.email.includes('example.com')) {
    warnings.push(
      'profile/master_profile.json still has placeholder email (ishant.dev@example.com); update it before submitting.'
    );
  }
  if (candidateData.phone.includes('0000000000')) {
    warnings.push(
      'profile/master_profile.json still has placeholder phone (+91-0000000000); update it before submitting.'
    );
  }

  return {
    status: 'paused_for_manual_submit',
    applyUrl: job.applyUrl,
    pdfAttached: resumeAttached,
    pdfPath: resolvedPdfPath,
    filledFields: [...new Set(filledFields)],
    warnings,
    message:
      'Browser window left open with persistent profile (./browser-data). Review all fields and manually click Submit when ready.',
  };
}
