import * as cheerio from 'cheerio';
import {
  DEFAULT_USER_AGENT,
  NON_TECH_TITLE_PATTERNS,
  SENIOR_TITLE_PATTERN,
  INDIA_CITY_OR_COUNTRY_PATTERN,
  isUnpaidOrFeeListing,
  scoreTechJob,
  isIndiaLocation,
  matchesLocationFilter,
  classifyRoleTypeHeuristic,
  classifySkillTierHeuristic,
  selectPrioritizedByTier,
  extractBatchEligibility,
  deduplicateAgainstExisting,
  makeJobId,
} from './scraper.js';

const WELLFOUND_PORTAL_TIMEOUT_MS = 15000;

export const WELLFOUND_TARGET_URLS = [
  // Priority 1: Java, JavaScript, Full-Stack Web, Backend, Software Engineering (Delhi NCR + India)
  { url: 'https://wellfound.com/role/l/java-developer/india', tierHint: 'TIER_1_JAVA_WEB' },
  { url: 'https://wellfound.com/role/l/full-stack-engineer/new-delhi', tierHint: 'TIER_1_JAVA_WEB' },
  { url: 'https://wellfound.com/role/l/full-stack-engineer/india', tierHint: 'TIER_1_JAVA_WEB' },
  { url: 'https://wellfound.com/role/l/javascript-developer/india', tierHint: 'TIER_1_JAVA_WEB' },
  { url: 'https://wellfound.com/role/l/software-engineer/noida', tierHint: 'TIER_1_JAVA_WEB' },
  { url: 'https://wellfound.com/role/l/software-engineer/gurgaon', tierHint: 'TIER_1_JAVA_WEB' },
  { url: 'https://wellfound.com/role/l/software-engineer/india', tierHint: 'TIER_1_JAVA_WEB' },
  // Priority 2: QA / Software Testing
  { url: 'https://wellfound.com/role/l/qa-engineer/india', tierHint: 'TIER_2_TESTING_QA' },
];

function isCloudflareChallenge(status, html = '', headers = null) {
  if (status === 403 || status === 429 || status === 503) return true;
  const cfMitigated = headers?.get?.('cf-mitigated') || '';
  if (cfMitigated.toLowerCase().includes('challenge')) return true;
  if (!html) return false;
  const hasNextData = html.includes('__NEXT_DATA__');
  if (
    !hasNextData &&
    /(cf-challenge|challenge-platform|just a moment\.\.\.|attention required!\s*\|\s*cloudflare|enable javascript and cookies to continue)/i.test(
      html
    )
  ) {
    return true;
  }
  return false;
}

function buildWellfoundLocation(job) {
  const rawLocs = Array.isArray(job.locationNames) ? job.locationNames.filter(Boolean) : [];
  const indiaLocs = rawLocs.filter((loc) => INDIA_CITY_OR_COUNTRY_PATTERN.test(loc));
  const remoteAccepted = Array.isArray(job.acceptedRemoteLocationNames)
    ? job.acceptedRemoteLocationNames
    : [];
  const remoteIndia = Boolean(
    job.remote &&
      remoteAccepted.some((loc) => /\bindia\b/i.test(String(loc)))
  );

  if (indiaLocs.length && remoteIndia) {
    return `${indiaLocs.slice(0, 2).join(', ')}, India (Remote)`;
  }
  if (indiaLocs.length) {
    return `${indiaLocs.slice(0, 2).join(', ')}, India`;
  }
  if (remoteIndia) {
    return 'Remote (India)';
  }
  return rawLocs.slice(0, 2).join(', ') || 'Not specified';
}

/**
 * Parses Wellfound's embedded Next.js `__NEXT_DATA__` Apollo state into normalized job objects.
 */
