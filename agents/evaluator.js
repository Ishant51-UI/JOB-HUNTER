import { Type } from '@google/genai';
import { getGeminiClient, getGeminiModel } from './geminiClient.js';
import {
  isIndiaLocation,
  isUnpaidOrFeeListing,
  extractCompensationAndPPO,
  isDelhiNcrLocation,
  classifySkillTierHeuristic,
} from './scraper.js';

const VALID_SKILL_TIERS = new Set([
  'TIER_1_JAVA_WEB',
  'TIER_2_TESTING_QA',
  'TIER_3_PYTHON_LOW',
]);

export function computeSkillTierAndPriorityScore({
  baseFitScore = 0,
  requestedTier = '',
  title = '',
  description = '',
  isDelhiNCR = false,
  eligible = true,
}) {
  const skillTier = VALID_SKILL_TIERS.has(requestedTier)
    ? requestedTier
    : classifySkillTierHeuristic(title, description);

  if (!eligible) {
    return { skillTier, priorityScore: 0 };
  }

  let tierDelta = 0;
  if (skillTier === 'TIER_1_JAVA_WEB') tierDelta = 25;
  else if (skillTier === 'TIER_2_TESTING_QA') tierDelta = 10;
  else if (skillTier === 'TIER_3_PYTHON_LOW') tierDelta = -15;

  const ncrBoost = isDelhiNCR ? 15 : 0;
  const rawPriority = Number(baseFitScore || 0) + tierDelta + ncrBoost;
  const priorityScore = Math.max(0, Math.min(100, Math.round(rawPriority)));

  return { skillTier, priorityScore };
}

const EVALUATION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    eligible: {
      type: Type.BOOLEAN,
      description:
        'True for paid India-based internships, Superset off-campus drives, Walk-In drives, GET, and 0-1 yr roles unless outside India, unpaid/zero-stipend/fee-based, bans 2027 graduates, requires 2+ yrs experience, or states CGPA cutoff > 6.7.',
    },
    rejectionReason: {
      type: Type.STRING,
      description:
        'Empty string if eligible. Otherwise concise reason (non-India location, unpaid/training fee, CGPA > 6.7, batch exclusion, or 2+ yrs experience).',
    },
    roleCategory: {
      type: Type.STRING,
      enum: ['Tech', 'Semi-Tech'],
      description:
        "Classify as 'Semi-Tech' for Forward Deployed Engineer, Solutions Engineer, Technical Analyst, Sales/Customer Engineer; otherwise 'Tech'.",
    },
    skillTier: {
      type: Type.STRING,
      enum: ['TIER_1_JAVA_WEB', 'TIER_2_TESTING_QA', 'TIER_3_PYTHON_LOW'],
      description:
        "TIER_1_JAVA_WEB for Java/JS/HTML/CSS/Node.js/Express/MySQL/Full-Stack Web/Android Java; TIER_2_TESTING_QA for Manual/Automation Testing, QA Analyst, SDET; TIER_3_PYTHON_LOW for roles primarily requiring Python, Django, Flask, or Python ML/Data.",
    },
    fitScore: {
      type: Type.INTEGER,
      description: 'Base match score from 0 to 100 based on skills, projects, and role alignment.',
    },
    priorityScore: {
      type: Type.INTEGER,
      description:
        'Weighted priority score (0-100): fitScore +25 (TIER_1_JAVA_WEB), +10 (TIER_2_TESTING_QA), -15 (TIER_3_PYTHON_LOW), plus +15 if isDelhiNCR is true, clamped 0-100.',
    },
    stipendOrSalary: {
      type: Type.STRING,
      description:
        "Compensation string e.g. '₹15,000/month', '4.5 - 6 LPA', or 'Paid - Not Disclosed'.",
    },
    hasPPO: {
      type: Type.BOOLEAN,
      description: 'True if a Pre-Placement Offer (PPO) or full-time conversion is mentioned.',
    },
    ppoDetails: {
      type: Type.STRING,
      description: 'PPO package or conversion details if mentioned, else empty string.',
    },
    isDelhiNCR: {
      type: Type.BOOLEAN,
      description:
        'True if located in Delhi NCR (Noida, Greater Noida, Gurugram, Delhi, Ghaziabad, Faridabad).',
    },
    requiredSkills: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Key technical and domain skills requested in the job description.',
    },
    matchedSkills: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Required skills that directly match Ishant’s coreStack or projects.',
    },
    missingSkillsToLearn: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Required or preferred skills from the JD not yet present in Ishant’s profile.',
    },
    revisionChecklist: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Actionable list of specific CS fundamentals and stack topics Ishant should revise before applying/interviewing.',
    },
    likelyInterviewQuestions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Exactly 5 realistic interview questions tailored to this role and Ishant’s actual 3 projects (Manga Hub Website, Solar Detector, QR and Barcode Scanner App).',
    },
  },
  required: [
    'eligible',
    'rejectionReason',
    'roleCategory',
    'skillTier',
    'fitScore',
    'priorityScore',
    'stipendOrSalary',
    'hasPPO',
    'ppoDetails',
    'isDelhiNCR',
    'requiredSkills',
    'matchedSkills',
    'missingSkillsToLearn',
    'revisionChecklist',
    'likelyInterviewQuestions',
  ],
};

