import fs from 'node:fs/promises';
import path from 'node:path';
import { Type } from '@google/genai';
import { getGeminiClient, getGeminiModel } from './geminiClient.js';

export const UPLOADED_RESUME_DIR = path.resolve(process.cwd(), 'profile', 'uploaded_resume');
export const UPLOADED_RESUME_META_PATH = path.join(UPLOADED_RESUME_DIR, 'resume_meta.json');

const ATS_PASS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    tailoredSummary: {
      type: Type.STRING,
      description:
        'Surgically refined 3-4 sentence summary keeping the candidate core summary intact while weaving in truthful JD keywords.',
    },
    skillGroups: {
      type: Type.ARRAY,
      description:
        'All 5 exact skill categories preserved. Keep existing skills intact; only surface JD-relevant truthful keywords or reorder within each category.',
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          items: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['category', 'items'],
      },
    },
    projects: {
      type: Type.ARRAY,
      description:
        'ONLY the 3 real projects (Manga Hub Website, Solar Detector, QR and Barcode Scanner App) with original bullets intact and minimal surgical keyword refinements in 1-2 phrases.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          name: { type: Type.STRING },
          year: { type: Type.STRING },
          techStack: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          bullets: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['name', 'bullets'],
      },
    },
    sectionImprovements: {
      type: Type.ARRAY,
      description: 'Concise log of surgical keyword edits made.',
      items: {
        type: Type.OBJECT,
        properties: {
          section: { type: Type.STRING },
          improvement: { type: Type.STRING },
        },
        required: ['section', 'improvement'],
      },
    },
  },
  required: ['tailoredSummary', 'skillGroups', 'projects', 'sectionImprovements'],
};

const KNOWN_TECH_DICTIONARY = [
  'java',
  'core java',
  'oop',
  'object-oriented',
  'multithreading',
  'concurrency',
  'collections',
  'javascript',
  'es6',
  'node.js',
  'nodejs',
  'express',
  'express.js',
  'rest',
  'restful',
  'api',
  'apis',
  'mysql',
  'sql',
  'rdbms',
  'database',
  'schema',
  'normalization',
  'crud',
  'python',
  'c',
  'data structures',
  'algorithms',
  'dsa',
  'html5',
  'css3',
  'html',
  'css',
  'frontend',
  'backend',
  'full-stack',
  'full stack',
  'android',
  'android studio',
  'android sdk',
  'zxing',
  'tensorflow',
  'tflite',
  'litert',
  'scikit-learn',
  'numpy',
  'pandas',
  'machine learning',
  'ai',
  'ml',
  'inference',
  'git',
  'github',
  'ci/cd',
  'agile',
  'sdlc',
  'cloud',
  'ibm cloud',
  'authentication',
  'session management',
  'jwt',
  'spring',
  'spring boot',
  'microservices',
  'react',
  'typescript',
  'docker',
  'linux',
  'aws',
  'testing',
  'debugging',
  'system design',
  'scalability',
];

const STRONG_ACTION_VERBS = [
  'architected',
  'built',
  'developed',
  'designed',
  'engineered',
  'implemented',
  'integrated',
  'maintained',
  'optimized',
  'delivered',
  'deployed',
  'automated',
  'configured',
  'leveraged',
  'leveraging',
  'processed',
  'managed',
];

const DEPTH_SIGNALS = [
  'oop',
  'multithreading',
  'multithreaded',
  'concurrency',
  'restful',
  'normalized',
  'relational',
  'schema',
  'token-based',
  'authentication',
  'low-latency',
  'inference',
  'pipeline',
  'real time',
  'persistence',
  'data structures',
  'agile',
  'sdlc',
  'query optimization',
];

const REQUIRED_SECTIONS = [
  'SUMMARY',
  'EDUCATION',
  'SKILLS',
  'TECHNICAL EXPERIENCE',
  'PROJECTS',
  'CERTIFICATIONS',
];

