import {
  DEFAULT_USER_AGENT,
  NON_TECH_TITLE_PATTERNS,
  SENIOR_TITLE_PATTERN,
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

const CAREERLIFT_MCP_URL = 'https://www.carrerlift.in/api/mcp';
const CAREERLIFT_PORTAL_TIMEOUT_MS = 15000;

// Ordered strictly by Skill Tier: Priority 1 (Java/JS/Web) -> Priority 2 (Testing/QA) -> Priority 3 (Python)
export const CAREERLIFT_TIER_SEARCHES = [
  { query: 'java', tierHint: 'TIER_1_JAVA_WEB' },
  { query: 'full stack', tierHint: 'TIER_1_JAVA_WEB' },
  { query: 'javascript', tierHint: 'TIER_1_JAVA_WEB' },
  { type: 'Internship', tierHint: 'TIER_1_JAVA_WEB' },
  { query: 'qa', tierHint: 'TIER_2_TESTING_QA' },
  { query: 'testing', tierHint: 'TIER_2_TESTING_QA' },
  { query: 'python', tierHint: 'TIER_3_PYTHON_LOW' },
];

async function callCareerliftMcp(toolName, args, signal) {
  const res = await fetch(CAREERLIFT_MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': DEFAULT_USER_AGENT,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Math.floor(Math.random() * 100000) + 1,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args,
      },
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(`Careerlift MCP HTTP ${res.status}`);
  }

  const data = await res.json();
  if (data?.error) {
    throw new Error(data.error.message || 'Careerlift MCP error');
  }
  const textParts = Array.isArray(data?.result?.content)
    ? data.result.content.filter((c) => c?.type === 'text' && c.text).map((c) => c.text)
    : [];
  return textParts.join('\n');
}

/**
 * Parses Careerlift MCP `search_jobs` text output into structured listings.
 */
export function parseCareerliftSearchText(text = '') {
  if (!text) return [];
  const blocks = String(text)
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.includes('slug:') && b.includes('link:'));

  const entries = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const header = lines[0] || '';
    const headerMatch = header.match(
      /^(.+?)\s+at\s+(.+?)(?:\s+\(([^)]+)\))?\s+[—–-]\s+(.+?)\s+\[([^\]]+)\]\s+posted\s+(\d{4}-\d{2}-\d{2})$/i
    );
    if (!headerMatch) continue;

    const slugLine = lines.find((l) => /^slug:\s*/i.test(l)) || '';
    const linkLine = lines.find((l) => /^link:\s*/i.test(l)) || '';
    const snippetLines = lines.slice(1).filter((l) => !/^(slug|link):/i.test(l));

    const slug = slugLine.replace(/^slug:\s*/i, '').trim();
    const link = linkLine.replace(/^link:\s*/i, '').trim();
    if (!slug && !link) continue;

    entries.push({
      title: headerMatch[1].trim(),
      company: headerMatch[2].trim(),
      location: (headerMatch[3] || '').trim() || 'India (Not Specified)',
      salary: headerMatch[4].trim() || 'Paid - Not Disclosed',
      jobType: headerMatch[5].trim(),
      postedAt: headerMatch[6].trim(),
      slug,
      link: link || `https://www.carrerlift.in/jobs/${slug}`,
      snippet: snippetLines.join('\n').trim(),
    });
  }

  return entries;
}

/**
 * Parses Careerlift MCP `get_job` text response to extract external apply link & full JD.
 */