/**
 * Evaluates a job posting against Ishant's master profile using Gemini
 * with strict India-only, Paid-only, NCR priority, PPO extraction, and 6.7 CGPA rules.
 */
export async function evaluateJob(job, profile) {
  // 1. Deterministic strict India-only pre-check
  const loc = String(job.location || '').trim();
  const hasExplicitForeignOrNonIndiaLoc =
    loc &&
    loc.toLowerCase() !== 'not specified' &&
    !isIndiaLocation(loc, job.source || '', `${job.title}\n${job.description || ''}`);

  if (hasExplicitForeignOrNonIndiaLoc) {
    const earlyTier = classifySkillTierHeuristic(job.title, job.description);
    return {
      eligible: false,
      rejectionReason: `Outside India (${loc}). Strict India-only filter active.`,
      roleCategory: job.roleType === 'Semi-Tech' ? 'Semi-Tech' : 'Tech',
      skillTier: earlyTier,
      fitScore: 0,
      priorityScore: 0,
      stipendOrSalary: job.stipendOrSalary || job.stipend || '',
      hasPPO: false,
      ppoDetails: '',
      isDelhiNCR: false,
      requiredSkills: [],
      matchedSkills: [],
      missingSkillsToLearn: [],
      revisionChecklist: [],
      likelyInterviewQuestions: [],
      evaluatedAt: new Date().toISOString(),
    };
  }

  // 2. Deterministic strict Paid-only & Fee exclusion pre-check
  const rawStipend = job.stipendOrSalary || job.stipend || '';
  if (isUnpaidOrFeeListing(job.title, rawStipend, job.description)) {
    const earlyTier = classifySkillTierHeuristic(job.title, job.description);
    return {
      eligible: false,
      rejectionReason: 'Unpaid, zero-stipend, or training-fee listing (strict paid-only filter).',
      roleCategory: job.roleType === 'Semi-Tech' ? 'Semi-Tech' : 'Tech',
      skillTier: earlyTier,
      fitScore: 0,
      priorityScore: 0,
      stipendOrSalary: 'Unpaid / Fee',
      hasPPO: false,
      ppoDetails: '',
      isDelhiNCR: isDelhiNcrLocation(loc, `${job.title}\n${job.description || ''}`),
      requiredSkills: [],
      matchedSkills: [],
      missingSkillsToLearn: [],
      revisionChecklist: [],
      likelyInterviewQuestions: [],
      evaluatedAt: new Date().toISOString(),
    };
  }

  const ai = getGeminiClient();
  const model = getGeminiModel();
  const cgpaLimit = Number(profile.eligibilityRules?.cgpa) || 6.7;

  const systemInstruction = `You are a strict, accurate technical recruiting evaluator for Ishant (Greater Noida, Delhi NCR, India).
Evaluate the job posting strictly against Ishant's master profile and eligibility rules.

ELIGIBILITY RULES:
1. STRICT INDIA-ONLY LOCATION: Reject (eligible=false) ANY job outside India. Accept ONLY India jobs, with highest priority for Delhi NCR (Noida, Greater Noida, Gurugram, Delhi, Ghaziabad, Faridabad) and Remote India.
2. STRICT PAID-ONLY COMPENSATION: Reject (eligible=false) ALL unpaid internships, zero-stipend roles, or training-fee / registration-fee / pay-to-work listings.
3. DEFAULT TO eligible=true FOR PAID INDIA INTERNSHIPS & 0-1 YR ROLES: Mark eligible=true by default for paid India internships, Superset off-campus drives, Walk-In drives, Graduate Engineer Trainee (GET), Software Testing / QA / SDET roles (at both product firms and dedicated testing companies like BrowserStack, LambdaTest, Cigniti, TestingXperts, QASource, Qualitest), junior/fresher, and 0-1 year roles. Classify QA/SDET/Software Testing roles as roleCategory='Tech'. Do NOT require the literal string "2027" in the JD.
4. CGPA cutoff: Reject (eligible=false) ONLY if the job explicitly states a minimum CGPA cutoff strictly above ${cgpaLimit} (e.g., 7.0+, 7.5+, 8.0+, or >67% equivalent cutoff).
5. Graduation batch: Reject (eligible=false) ONLY if the job explicitly bans 2027 graduates or requires already-graduated status (e.g., "2024/2025 graduates only").
6. Full-time experience: Reject (eligible=false) ONLY if the job strictly requires 2+ years of full-time experience.

SKILL-TIER HIERARCHY & PRIORITY SCORE RULES:
- Classify every job into skillTier:
  - TIER_1_JAVA_WEB: Roles centered on Core Java, JavaScript, HTML5/CSS3, Node.js, Express.js, MySQL, Full-Stack Web, Backend Java/Node, or Android Java. (Base fitScore + 25 bonus)
  - TIER_2_TESTING_QA: Roles centered on Manual Testing, Automation Testing (including Java/Selenium), QA Analyst, QA Engineer, or SDET. (Base fitScore + 10 bonus)
  - TIER_3_PYTHON_LOW: Roles primarily requiring Python, Django, Flask, or Python ML/Data Science. Keep eligible=true if paid and criteria pass, but penalize priorityScore so they rank below Tier 1 and Tier 2. (Base fitScore - 15 penalty)
- Additional Delhi NCR boost: +15 points when located in Noida, Greater Noida, Gurugram, Delhi, Ghaziabad, or Faridabad.
- Clamp priorityScore between 0 and 100 (0 if eligible=false).

COMPENSATION, PPO & NCR PRIORITY:
- Extract stipendOrSalary (e.g. '₹15,000/month', '4.5 - 6 LPA', or 'Paid - Not Disclosed').
- Set hasPPO=true and extract ppoDetails if a Pre-Placement Offer (PPO) or full-time conversion is mentioned.
- Set isDelhiNCR=true if located in Noida, Greater Noida, Gurugram, Delhi, Ghaziabad, or Faridabad.

OUTPUT QUALITY:
- Never fabricate skills Ishant does not have (do not mention C# or Unity).
- Provide concrete revisionChecklist items and exactly 5 likelyInterviewQuestions referencing Ishant's actual 3 projects (Manga Hub Website, Solar Detector, QR and Barcode Scanner App).`;

  const prompt = `CANDIDATE MASTER PROFILE:
${JSON.stringify(profile, null, 2)}

JOB POSTING:
Title: ${job.title || 'Unknown'}
Company: ${job.company || 'Unknown'}
Location: ${job.location || 'Not specified'}
Stipend / Salary Hint: ${rawStipend || 'Not specified'}
Batch Eligibility: ${job.batchEligibility || 'Not specified'}
Deadline: ${job.deadline || 'Not specified'}
Walk-In Drive: ${job.isWalkIn ? 'Yes' : 'No'}
Preliminary Category: ${job.roleType || 'Tech'}
Apply URL: ${job.applyUrl || 'N/A'}

Full Job Description:
${(job.description || '').slice(0, 12000)}`;

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: EVALUATION_SCHEMA,
      temperature: 0.2,
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error('Gemini returned an empty evaluation response.');
  }

  const parsed = JSON.parse(text);
  const compFallback = extractCompensationAndPPO(rawStipend, job.description, job.title);
  const isDelhiNCR = Boolean(
    parsed.isDelhiNCR || job.isDelhiNCR || isDelhiNcrLocation(loc, `${job.title}\n${job.description || ''}`)
  );

  const eligible = Boolean(parsed.eligible);
  const fitScore = Math.max(0, Math.min(100, Math.round(Number(parsed.fitScore) || 0)));
  const { skillTier, priorityScore } = computeSkillTierAndPriorityScore({
    baseFitScore: fitScore,
    requestedTier: parsed.skillTier,
    title: job.title,
    description: job.description,
    isDelhiNCR,
    eligible,
  });

  return {
    eligible,
    rejectionReason: eligible ? '' : String(parsed.rejectionReason || 'Does not meet eligibility rules.'),
    roleCategory: parsed.roleCategory === 'Semi-Tech' ? 'Semi-Tech' : 'Tech',
    skillTier,
    fitScore,
    priorityScore,
    stipendOrSalary:
      parsed.stipendOrSalary && parsed.stipendOrSalary !== 'Paid - Not Disclosed'
        ? String(parsed.stipendOrSalary).trim()
        : compFallback.stipendOrSalary,
    hasPPO: Boolean(parsed.hasPPO || job.hasPPO || compFallback.hasPPO),
    ppoDetails: String(parsed.ppoDetails || job.ppoDetails || compFallback.ppoDetails || '').trim(),
    isDelhiNCR,
    requiredSkills: Array.isArray(parsed.requiredSkills) ? parsed.requiredSkills : [],
    matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills : [],
    missingSkillsToLearn: Array.isArray(parsed.missingSkillsToLearn) ? parsed.missingSkillsToLearn : [],
    revisionChecklist: Array.isArray(parsed.revisionChecklist) ? parsed.revisionChecklist : [],
    likelyInterviewQuestions: Array.isArray(parsed.likelyInterviewQuestions)
      ? parsed.likelyInterviewQuestions.slice(0, 5)
      : [],
    evaluatedAt: new Date().toISOString(),
  };
}