export function parseWellfoundNextDataHtml(html = '', pageUrl = '') {
  if (!html) {
    return { blocked: false, jobs: [] };
  }

  const $ = cheerio.load(html);
  const nextDataText = $('#__NEXT_DATA__').first().text().trim();
  if (!nextDataText) {
    const blocked = isCloudflareChallenge(200, html, null);
    return { blocked, jobs: [] };
  }

  let parsed;
  try {
    parsed = JSON.parse(nextDataText);
  } catch {
    return { blocked: false, jobs: [] };
  }

  const apolloData =
    parsed?.props?.pageProps?.apolloState?.data ||
    parsed?.props?.pageProps?.__APOLLO_STATE__ ||
    {};

  // Map JobListingSearchResult ref -> owning StartupResult
  const startupByJobRef = new Map();
  for (const [key, value] of Object.entries(apolloData)) {
    if (!key.startsWith('StartupResult:') || !value) continue;
    const refs = Array.isArray(value.highlightedJobListings) ? value.highlightedJobListings : [];
    for (const refObj of refs) {
      if (refObj?.__ref) {
        startupByJobRef.set(refObj.__ref, value);
      }
    }
  }

  const jobs = [];
  for (const [key, item] of Object.entries(apolloData)) {
    if (!key.startsWith('JobListingSearchResult:') || !item || !item.title) continue;

    const startup = startupByJobRef.get(key) || {};
    const title = String(item.title || '').replace(/\s+/g, ' ').trim();
    const company = String(startup.name || 'Startup on Wellfound').replace(/\s+/g, ' ').trim();
    const minExp = item.yearsExperienceMin;

    // Exclude roles strictly requiring 2+ years unless explicitly intern/fresher in title
    if (
      typeof minExp === 'number' &&
      minExp >= 2 &&
      !/\b(intern|fresher|trainee|graduate|junior)\b/i.test(title)
    ) {
      continue;
    }
    if (SENIOR_TITLE_PATTERN.test(title) && !/\b(intern|fresher|trainee|junior)\b/i.test(title)) {
      continue;
    }
    if (NON_TECH_TITLE_PATTERNS.some((re) => re.test(title))) {
      continue;
    }

    const location = buildWellfoundLocation(item);
    const salary = String(item.compensation || '').replace(/\s+/g, ' ').trim() || 'Paid - Not Disclosed';
    const applyUrl = item.slug
      ? `https://wellfound.com/jobs/${item.id}-${item.slug}`
      : pageUrl || 'https://wellfound.com/jobs';
    const postedAt =
      typeof item.liveStartAt === 'number' && item.liveStartAt > 0
        ? new Date(item.liveStartAt * 1000).toISOString()
        : '';

    const description = [
      `Role: ${title}`,
      `Company: ${company}${startup.highConcept ? ` — ${startup.highConcept}` : ''}`,
      `Location: ${location}`,
      `Compensation: ${salary}`,
      item.jobType ? `Job Type: ${item.jobType}` : '',
      typeof minExp === 'number' ? `Minimum Experience: ${minExp} year(s)` : 'Experience: Fresher / 0-1 yrs',
      item.primaryRoleTitle ? `Category: ${item.primaryRoleTitle}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    if (isUnpaidOrFeeListing(title, salary, description)) {
      continue;
    }

    jobs.push({
      id: makeJobId(`wellfound::${item.id || applyUrl}`),
      title,
      company,
      location,
      salary,
      stipend: salary,
      stipendOrSalary: salary,
      applyUrl,
      sourceUrl: pageUrl || applyUrl,
      source: 'wellfound',
      postedAt,
      batchEligibility: extractBatchEligibility(`${title}\n${description}`),
      deadline: '',
      roleType: classifyRoleTypeHeuristic(title, description),
      skillTier: classifySkillTierHeuristic(title, description),
      description,
      scrapedAt: new Date().toISOString(),
    });
  }

  return { blocked: false, jobs };
}

/**
 * Lightweight HTTP scraper for Wellfound (`wellfound.com`) parsing `__NEXT_DATA__`.
 * Gracefully skips Cloudflare/403 blocks without launching Playwright Chromium and
 * enforces a strict 15-second total timeout.
 */
export async function searchWellfound({
  query = 'Software Engineer Intern 2027',
  location = 'All India',
  limit = 8,
  existingJobs = [],
  timeoutMs = WELLFOUND_PORTAL_TIMEOUT_MS,
} = {}) {
  const maxResults = Math.min(Math.max(Number(limit) || 8, 1), 25);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let rawCount = 0;
  let blockedCount = 0;
  const collected = [];

  try {
    const fetchResults = await Promise.allSettled(
      WELLFOUND_TARGET_URLS.map(async (target) => {
        const res = await fetch(target.url, {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
            'Cache-Control': 'no-cache',
            Referer: 'https://wellfound.com/',
          },
          redirect: 'follow',
          signal: controller.signal,
        });

        const html = await res.text().catch(() => '');
        if (isCloudflareChallenge(res.status, html, res.headers)) {
          blockedCount += 1;
          console.warn(
            `[Scraper][Wellfound] Blocked / Cloudflare challenge (HTTP ${res.status}) on ${target.url} — skipping cleanly.`
          );
          return [];
        }
        if (!res.ok) {
          console.warn(`[Scraper][Wellfound] HTTP ${res.status} on ${target.url} — skipping.`);
          return [];
        }

        const parsed = parseWellfoundNextDataHtml(html, target.url);
        if (parsed.blocked) {
          blockedCount += 1;
          console.warn(`[Scraper][Wellfound] Cloudflare Turnstile gate on ${target.url} — skipping cleanly.`);
          return [];
        }
        return parsed.jobs;
      })
    );

    const seenIds = new Set();
    for (const outcome of fetchResults) {
      if (outcome.status !== 'fulfilled' || !Array.isArray(outcome.value)) continue;
      rawCount += outcome.value.length;
      for (const job of outcome.value) {
        if (seenIds.has(job.id)) continue;
        seenIds.add(job.id);
        if (!isIndiaLocation(job.location, 'wellfound', job.description)) continue;
        if (!matchesLocationFilter(job.location, location, 'wellfound', `${job.title}\n${job.description}`)) {
          continue;
        }
        if (scoreTechJob(job, query) <= 0) continue;
        collected.push(job);
      }
    }

    const prioritized = selectPrioritizedByTier(collected, maxResults * 2);
    const brandNew = deduplicateAgainstExisting(prioritized, existingJobs).slice(0, maxResults);

    console.log(
      `[Scraper][Wellfound] Raw extracted: ${rawCount} | Blocked URLs: ${blockedCount} | Passed India+tech filter: ${collected.length} | Returning: ${brandNew.length}`
    );

    return {
      jobs: brandNew,
      rawCount,
      filteredCount: collected.length,
      blockedCount,
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      console.warn(`[Scraper][Wellfound] Timed out after ${timeoutMs}ms — returning partial (${collected.length}) cleanly.`);
      const brandNew = deduplicateAgainstExisting(selectPrioritizedByTier(collected, maxResults), existingJobs);
      return { jobs: brandNew.slice(0, maxResults), rawCount, filteredCount: collected.length, blockedCount };
    }
    console.warn(`[Scraper][Wellfound] Non-fatal error: ${err.message}`);
    return { jobs: [], rawCount, filteredCount: 0, blockedCount };
  } finally {
    clearTimeout(timer);
  }
}