export function parseCareerliftJobDetailText(text = '') {
  if (!text) return {};
  const locationMatch = text.match(/^Location:\s*(.+)$/im);
  const payMatch = text.match(/^Pay:\s*(.+)$/im);
  const typeMatch = text.match(/^Type:\s*(.+)$/im);
  const postedMatch = text.match(/^Posted:\s*(.+)$/im);
  const pageMatch = text.match(/^Page:\s*(.+)$/im);
  const applyLinkMatch = text.match(/^Apply\s+link:\s*(.+)$/im);
  const descIdx = text.search(/^Description:\s*/im);

  return {
    location: locationMatch?.[1]?.trim() || '',
    salary: payMatch?.[1]?.trim() || '',
    jobType: typeMatch?.[1]?.trim() || '',
    postedAt: postedMatch?.[1]?.trim() || '',
    pageUrl: pageMatch?.[1]?.trim() || '',
    applyUrl: applyLinkMatch?.[1]?.trim() || '',
    description: descIdx > -1 ? text.slice(descIdx).replace(/^Description:\s*/i, '').trim() : '',
  };
}

function buildCareerliftLocationArg(requestedLocation = '') {
  const req = String(requestedLocation || '').trim();
  if (!req || /all|any|^india$/i.test(req)) return undefined;
  if (/ncr|delhi|noida|gurugram/i.test(req)) return 'Delhi NCR';
  if (/remote/i.test(req)) return 'Remote';
  return req;
}

/**
 * Fetches live Indian jobs & internships from Careerlift (`www.carrerlift.in`)
 * via its low-RAM JSON-RPC MCP endpoint, enforcing a strict 15-second timeout
 * and mapping results to the unified Job Hunter schema (`source: 'careerlift'`).
 */