export async function loadUploadedResumeMeta() {
  try {
    const raw = await fs.readFile(UPLOADED_RESUME_META_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.extractedText) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function stemWord(w = '') {
  return String(w)
    .toLowerCase()
    .replace(/[^a-z0-9+#.]/g, '')
    .replace(/(?:ing|ed|es|s)$/i, '');
}

function textMatchesKeyword(haystackLower, haystackStems, keyword) {
  const kw = String(keyword || '').toLowerCase().trim();
  if (!kw) return false;
  if (haystackLower.includes(kw)) return true;

  const parts = kw.split(/[\s/\-]+/).filter((p) => p.length >= 2);
  if (!parts.length) return false;
  return parts.every((part) => haystackLower.includes(part) || haystackStems.has(stemWord(part)));
}

function extractJdKeywords(job = {}) {
  const jdText = `${job.title || ''}\n${job.description || ''}`.toLowerCase();
  const found = new Set();

  for (const kw of job.evaluation?.requiredSkills || []) {
    const clean = String(kw || '').trim();
    if (clean.length >= 2) found.add(clean);
  }

  for (const dictKw of KNOWN_TECH_DICTIONARY) {
    const escaped = dictKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (regex.test(jdText)) {
      found.add(dictKw);
    }
  }

  return [...found];
}

/**
 * Serializes master_profile.json (or tailored sections) into full plain text
 * matching Ishant's 7-section resume structure for deterministic ATS scoring.
 */
export function buildResumePlainText(profile, tailoredData = null) {
  const summary = tailoredData?.tailoredSummary || profile.baselineSummary || '';
  const skillGroups = tailoredData?.skillGroups || profile.skillGroups || [];
  const projects = tailoredData?.projects || profile.projects || [];

  const skills = skillGroups.map((g) => `${g.category}: ${(g.items || []).join(', ')}`).join('\n');

  const projectsText = projects
    .map(
      (p) =>
        `${p.name} ${p.year || ''}\n` + (p.bullets || []).map((b) => `- ${b}`).join('\n')
    )
    .join('\n\n');

  const exp = (profile.experience || [])
    .map((e) => `${e.title} (${e.duration})\n${(e.details || []).map((d) => `- ${d}`).join('\n')}`)
    .join('\n\n');

  const secondaryEdu = profile.secondaryEducation
    ? `\n${profile.secondaryEducation.degree} | ${profile.secondaryEducation.institution} | CGPA: ${profile.secondaryEducation.cgpa} | ${profile.secondaryEducation.duration}`
    : '';

  return [
    `${profile.name}`,
    `${profile.headline || 'Software Engineer | Core Java & Full-Stack Web Developer'}`,
    `${profile.location || 'Greater Noida, India'} | ${profile.phone || ''} | ${profile.email || ''} | GitHub: ${profile.github || ''}`,
    'SUMMARY',
    summary,
    'EDUCATION',
    `${profile.education?.degree} | ${profile.education?.university} | CGPA: ${profile.education?.cgpa} | ${profile.education?.duration || '2023–2027'}${secondaryEdu}`,
    'SKILLS',
    skills,
    'TECHNICAL EXPERIENCE',
    exp,
    'PROJECTS',
    projectsText,
    'CERTIFICATIONS',
    (profile.certifications || []).join('\n'),
  ].join('\n');
}

export function buildBaselineResumeText(profile) {
  return buildResumePlainText(profile, null);
}

/**
 * Deterministic multi-factor ATS parser scorer (0-100) modeled on Workday/Greenhouse/Superset:
 * - Hard & Technical Keyword Match: 50%
 * - Role Title & Summary Alignment: 20%
 * - Action Verbs & Technical Depth: 15%
 * - Section Completeness & 1-Page Parsability: 15%
 */
export function computeDeterministicAtsScore({ resumeText = '', job = {} } = {}) {
  const fullText = String(resumeText || '');
  const lower = fullText.toLowerCase();
  const stemSet = new Set(
    lower
      .split(/[^a-z0-9+#.]+/)
      .filter((t) => t.length >= 2)
      .map(stemWord)
  );

  // 1. Hard & Technical Keyword Match (50 pts)
  const jdKeywords = extractJdKeywords(job);
  const matchedKeywords = [];
  const missingKeywords = [];

  for (const kw of jdKeywords) {
    if (textMatchesKeyword(lower, stemSet, kw)) {
      matchedKeywords.push(kw);
    } else {
      missingKeywords.push(kw);
    }
  }

  const keywordRatio = jdKeywords.length ? matchedKeywords.length / jdKeywords.length : 0.75;
  const keywordMatchScore = Math.round(keywordRatio * 50);

  // 2. Role Title & Summary Alignment (20 pts)
  const summarySlice = lower.slice(0, 1200);
  const summaryStems = new Set(
    summarySlice
      .split(/[^a-z0-9+#.]+/)
      .filter((t) => t.length >= 2)
      .map(stemWord)
  );
  const titleTokens = String(job.title || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter(
      (t) =>
        t.length >= 3 &&
        !['intern', 'fresher', '2027', 'batch', 'hiring', 'off', 'campus', 'drive'].includes(t)
    );

  let titleHits = 0;
  for (const tok of titleTokens) {
    if (summarySlice.includes(tok) || summaryStems.has(stemWord(tok))) {
      titleHits += 1;
    }
  }
  const titleRatio = titleTokens.length ? titleHits / titleTokens.length : 0.7;
  const roleSummaryScore = Math.round(Math.min(1, titleRatio * 1.15) * 20);

  // 3. Action Verbs & Technical Depth (15 pts)
  const verbHits = STRONG_ACTION_VERBS.filter((v) => lower.includes(v)).length;
  const depthHits = DEPTH_SIGNALS.filter((d) => lower.includes(d)).length;
  const actionVerbDepthScore = Math.min(
    15,
    Math.round((Math.min(verbHits, 6) / 6) * 8 + (Math.min(depthHits, 7) / 7) * 7)
  );

  // 4. Section Completeness & Single-Page Parsability (15 pts)
  const sectionHits = REQUIRED_SECTIONS.filter((sec) => fullText.toUpperCase().includes(sec)).length;
  const hasContact = lower.includes('@') && lower.includes('github');
  const lenOk = fullText.length >= 1400 && fullText.length <= 5200;
  const completenessScore = Math.min(
    15,
    Math.round((sectionHits / REQUIRED_SECTIONS.length) * 11 + (hasContact ? 2 : 0) + (lenOk ? 2 : 1))
  );

  const totalScore = Math.max(
    0,
    Math.min(100, keywordMatchScore + roleSummaryScore + actionVerbDepthScore + completenessScore)
  );

  return {
    totalScore,
    breakdown: {
      keywordMatchScore,
      roleSummaryScore,
      actionVerbDepthScore,
      completenessScore,
    },
    matchedKeywords,
    missingKeywords,
  };
}

/**
 * Enforces surgical preservation: locks all 5 skill categories, locks ONLY Ishant's 3 real
 * projects (zero Unity/C#), and prevents wiping core skills or bullets.
 */
function preserveSurgicalStructure(profile, candidate) {
  const baselineGroups = profile.skillGroups || [];
  const candGroups = Array.isArray(candidate?.skillGroups) ? candidate.skillGroups : [];

  const mergedSkillGroups = baselineGroups.map((baseGrp) => {
    const match = candGroups.find(
      (g) => String(g.category || '').toLowerCase() === baseGrp.category.toLowerCase()
    );
    const candItems = Array.isArray(match?.items) ? match.items : [];
    const seen = new Set();
    const merged = [];

    // Prioritize candidate-ordered items (excluding Unity/C#), then ensure every baseline item remains
    for (const item of [...candItems, ...baseGrp.items]) {
      const clean = String(item || '').trim();
      if (!clean || /\b(unity|c#)\b/i.test(clean)) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(clean);
    }

    return {
      category: baseGrp.category,
      items: merged,
    };
  });

  const baselineProjects = profile.projects || [];
  const candProjects = Array.isArray(candidate?.projects) ? candidate.projects : [];

  const mergedProjects = baselineProjects.map((baseProj) => {
    const match = candProjects.find((p) => {
      const pName = String(p.name || '').toLowerCase();
      return (
        pName.includes(baseProj.name.split('—')[0].trim().toLowerCase()) ||
        (p.id && p.id === baseProj.id)
      );
    });

    const bullets =
      Array.isArray(match?.bullets) && match.bullets.length >= baseProj.bullets.length
        ? match.bullets.slice(0, 2).filter((b) => !/\b(unity|c#)\b/i.test(b))
        : baseProj.bullets;

    return {
      id: baseProj.id,
      name: baseProj.name,
      year: baseProj.year,
      techStack: baseProj.techStack,
      bullets: bullets.length ? bullets : baseProj.bullets,
    };
  });

  const rawSummary = String(candidate?.tailoredSummary || profile.baselineSummary || '').trim();
  const safeSummary = /\b(unity|c#)\b/i.test(rawSummary) ? profile.baselineSummary : rawSummary;

  return {
    tailoredSummary: safeSummary || profile.baselineSummary,
    skillGroups: mergedSkillGroups,
    projects: mergedProjects,
    sectionImprovements: Array.isArray(candidate?.sectionImprovements)
      ? candidate.sectionImprovements
      : [],
  };
}

async function runSingleAtsPass({ ai, model, profile, currentData, job, missingKeywords, passNumber }) {
  const systemInstruction = `You are a surgical ATS resume optimizer for Ishant.
STRICT PRESERVATION RULES:
1. NEVER wipe or rewrite the whole resume structure. Lock all 7 sections and keep 100% of his core bullets intact.
2. Keep ALL 5 skill categories (${profile.skillGroups.map((g) => g.category).join(', ')}) and all existing skills.
3. Keep ONLY his 3 real projects (${profile.projects.map((p) => p.name).join('; ')}) with 2 bullets each. NEVER add Unity or C#.
4. Make ONLY minimal, surgical keyword additions in the Summary, Skills list, and 1-2 project bullet phrases where truthful to Ishant's actual stack/projects.
5. NEVER invent fake experience, employers, tools, or fake numeric metrics.`;

  const prompt = `PASS ${passNumber} — TARGET MISSING JD KEYWORDS TO SURFACE (ONLY IF TRUTHFUL TO ISHANT'S STACK):
${missingKeywords.join(', ') || 'General alignment'}

CURRENT RESUME SECTIONS:
${JSON.stringify(
  {
    tailoredSummary: currentData.tailoredSummary,
    skillGroups: currentData.skillGroups,
    projects: currentData.projects,
  },
  null,
  2
)}

CANDIDATE TRUTH FACTS:
${JSON.stringify(
  {
    coreStack: profile.coreStack,
    experience: profile.experience,
    certifications: profile.certifications,
  },
  null,
  2
)}

TARGET JOB:
Title: ${job.title}
Company: ${job.company}
Description:
${(job.description || '').slice(0, 9000)}`;

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: ATS_PASS_SCHEMA,
      temperature: 0.15,
    },
  });

  if (!response.text) {
    throw new Error(`Gemini returned empty response on ATS pass ${passNumber}.`);
  }

  return preserveSurgicalStructure(profile, JSON.parse(response.text));
}

/**
 * Runs deterministic baseline scoring + iterative surgical ATS optimization loop:
 * score baseline -> minimal keyword edits -> re-score -> if < 82, run Pass 2 -> re-score.
 */
export async function analyzeAndOptimizeAts({ resumeText, job, profile }) {
  const ai = getGeminiClient();
  const model = getGeminiModel();

  const baselineText = (resumeText || '').trim() || buildBaselineResumeText(profile);
  const beforeResult = computeDeterministicAtsScore({ resumeText: baselineText, job });

  const initialData = {
    tailoredSummary: profile.baselineSummary,
    skillGroups: profile.skillGroups,
    projects: profile.projects,
    sectionImprovements: [],
  };

  // Pass 1
  const pass1Data = await runSingleAtsPass({
    ai,
    model,
    profile,
    currentData: initialData,
    job,
    missingKeywords: beforeResult.missingKeywords,
    passNumber: 1,
  });
  const pass1Text = buildResumePlainText(profile, pass1Data);
  const pass1Result = computeDeterministicAtsScore({ resumeText: pass1Text, job });

  let bestData = pass1Data;
  let bestResult = pass1Result;
  let passesRun = 1;

  // Iterative Pass 2 if ATS score is still below 82 and missing keywords remain
  if (pass1Result.totalScore < 82 && pass1Result.missingKeywords.length > 0) {
    passesRun = 2;
    const pass2Data = await runSingleAtsPass({
      ai,
      model,
      profile,
      currentData: pass1Data,
      job,
      missingKeywords: pass1Result.missingKeywords,
      passNumber: 2,
    });
    const pass2Text = buildResumePlainText(profile, pass2Data);
    const pass2Result = computeDeterministicAtsScore({ resumeText: pass2Text, job });

    if (pass2Result.totalScore >= pass1Result.totalScore) {
      bestData = {
        ...pass2Data,
        sectionImprovements: [
          ...(pass1Data.sectionImprovements || []),
          ...(pass2Data.sectionImprovements || []),
        ],
      };
      bestResult = pass2Result;
    }
  }

  const beforeMatchedSet = new Set(beforeResult.matchedKeywords.map((k) => k.toLowerCase()));
  const keywordsAdded = bestResult.matchedKeywords.filter(
    (k) => !beforeMatchedSet.has(k.toLowerCase())
  );

  return {
    beforeAtsScore: beforeResult.totalScore,
    afterAtsScore: Math.max(beforeResult.totalScore, bestResult.totalScore),
    passesRun,
    beforeBreakdown: beforeResult.breakdown,
    afterBreakdown: bestResult.breakdown,
    matchedKeywords: bestResult.matchedKeywords,
    missingKeywordsAdded: keywordsAdded,
    remainingMissingKeywords: bestResult.missingKeywords,
    sectionImprovements: bestData.sectionImprovements,
    tailoredData: {
      tailoredSummary: bestData.tailoredSummary,
      skillGroups: bestData.skillGroups,
      projects: bestData.projects,
    },
  };
}