export async function searchCareerlift({
  query = 'Software Engineer Intern 2027',
  location = 'All India',
  limit = 8,
  existingJobs = [],
  timeoutMs = CAREERLIFT_PORTAL_TIMEOUT_MS,
} = {}) {
  const maxResults = Math.min(Math.max(Number(limit) || 8, 1), 25);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let rawCount = 0;
  const candidates = [];

  try {
    const locArg = buildCareerliftLocationArg(location);
    const priority1And2 = CAREERLIFT_TIER_SEARCHES.filter((q) => q.tierHint !== 'TIER_3_PYTHON_LOW');
    const priority3 = CAREERLIFT_TIER_SEARCHES.filter((q) => q.tierHint === 'TIER_3_PYTHON_LOW');

    const runBatch = async (queries) => {
      const settled = await Promise.allSettled(
        queries.map((spec) => {
          const args = { page: 1 };
          if (spec.query) args.query = spec.query;
          if (spec.type) args.type = spec.type;
          if (locArg) args.location = locArg;
          return callCareerliftMcp('search_jobs', args, controller.signal).then(parseCareerliftSearchText);
        })
      );

      const batchOut = [];
      for (const item of settled) {
        if (item.status === 'fulfilled' && Array.isArray(item.value)) {
          rawCount += item.value.length;
          batchOut.push(...item.value);
        }
      }
      return batchOut;
    };

    const collectedEntries = await runBatch(priority1And2);
    // Only query Priority 3 (Python) if fewer than requested tech jobs were discovered in Tier 1 & Tier 2
    if (collectedEntries.length < maxResults) {
      collectedEntries.push(...(await runBatch(priority3)));
    }

    const seenSlugs = new Set();
    for (const entry of collectedEntries) {
      const dedupeId = entry.slug || entry.link;
      if (seenSlugs.has(dedupeId)) continue;
      seenSlugs.add(dedupeId);

      if (NON_TECH_TITLE_PATTERNS.some((re) => re.test(entry.title))) continue;
      if (SENIOR_TITLE_PATTERN.test(entry.title) && !/\b(intern|fresher|trainee|junior)\b/i.test(entry.title)) {
        continue;
      }

      const normLoc = /^india \(not specified\)$/i.test(entry.location) ? 'India' : entry.location;
      const combinedSnippet = `${entry.snippet}\n${normLoc}\n${entry.salary}\n${entry.jobType}`;
      if (isUnpaidOrFeeListing(entry.title, entry.salary, combinedSnippet)) continue;
      if (!isIndiaLocation(normLoc, 'careerlift', `${entry.title}\n${combinedSnippet}`)) continue;
      if (!matchesLocationFilter(normLoc, location, 'careerlift', `${entry.title}\n${combinedSnippet}`)) {
        continue;
      }
      if (scoreTechJob({ title: entry.title, description: combinedSnippet }, query) <= 0) {
        continue;
      }

      candidates.push({
        id: makeJobId(`careerlift::${entry.slug || entry.link}`),
        title: entry.title,
        company: entry.company,
        location: normLoc,
        salary: entry.salary,
        stipend: entry.salary,
        stipendOrSalary: entry.salary,
        applyUrl: entry.link,
        sourceUrl: entry.link,
        source: 'careerlift',
        postedAt: entry.postedAt,
        jobType: entry.jobType,
        slug: entry.slug,
        batchEligibility: extractBatchEligibility(`${entry.title}\n${entry.snippet}`),
        deadline: '',
        roleType: classifyRoleTypeHeuristic(entry.title, entry.snippet),
        skillTier: classifySkillTierHeuristic(entry.title, entry.snippet),
        description: [
          `Role: ${entry.title}`,
          `Company: ${entry.company}`,
          `Location: ${normLoc}`,
          `Pay: ${entry.salary}`,
          `Type: ${entry.jobType}`,
          `Posted: ${entry.postedAt}`,
          '',
          entry.snippet,
        ].join('\n'),
        scrapedAt: new Date().toISOString(),
      });
    }

    const prioritized = selectPrioritizedByTier(candidates, maxResults + 2);

    // Enrich top candidates with full JD & direct external applyUrl via get_job
    await Promise.allSettled(
      prioritized.slice(0, Math.min(prioritized.length, maxResults)).map(async (job) => {
        if (!job.slug) return;
        try {
          const detailText = await callCareerliftMcp(
            'get_job',
            { slug: job.slug },
            controller.signal
          );
          const detail = parseCareerliftJobDetailText(detailText);
          if (detail.description && detail.description.length > 40) {
            job.description = [
              `Role: ${job.title}`,
              `Company: ${job.company}`,
              `Location: ${detail.location || job.location}`,
              `Pay: ${detail.salary || job.salary}`,
              `Posted: ${detail.postedAt || job.postedAt}`,
              '',
              detail.description,
            ].join('\n');
            job.batchEligibility = extractBatchEligibility(`${job.title}\n${detail.description}`);
          }
          if (detail.applyUrl) {
            job.applyUrl = detail.applyUrl;
          }
          if (detail.salary) {
            job.salary = detail.salary;
            job.stipend = detail.salary;
            job.stipendOrSalary = detail.salary;
          }
        } catch {
          // Keep summary card data if get_job times out or fails
        }
      })
    );

    const cleaned = prioritized
      .filter((job) => !isUnpaidOrFeeListing(job.title, job.salary, job.description))
      .map(({ slug: _slug, ...rest }) => rest);

    const brandNew = deduplicateAgainstExisting(cleaned, existingJobs).slice(0, maxResults);

    console.log(
      `[Scraper][Careerlift] Raw extracted: ${rawCount} | Passed India+tech filter: ${candidates.length} | Returning: ${brandNew.length}`
    );

    return {
      jobs: brandNew,
      rawCount,
      filteredCount: candidates.length,
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      console.warn(`[Scraper][Careerlift] Timed out after ${timeoutMs}ms — returning partial (${candidates.length}) cleanly.`);
      const brandNew = deduplicateAgainstExisting(selectPrioritizedByTier(candidates, maxResults), existingJobs);
      return { jobs: brandNew.slice(0, maxResults), rawCount, filteredCount: candidates.length };
    }
    console.warn(`[Scraper][Careerlift] Non-fatal error: ${err.message}`);
    return { jobs: [], rawCount, filteredCount: 0 };
  } finally {
    clearTimeout(timer);
  }
}
