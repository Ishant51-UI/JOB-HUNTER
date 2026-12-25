import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import {
  launchChromium,
  getPersistentChromiumContext,
  isCloudEnvironment,
} from './browserHelper.js';
import { searchWellfound } from './wellfound.js';
import { searchCareerlift } from './careerlift.js';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchPageHtml(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
      'Cache-Control': 'no-cache',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return await res.text();
}

async function fetchJsonSafe(url, timeoutMs = 10000) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'application/json',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return await res.json();
}

const SEMI_TECH_PATTERNS = [
  /forward\s+deployed/i,
  /solutions?\s+engineer/i,
  /technical\s+analyst/i,
  /sales\s+engineer/i,
  /pre[-\s]?sales/i,
  /customer\s+engineer/i,
  /solutions?\s+architect/i,
  /implementation\s+engineer/i,
  /product\s+analyst/i,
  /business\s+analyst/i,
];

export const NON_TECH_TITLE_PATTERNS = [
  /\boffice\s+assistant\b/i,
  /\bvirtual\s+assistant\b/i,
  /\bexecutive\s+assistant\b/i,
  /\badmin(?:istrative)?\s+assistant\b/i,
  /\badministrative\b/i,
  /\breceptionist\b/i,
  /\bdata\s+entry\b/i,
  /\bclerk\b/i,
  /\bcustomer\s+(?:support|service|care)\b/i,
  /\bcall\s+center\b/i,
  /\btelemarketer\b/i,
  /\bsales\b/i,
  /\bmarketing\b/i,
  /\baccount\s+(?:executive|manager)\b/i,
  /\bbusiness\s+development\b/i,
  /\bbookkeeper\b/i,
  /\baccounting\b/i,
  /\baccountant\b/i,
  /\brecruiter\b/i,
  /\bhuman\s+resources\b/i,
  /\bhr\s+(?:assistant|specialist|coordinator|manager)\b/i,
  /\bcopywriter\b/i,
  /\bcontent\s+writer\b/i,
  /\bsocial\s+media\b/i,
  /\bgraphic\s+designer\b/i,
  /\bvideo\s+editor\b/i,
  /\bnursing\b/i,
  /\bnurse\b/i,
  /\bmedical\b/i,
  /\bteacher\b/i,
  /\btutor\b/i,
];

const TECH_TITLE_WEIGHTS = [
  { pattern: /\b(software|sde|backend|full[-\s]?stack|frontend|web)\b/i, weight: 5 },
  { pattern: /\b(android|mobile|kotlin|java|javascript|node\.?js|express|python)\b/i, weight: 5 },
  { pattern: /\b(cloud|aws|ai|ml|machine\s+learning|applied\s+ml|tensorflow|data\s+engineer)\b/i, weight: 5 },
  {
    pattern:
      /\b(qa|sdet|quality\s+assurance|software\s+test(?:er|ing)?|test\s+engineer|automation\s+test(?:er|ing)?|manual\s+test(?:er|ing)?|api\s+test(?:er|ing)?|qa\s+analyst)\b/i,
    weight: 5,
  },
  { pattern: /\b(developer|engineer|programmer|devops|sre|graduate\s+engineer\s+trainee|get|off[-\s]?campus|superset)\b/i, weight: 4 },
  { pattern: /\b(forward\s+deployed|solutions?\s+engineer|technical\s+analyst)\b/i, weight: 3 },
];

const TESTING_ROLE_OR_COMPANY_PATTERN =
  /\b(qa|sdet|quality\s+assurance|software\s+test(?:er|ing)?|test\s+engineer|automation\s+test(?:er|ing)?|manual\s+test(?:er|ing)?|browserstack|lambdatest|testmu|testsigma|testingxperts|cigniti|qasource|qualitest|frugal\s+testing|globalstep|thinksys)\b/i;

const FRESHER_TITLE_PATTERN =
  /\b(intern|internship|fresher|graduate|junior|jr\.?|entry[-\s]?level|trainee|get|0\s*[-–]\s*1\s*yrs?|2027|off[-\s]?campus|superset)\b/i;

export const SENIOR_TITLE_PATTERN =
  /\b(senior|sr\.?|staff|principal|lead|manager|director|head\s+of|vp|architect)\b/i;

const FRESHER_BODY_PATTERN =
  /\b(2027\s+batch|currently\s+pursuing|b\.?\s?tech|b\.?\s?e\.?|fresher|0\s*[-–to]+\s*1\s+year|0\s*[-–]\s*1\s*yrs?|graduate\s+engineer\s+trainee|entry[-\s]?level|internship|superset|off[-\s]?campus)\b/i;

export const INDIA_CITY_OR_COUNTRY_PATTERN =
  /\b(india|greater\s+noida|noida|gurugram|gurgaon|delhi|new\s+delhi|ncr|ghaziabad|faridabad|bengaluru|bangalore|hyderabad|pune|mumbai|chennai|kolkata|ahmedabad|jaipur|chandigarh|indore|kochi|bhubaneswar|pan\s+india|remote\s*\(?\s*india\s*\)?|india\s+remote)\b/i;

export const DELHI_NCR_PATTERN =
  /\b(greater\s+noida|noida|gurugram|gurgaon|delhi\s*ncr|new\s+delhi|delhi|ncr|ghaziabad|faridabad)\b/i;

const UNPAID_OR_FEE_PATTERNS = [
  /\bunpaid\b/i,
  /\bno\s+stipend\b/i,
  /\bzero\s+stipend\b/i,
  /\bwithout\s+stipend\b/i,
  /\b(?:rs\.?|inr|₹)\s*0(?:\s*\/|\b)/i,
  /\btraining\s+fee\b/i,
  /\bregistration\s+fee\b/i,
  /\bsecurity\s+deposit\b/i,
  /\bpay\s+to\s+work\b/i,
  /\bpay\s+for\s+training\b/i,
  /\bpaid\s+training\s+(?:program|internship)\b/i,
  /\bcourse\s+fee\b/i,
  /\bfee\s+applicable\b/i,
];

const PPO_PATTERN =
  /\b(ppo|pre[-\s]?placement\s+offer|full[-\s]?time\s+conversion|convert\s+to\s+full[-\s]?time|job\s+offer\s+after\s+internship)\b/i;

const FOREIGN_LOCATION_PATTERN =
  /\b(united\s+states|usa|u\.s\.a\.|us\s+only|uk|united\s+kingdom|london|europe|eu\s+only|germany|berlin|munich|france|paris|canada|toronto|vancouver|australia|sydney|singapore|dubai|uae|poland|spain|brazil|latam|emea|americas|worldwide|global)\b/i;

const TECH_BODY_KEYWORDS = [
  'software',
  'developer',
  'backend',
  'full-stack',
  'fullstack',
  'frontend',
  'web',
  'android',
  'java',
  'javascript',
  'node.js',
  'nodejs',
  'express',
  'python',
  'mysql',
  'sql',
  'cloud',
  'aws',
  'linux',
  'api',
  'rest',
  'tensorflow',
  'machine learning',
  'ai',
  'git',
  'intern',
  'fresher',
  'graduate',
  'junior',
  'entry level',
  'trainee',
  'superset',
  'off campus',
  'qa',
  'sdet',
  'testing',
  'software testing',
  'manual testing',
  'automation testing',
  'quality assurance',
  'selenium',
  'cypress',
  'junit',
  'testng',
  'appium',
  'postman',
  'playwright',
  'jira',
  'test cases',
  'regression testing',
  'bug tracking',
];

const LITERAL_API_STRIP_WORDS = new Set([
  '2027',
  '2026',
  '2025',
  'batch',
  'fresher',
  'freshers',
  'intern',
  'internship',
  'internships',
  'trainee',
  'graduate',
  'entry',
  'level',
  'junior',
  'get',
  'remote',
  'india',
  'all',
  'cities',
]);

const GENERIC_QUERY_STOPWORDS = new Set([
  ...LITERAL_API_STRIP_WORDS,
  'job',
  'jobs',
  'new',
  'grad',
  'associate',
  'assistant',
  'work',
  'from',
  'home',
  'anywhere',
]);

export const SKILL_TIER_QUERIES = {
  TIER_1_JAVA_WEB: [
    'java developer',
    'full stack developer',
    'javascript developer',
    'node js developer',
    'web developer html css',
    'software engineer fresher',
    'android java developer',
  ],
  TIER_2_TESTING_QA: [
    'software testing intern',
    'qa engineer fresher',
    'automation testing java',
    'sdet fresher',
  ],
  TIER_3_PYTHON_LOW: ['python developer fresher'],
};

export const ORDERED_SKILL_QUERIES = [
  ...SKILL_TIER_QUERIES.TIER_1_JAVA_WEB,
  ...SKILL_TIER_QUERIES.TIER_2_TESTING_QA,
  ...SKILL_TIER_QUERIES.TIER_3_PYTHON_LOW,
];

export const SKILL_TIER_LABELS = {
  TIER_1_JAVA_WEB: 'Tier 1: Java / Web',
  TIER_2_TESTING_QA: 'Tier 2: Testing / QA',
  TIER_3_PYTHON_LOW: 'Tier 3: Python (Low Priority)',
};

export function getSkillTierRank(tier) {
  if (tier === 'TIER_1_JAVA_WEB') return 3;
  if (tier === 'TIER_2_TESTING_QA') return 2;
  if (tier === 'TIER_3_PYTHON_LOW') return 1;
  return 0;
}

/**
 * Classifies a job into Ishant's 3-tier skill hierarchy:
 * 1) TIER_1_JAVA_WEB (Java, JavaScript, HTML/CSS, Node.js, Express, MySQL, Full-Stack Web, Android Java)
 * 2) TIER_2_TESTING_QA (Manual Testing, Automation Testing, QA Analyst, SDET)
 * 3) TIER_3_PYTHON_LOW (Roles primarily requiring Python, Django, Flask, or Python ML/Data)
 */
export function classifySkillTierHeuristic(title = '', description = '') {
  const titleStr = String(title || '');
  const descStr = String(description || '').slice(0, 3000);
  const qaTitleRe =
    /\b(qa|sdet|quality\s+assurance|software\s+test(?:er|ing)?|test\s+engineer|automation\s+test(?:er|ing)?|manual\s+test(?:er|ing)?|api\s+test(?:er|ing)?|qa\s+analyst)\b/i;
  const javaWebTitleRe =
    /\b(java|javascript|typescript|html|css|node\.?js|express|full[-\s]?stack|frontend|front[-\s]?end|web\s+developer|backend\s+(?:developer|engineer|intern)|android|software\s+developer|software\s+engineer|sde|programmer|get|graduate\s+engineer)\b/i;
  const pythonTitleRe =
    /\b(python|django|flask|fastapi|ml\s+engineer|machine\s+learning|data\s+scientist|data\s+analyst|ai\s+engineer|computer\s+vision|nlp)\b/i;

  if (qaTitleRe.test(titleStr)) {
    return 'TIER_2_TESTING_QA';
  }
  if (javaWebTitleRe.test(titleStr) && !pythonTitleRe.test(titleStr)) {
    return 'TIER_1_JAVA_WEB';
  }
  if (pythonTitleRe.test(titleStr) && !/\b(java|javascript|node\.?js|html|css|full[-\s]?stack|android)\b/i.test(titleStr)) {
    return 'TIER_3_PYTHON_LOW';
  }
  if (qaTitleRe.test(descStr) && !/\b(java\s+developer|node\.?js|full[-\s]?stack|react|html5|css3)\b/i.test(titleStr)) {
    return 'TIER_2_TESTING_QA';
  }
  if (
    /\b(python|django|flask|fastapi|pytorch|tensorflow|scikit-learn|pandas|numpy)\b/i.test(descStr) &&
    !/\b(java|javascript|node\.?js|express|html|css|mysql|android)\b/i.test(descStr)
  ) {
    return 'TIER_3_PYTHON_LOW';
  }
  if (javaWebTitleRe.test(titleStr)) {
    return 'TIER_1_JAVA_WEB';
  }
  return 'TIER_1_JAVA_WEB';
}

export function compareJobsByPriority(a, b) {
  const aEv = a?.evaluation || {};
  const bEv = b?.evaluation || {};
  const aPriority = Number(aEv.priorityScore ?? a?.priorityScore ?? aEv.fitScore ?? 0);
  const bPriority = Number(bEv.priorityScore ?? b?.priorityScore ?? bEv.fitScore ?? 0);
  if (bPriority !== aPriority) return bPriority - aPriority;

  const tierDiff =
    getSkillTierRank(bEv.skillTier || b?.skillTier) -
    getSkillTierRank(aEv.skillTier || a?.skillTier);
  if (tierDiff !== 0) return tierDiff;

  const aNcr = Boolean(a?.isDelhiNCR || aEv.isDelhiNCR);
  const bNcr = Boolean(b?.isDelhiNCR || bEv.isDelhiNCR);
  if (aNcr !== bNcr) return aNcr ? -1 : 1;

  const fitDiff = Number(bEv.fitScore || 0) - Number(aEv.fitScore || 0);
  if (fitDiff !== 0) return fitDiff;

  return String(b?.scrapedAt || '').localeCompare(String(a?.scrapedAt || ''));
}

export function selectPrioritizedByTier(items, limit, getText = (x) => `${x.title || ''}\n${x.description || x.snippet || ''}`) {
  const t1 = [];
  const t2 = [];
  const t3 = [];
  for (const item of items) {
    const tier = classifySkillTierHeuristic(item.title || '', getText(item));
    if (tier === 'TIER_2_TESTING_QA') t2.push(item);
    else if (tier === 'TIER_3_PYTHON_LOW') t3.push(item);
    else t1.push(item);
  }
  return [...t1, ...t2, ...t3].slice(0, limit);
}

// Priority 1 (Java/JS/HTML/CSS/Node/Web/Android) -> Priority 2 (Testing/QA/SDET) -> Priority 3 (Python)
const INTERNSHALA_URLS = [
  'https://internshala.com/internships/web-development,java,javascript,node-js,software-development-internship/',
  'https://internshala.com/internships/android-app-development-internship/',
  'https://internshala.com/jobs/software-development-jobs-for-freshers/',
  'https://internshala.com/internships/software-testing-internship/',
  'https://internshala.com/jobs/software-testing-jobs-for-freshers/',
  'https://internshala.com/internships/python-internship/',
];

const CUTSHORT_INDIA_URLS = [
  'https://cutshort.io/jobs/software-development-jobs-in-delhi-ncr',
  'https://cutshort.io/jobs/intern-jobs',
  'https://cutshort.io/jobs/qa-testing-jobs-in-delhi-ncr',
];

const OFF_CAMPUS_AGGREGATOR_URLS = [
  { name: 'OnlineStudy4U', url: 'https://onlinestudy4u.in/', rssUrl: 'https://onlinestudy4u.in/feed/' },
  {
    name: 'OffCampusJobs4U',
    url: 'https://www.offcampusjobs4u.com/',
    rssUrl: 'https://www.offcampusjobs4u.com/feed/',
  },
  { name: 'FreshersVoice', url: 'https://www.freshersvoice.com/', rssUrl: 'https://www.freshersvoice.com/feed/' },
];

const CLOUD_TIER1_RSS_QUERY =
  '("java developer" OR "full stack developer" OR "javascript developer" OR "node js developer" OR "web developer" OR "software engineer fresher" OR "android java developer") India 2027';
const CLOUD_SUPERSET_RSS_QUERY = 'Superset off campus hiring 2027 India';
const CLOUD_TESTING_RSS_QUERY =
  '("software testing intern" OR "qa engineer fresher" OR "automation testing java" OR "sdet fresher" OR "BrowserStack" OR "LambdaTest" OR "TestingXperts" OR "Cigniti" OR "QASource") India';
const CLOUD_PYTHON_RSS_QUERY = '"python developer fresher" (intern OR hiring OR 2027) India';
const CLOUD_WALKIN_RSS_QUERY = 'walk-in drive (software developer OR QA OR testing) Noida OR Gurugram OR Delhi NCR';

function buildGoogleNewsRssUrl(searchQuery) {
  return `https://news.google.com/rss/search?q=${encodeURIComponent(searchQuery)}&hl=en-IN&gl=IN&ceid=IN:en`;
}

function parseRssFeedXml(xml, boardOrigin) {
  if (!xml) return [];
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = [];
  const seen = new Set();

  $('item, entry').each((_idx, el) => {
    const node = $(el);
    const title = node.find('title').first().text().replace(/\s+/g, ' ').trim();
    const link =
      node.find('link').first().text().trim() ||
      node.find('link').first().attr('href') ||
      '';
    const pubDate = node.find('pubDate, updated, published').first().text().trim();
    const feedSource = node.find('source').first().text().replace(/\s+/g, ' ').trim();
    const rawHtmlContent =
      node.find('content\\:encoded').first().text() ||
      node.find('encoded').first().text() ||
      node.find('description, summary').first().text() ||
      '';

    if (!title || !link || seen.has(link)) return;
    seen.add(link);

    const parsedDetail = rawHtmlContent
      ? parseOffCampusDetailHtml(rawHtmlContent)
      : { text: '', applyUrl: '', isSuperset: false };

    items.push({
      title,
      href: link,
      origin: feedSource ? `${boardOrigin} (${feedSource})` : boardOrigin,
      pubDate,
      contentText: parsedDetail.text,
      applyUrl: parsedDetail.applyUrl,
      isSuperset: parsedDetail.isSuperset || /superset/i.test(`${title} ${parsedDetail.text}`),
    });
  });

  return items;
}

async function fetchRssItems(rssUrl, boardOrigin, timeoutMs = 15000) {
  const xml = await fetchPageHtml(rssUrl, timeoutMs);
  return parseRssFeedXml(xml, boardOrigin);
}

const SUPERSET_DORK_QUERIES = [
  'site:app.joinsuperset.com OR site:joinsuperset.com ("2027" OR "fresher" OR "intern" OR "software" OR "trainee")',
  '("off campus" OR "off-campus") ("2027" OR "fresher" OR "B.Tech") (software OR developer OR intern OR "graduate engineer trainee") (onlinestudy4u OR offcampusjobs4u OR freshersvoice OR joinsuperset)',
];

const NAUKRI_URLS = [
  // Priority 1: Java / JS / HTML / CSS / Full-Stack Web / Android Java
  'https://www.naukri.com/java-developer-fresher-jobs',
  'https://www.naukri.com/full-stack-developer-fresher-jobs',
  'https://www.naukri.com/javascript-developer-fresher-jobs',
  'https://www.naukri.com/node-js-developer-jobs',
  'https://www.naukri.com/web-developer-html-css-jobs',
  'https://www.naukri.com/software-developer-fresher-jobs-in-delhi-ncr',
  'https://www.naukri.com/android-java-developer-jobs',
  // Priority 2: Testing / QA / SDET
  'https://www.naukri.com/software-testing-fresher-jobs-in-delhi-ncr',
  'https://www.naukri.com/qa-engineer-intern-jobs',
  'https://www.naukri.com/automation-testing-java-jobs',
  'https://www.naukri.com/sdet-fresher-jobs',
  // Priority 3 (Last): Python
  'https://www.naukri.com/python-developer-fresher-jobs',
];

const INDEED_INDIA_URLS = [
  // Priority 1
  'https://in.indeed.com/jobs?q=java+developer+OR+full+stack+developer+OR+javascript+developer+OR+node+js+developer&l=Delhi+NCR',
  'https://in.indeed.com/jobs?q=web+developer+html+css+OR+software+engineer+fresher+OR+android+java+developer&l=India&fromage=1',
  // Priority 2
  'https://in.indeed.com/jobs?q=software+testing+intern+OR+qa+engineer+fresher+OR+automation+testing+java+OR+sdet+fresher&l=Delhi+NCR',
  // Priority 3
  'https://in.indeed.com/jobs?q=python+developer+fresher&l=India&fromage=1',
];

const INDIA_GREENHOUSE_BOARDS = ['postman', 'groww', 'browserstack', 'lambdatest', 'testsigma', 'qualitest'];
const INDIA_LEVER_BOARDS = ['razorpay', 'meesho', 'browserstack', 'lambdatest', 'qasource', 'cigniti', 'testingxperts'];
const INDIA_ASHBY_BOARDS = ['lambdatest', 'browserstack', 'testsigma', 'frugaltesting', 'thinksys'];

/**
 * Returns true if the job is located in Delhi NCR (Noida, Greater Noida, Gurugram, Delhi, Ghaziabad, Faridabad).
 */
export function isDelhiNcrLocation(location = '', text = '') {
  return DELHI_NCR_PATTERN.test(`${location}\n${String(text || '').slice(0, 1200)}`);
}

/**
 * Returns true if the listing is unpaid, zero-stipend, or requires a training/registration fee.
 */
export function isUnpaidOrFeeListing(title = '', stipend = '', description = '') {
  const combined = `${title}\n${stipend}\n${String(description || '').slice(0, 2500)}`;
  if (/unpaid/i.test(stipend) || /^0$/.test(String(stipend || '').trim())) {
    return true;
  }
  return UNPAID_OR_FEE_PATTERNS.some((re) => re.test(combined));
}

/**
 * Extracts normalized compensation ('stipendOrSalary') and PPO details ('hasPPO', 'ppoDetails').
 */
export function extractCompensationAndPPO(stipendText = '', description = '', title = '') {
  const rawStipend = String(stipendText || '').replace(/\s+/g, ' ').trim();
  const desc = String(description || '');
  const full = `${title}\n${rawStipend}\n${desc}`;

  let stipendOrSalary = rawStipend;
  if (!stipendOrSalary || /not\s+disclosed/i.test(stipendOrSalary)) {
    const moneyMatch = desc.match(
      /(?:₹|Rs\.?|INR)\s*[\d,]+(?:\s*[-–to]+\s*(?:₹|Rs\.?|INR)?\s*[\d,]+)?\s*(?:\/\s*month|per\s+month|pm|lpa|lacs?\s*p\.?a\.?|lakhs?|k\b)?|\b\d+(?:\.\d+)?\s*(?:[-–to]+\s*\d+(?:\.\d+)?)?\s*(?:LPA|Lacs?\s*P\.?A\.?|Lakhs?)\b/i
    );
    stipendOrSalary = moneyMatch ? moneyMatch[0].replace(/\s+/g, ' ').trim() : 'Paid - Not Disclosed';
  }

  const hasPPO = PPO_PATTERN.test(full);
  let ppoDetails = '';
  if (hasPPO) {
    const ppoSnippet = full.match(
      /[^.\n]{0,40}(?:ppo|pre[-\s]?placement\s+offer|full[-\s]?time\s+conversion|job\s+offer)[^.\n]{0,80}/i
    );
    ppoDetails = ppoSnippet ? ppoSnippet[0].replace(/\s+/g, ' ').trim() : 'PPO conversion available';
  }

  return {
    stipendOrSalary,
    hasPPO,
    ppoDetails,
  };
}

export function enrichJobMetadata(job) {
  const comp = extractCompensationAndPPO(job.stipendOrSalary || job.stipend, job.description, job.title);
  const isDelhiNCR = isDelhiNcrLocation(job.location, `${job.title}\n${job.description}`);
  const skillTier = job.skillTier || classifySkillTierHeuristic(job.title, job.description);
  return {
    ...job,
    stipendOrSalary: comp.stipendOrSalary,
    stipend: comp.stipendOrSalary,
    hasPPO: Boolean(job.hasPPO || comp.hasPPO),
    ppoDetails: job.ppoDetails || comp.ppoDetails,
    isDelhiNCR,
    skillTier,
    isTestingRole:
      skillTier === 'TIER_2_TESTING_QA' ||
      TESTING_ROLE_OR_COMPANY_PATTERN.test(
        `${job.title || ''}\n${job.company || ''}\n${String(job.description || '').slice(0, 1200)}`
      ),
    normalizedUrl: normalizeJobUrl(job.applyUrl || job.sourceUrl),
    dedupeKey: normalizeTitleCompanyKey(job.title, job.company),
  };
}

/**
 * Strictly verifies whether a job location/posting belongs to India (India cities or Remote India).
 * Rejects foreign locations (US, UK, EU, Worldwide without India, etc.).
 */
export function isIndiaLocation(jobLocation = '', source = '', titleOrDesc = '') {
  const loc = String(jobLocation || '').trim();
  const locLower = loc.toLowerCase();
  const indianSource = [
    'Internshala',
    'Naukri',
    'Indeed India',
    'Cutshort',
    'Superset / Off-Campus',
    'careerlift',
  ].includes(source);

  if (INDIA_CITY_OR_COUNTRY_PATTERN.test(loc)) {
    return true;
  }

  // Foreign-only explicit restrictions or foreign locations without any India mention
  if (FOREIGN_LOCATION_PATTERN.test(locLower)) {
    return false;
  }

  // Indian portals frequently label remote Indian openings as "Work from home" or "Remote"
  if (indianSource && /\b(work\s+from\s+home|remote|wfh|hybrid)\b/i.test(locLower)) {
    return !FOREIGN_LOCATION_PATTERN.test(String(titleOrDesc || '').slice(0, 800));
  }

  // For generic boards (e.g. ATS/LinkedIn), require explicit India city/country mention
  return INDIA_CITY_OR_COUNTRY_PATTERN.test(`${loc}\n${String(titleOrDesc || '').slice(0, 600)}`);
}

/**
 * Evaluates whether a job passes both strict India-only rules AND the user's requested Indian city/remote filter.
 */
export function matchesLocationFilter(jobLocation = '', requestedLocation = '', source = '', titleOrDesc = '') {
  if (!isIndiaLocation(jobLocation, source, titleOrDesc)) {
    return false;
  }

  const req = String(requestedLocation || '').trim().toLowerCase();
  if (
    !req ||
    req === 'any' ||
    req === 'all' ||
    req.includes('all india') ||
    req.includes('all locations') ||
    req === 'india' ||
    req.includes('india (all cities)')
  ) {
    return true;
  }

  const loc = String(jobLocation || '').toLowerCase();
  if (req.includes('remote')) {
    return /\b(remote|work\s+from\s+home|wfh|hybrid)\b/i.test(loc);
  }
  if (req.includes('ncr') || req.includes('delhi')) {
    return /\b(delhi|new\s+delhi|ncr|noida|greater\s+noida|gurugram|gurgaon|remote|work\s+from\s+home)\b/i.test(
      loc
    );
  }

  return loc.includes(req) || /\b(remote|work\s+from\s+home|pan\s+india)\b/i.test(loc);
}

export function buildTechSearchQuery(query = '') {
  const trimmed = String(query || '').trim();
  if (!trimmed) return 'software developer';

  const hasTechSignal =
    TECH_TITLE_WEIGHTS.some(({ pattern }) => pattern.test(trimmed)) ||
    TECH_BODY_KEYWORDS.some((kw) => trimmed.toLowerCase().includes(kw));

  return hasTechSignal ? trimmed : `${trimmed} software developer`;
}

function buildBoardApiKeywordQuery(query = '') {
  const tokens = String(query || '')
    .toLowerCase()
    .split(/[\s,/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !LITERAL_API_STRIP_WORDS.has(t));

  return tokens.length ? tokens.slice(0, 3).join(' ') : 'software';
}

function extractMatchTokens(query = '') {
  return String(query || '')
    .toLowerCase()
    .split(/[\s,/]+/)
    .filter((t) => t.length > 1 && !GENERIC_QUERY_STOPWORDS.has(t));
}

export function scoreTechJob(job, query = '') {
  const title = String(job?.title || '');
  const desc = String(job?.description || '').slice(0, 4000);
  const titleLower = title.toLowerCase();
  const bodyLower = `${titleLower}\n${desc.toLowerCase()}`;

  const hasStrongTechTitle = TECH_TITLE_WEIGHTS.some(({ pattern }) => pattern.test(title));

  if (!hasStrongTechTitle && NON_TECH_TITLE_PATTERNS.some((re) => re.test(title))) {
    return -1;
  }

  let score = 0;
  for (const { pattern, weight } of TECH_TITLE_WEIGHTS) {
    if (pattern.test(title)) score += weight;
  }

  let bodyMatches = 0;
  for (const kw of TECH_BODY_KEYWORDS) {
    if (bodyLower.includes(kw)) {
      bodyMatches += 1;
    }
  }
  score += Math.min(bodyMatches, 6);

  if (!hasStrongTechTitle && bodyMatches < 2) {
    return 0;
  }

  if (FRESHER_TITLE_PATTERN.test(title)) score += 5;
  else if (FRESHER_BODY_PATTERN.test(bodyLower)) score += 2;
  if (SENIOR_TITLE_PATTERN.test(title)) score -= 6;

  const queryTokens = extractMatchTokens(query);
  for (const tok of queryTokens) {
    if (titleLower.includes(tok)) score += 3;
    else if (bodyLower.includes(tok)) score += 1;
  }

  return score;
}

export function classifyRoleTypeHeuristic(title = '', description = '') {
  const combined = `${title}\n${description.slice(0, 600)}`;
  for (const pattern of SEMI_TECH_PATTERNS) {
    if (pattern.test(combined)) {
      return 'Semi-Tech';
    }
  }
  return 'Tech';
}

export function normalizeJobUrl(rawUrl = '') {
  const str = String(rawUrl || '').trim();
  if (!str) return '';
  try {
    const parsed = new URL(str);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${parsed.hostname.replace(/^www\./, '').toLowerCase()}${cleanPath}`;
  } catch {
    return str.toLowerCase().replace(/\/+$/, '');
  }
}

export function normalizeTitleCompanyKey(title = '', company = '') {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  return `${norm(title)}::${norm(company)}`;
}

export function deduplicateAgainstExisting(jobs = [], existingJobs = []) {
  const seenUrls = new Set();
  const seenKeys = new Set();

  for (const job of existingJobs) {
    const applyNorm = normalizeJobUrl(job.applyUrl);
    const srcNorm = normalizeJobUrl(job.sourceUrl);
    if (applyNorm) seenUrls.add(applyNorm);
    if (srcNorm) seenUrls.add(srcNorm);
    const key = normalizeTitleCompanyKey(job.title, job.company);
    if (key !== '::') seenKeys.add(key);
  }

  const brandNew = [];
  for (const job of jobs) {
    const applyNorm = normalizeJobUrl(job.applyUrl);
    const srcNorm = normalizeJobUrl(job.sourceUrl);
    const key = normalizeTitleCompanyKey(job.title, job.company);

    if ((applyNorm && seenUrls.has(applyNorm)) || (srcNorm && seenUrls.has(srcNorm))) {
      continue;
    }
    if (key !== '::' && seenKeys.has(key)) {
      continue;
    }

    if (applyNorm) seenUrls.add(applyNorm);
    if (srcNorm) seenUrls.add(srcNorm);
    if (key !== '::') seenKeys.add(key);
    brandNew.push(job);
  }

  return brandNew;
}

export function makeJobId(seed) {
  return crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 12);
}

export function htmlToPlainText(html = '') {
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function extractBatchEligibility(text = '') {
  const match = String(text).match(
    /(?:batch|passing\s*out|graduates?|eligible)[^.\n]{0,60}(202[4-9](?:\s*[,/&\-–]\s*202[4-9])*)/i
  );
  if (match) return match[1].trim();
  const years = String(text).match(/\b202[5-8]\b/g);
  if (years && years.length) return [...new Set(years)].join(' / ') + ' Batch';
  if (/b\.?\s?tech|b\.?\s?e\.?|fresher|intern/i.test(text)) return 'B.Tech / Fresher / Intern';
  return 'Not specified';
}

export function extractDeadline(text = '') {
  const match = String(text).match(
    /(?:last\s+date|deadline|apply\s+(?:before|by)|closing\s+date)\s*[:\-–]?\s*([A-Za-z0-9,\-\/\s]{4,28})/i
  );
  if (match && match[1]) {
    return match[1].replace(/\s+/g, ' ').trim();
  }
  return '';
}

function extractCompanyFromOffCampusTitle(title = '') {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  const m = clean.match(
    /^([A-Z][A-Za-z0-9&.\- ]{1,32}?)\s+(?:Off\s*-?\s*Campus|Recruitment|Hiring|Drive|Careers?|Internship|Jobs?)\b/i
  );
  if (m && m[1]) return m[1].trim();
  return clean.split(/\s+/).slice(0, 2).join(' ') || 'Indian Tech Company';
}

async function extractJobFromPage(page, url) {
  await page.waitForTimeout(1200);

  const raw = await page.evaluate(() => {
    const pickText = (selectors) => {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && el.textContent && el.textContent.trim()) {
          return el.textContent.trim();
        }
      }
      return '';
    };

    let jsonLdJob = null;
    const ldScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    for (const s of ldScripts) {
      try {
        const parsed = JSON.parse(s.textContent || '{}');
        const nodes = Array.isArray(parsed)
          ? parsed
          : parsed['@graph']
            ? parsed['@graph']
            : [parsed];
        for (const node of nodes) {
          if (
            node &&
            (node['@type'] === 'JobPosting' ||
              (Array.isArray(node['@type']) && node['@type'].includes('JobPosting')))
          ) {
            jsonLdJob = node;
            break;
          }
        }
      } catch {
        // Ignore malformed JSON-LD
      }
      if (jsonLdJob) break;
    }

    const title =
      pickText([
        'h1.app-title',
        'h1[data-testid="job-title"]',
        '.posting-headline h2',
        'h1.job-title',
        '.profile_on_detail',
        'h1.entry-title',
        'h1',
      ]) ||
      document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
      document.title ||
      '';

    const company =
      pickText([
        '.company-name',
        '.company_name',
        '[data-testid="company-name"]',
        '.posting-categories .company',
        '.topcard__org-name-link',
        '[class*="companyName"]',
      ]) ||
      document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ||
      '';

    const location = pickText([
      '.location',
      '.location_link',
      '[data-testid="location"]',
      '.posting-categories .location',
      '.topcard__flavor--bullet',
      '[class*="location"]',
    ]);

    let applyHref = '';
    const applyAnchor = Array.from(document.querySelectorAll('a[href]')).find((a) => {
      const txt = (a.textContent || '').trim().toLowerCase();
      const href = (a.href || '').toLowerCase();
      return (
        href.includes('joinsuperset.com') ||
        txt === 'apply' ||
        txt === 'apply now' ||
        txt.includes('apply here') ||
        txt.includes('apply link') ||
        txt.includes('registration link') ||
        txt.includes('apply for this job') ||
        txt.includes('apply on company site')
      );
    });
    if (applyAnchor) {
      applyHref = applyAnchor.href;
    }

    const mainEl =
      document.querySelector(
        '#content, .internship_details, .detail_view, .entry-content, .post-content, .job-description, [data-testid="job-description"], .posting-page, main, article'
      ) || document.body;

    const clone = mainEl.cloneNode(true);
    clone
      .querySelectorAll('script, style, noscript, nav, footer, header, svg, button')
      .forEach((el) => el.remove());

    const bodyText = (clone.innerText || clone.textContent || '').trim();

    return {
      jsonLdJob,
      title,
      company,
      location,
      applyHref,
      bodyText,
      hostname: window.location.hostname,
    };
  });

  let title = raw.title;
  let company = raw.company;
  let location = raw.location;
  let description = raw.bodyText;
  let applyUrl = raw.applyHref || url;

  if (raw.jsonLdJob) {
    const ld = raw.jsonLdJob;
    if (ld.title) title = String(ld.title).trim();
    if (ld.hiringOrganization?.name) {
      company = String(ld.hiringOrganization.name).trim();
    }
    if (ld.jobLocation) {
      const locObj = Array.isArray(ld.jobLocation) ? ld.jobLocation[0] : ld.jobLocation;
      const addr = locObj?.address;
      if (typeof addr === 'string') {
        location = addr;
      } else if (addr && typeof addr === 'object') {
        location = [addr.addressLocality, addr.addressRegion, addr.addressCountry]
          .filter(Boolean)
          .join(', ');
      }
    }
    if (ld.description) {
      const ldDesc = htmlToPlainText(ld.description);
      if (ldDesc.length > 120) {
        description = ldDesc;
      }
    }
  }

  if (!company) {
    company = extractCompanyFromOffCampusTitle(title) || raw.hostname.replace(/^www\./, '').split('.')[0];
  }

  const cleanDescription = description.replace(/\n{3,}/g, '\n\n').trim().slice(0, 14000);
  const cleanTitle = (title || 'Untitled Role').replace(/\s+/g, ' ').trim();
  const cleanLocation = (location || 'Not specified').replace(/\s+/g, ' ').trim();

  return {
    id: makeJobId(`${url}::${cleanTitle}`),
    title: cleanTitle,
    company: company.replace(/\s+/g, ' ').trim(),
    location: cleanLocation,
    batchEligibility: extractBatchEligibility(`${cleanTitle}\n${cleanDescription}`),
    deadline: extractDeadline(cleanDescription),
    roleType: classifyRoleTypeHeuristic(cleanTitle, cleanDescription),
    applyUrl,
    sourceUrl: url,
    description: cleanDescription,
    scrapedAt: new Date().toISOString(),
  };
}

function parseGenericJobFromHtml(html, url) {
  const $ = cheerio.load(html);
  const pickText = (selectors) => {
    for (const sel of selectors) {
      const txt = $(sel).first().text().replace(/\s+/g, ' ').trim();
      if (txt) return txt;
    }
    return '';
  };

  let jsonLdJob = null;
  $('script[type="application/ld+json"]').each((_idx, el) => {
    if (jsonLdJob) return;
    try {
      const parsed = JSON.parse($(el).text() || '{}');
      const nodes = Array.isArray(parsed)
        ? parsed
        : parsed['@graph']
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        if (
          node &&
          (node['@type'] === 'JobPosting' ||
            (Array.isArray(node['@type']) && node['@type'].includes('JobPosting')))
        ) {
          jsonLdJob = node;
          break;
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  });

  let title =
    pickText([
      'h1.app-title',
      'h1[data-testid="job-title"]',
      '.posting-headline h2',
      'h1.job-title',
      '.profile_on_detail',
      'h1.entry-title',
      'h1',
    ]) ||
    $('meta[property="og:title"]').attr('content') ||
    $('title').text() ||
    '';

  let company =
    pickText([
      '.company-name',
      '.company_name',
      '[data-testid="company-name"]',
      '.posting-categories .company',
      '.topcard__org-name-link',
      '[class*="companyName"]',
    ]) ||
    $('meta[property="og:site_name"]').attr('content') ||
    '';

  let location = pickText([
    '.location',
    '.location_link',
    '[data-testid="location"]',
    '.posting-categories .location',
    '.topcard__flavor--bullet',
    '[class*="location"]',
  ]);

  let applyUrl = '';
  $('a[href]').each((_idx, el) => {
    if (applyUrl) return;
    const txt = $(el).text().replace(/\s+/g, ' ').trim().toLowerCase();
    const href = $(el).attr('href') || '';
    if (
      href.toLowerCase().includes('joinsuperset.com') ||
      txt === 'apply' ||
      txt === 'apply now' ||
      txt.includes('apply here') ||
      txt.includes('apply link') ||
      txt.includes('registration link') ||
      txt.includes('apply for this job') ||
      txt.includes('apply on company site')
    ) {
      try {
        applyUrl = new URL(href, url).toString();
      } catch {
        applyUrl = href;
      }
    }
  });

  const mainClone = $(
    '#content, .internship_details, .detail_view, .entry-content, .post-content, .job-description, [data-testid="job-description"], .posting-page, main, article'
  )
    .first()
    .clone();
  const rootEl = mainClone.length ? mainClone : $('body').clone();
  rootEl.find('script, style, noscript, nav, footer, header, svg, button').remove();
  let description = rootEl.text().replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  if (jsonLdJob) {
    if (jsonLdJob.title) title = String(jsonLdJob.title).trim();
    if (jsonLdJob.hiringOrganization?.name) {
      company = String(jsonLdJob.hiringOrganization.name).trim();
    }
    if (jsonLdJob.jobLocation) {
      const locObj = Array.isArray(jsonLdJob.jobLocation)
        ? jsonLdJob.jobLocation[0]
        : jsonLdJob.jobLocation;
      const addr = locObj?.address;
      if (typeof addr === 'string') location = addr;
      else if (addr && typeof addr === 'object') {
        location = [addr.addressLocality, addr.addressRegion, addr.addressCountry]
          .filter(Boolean)
          .join(', ');
      }
    }
    if (jsonLdJob.description) {
      const ldDesc = htmlToPlainText(jsonLdJob.description);
      if (ldDesc.length > 120) description = ldDesc;
    }
  }

  let hostname = '';
  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = '';
  }
  if (!company) {
    company =
      extractCompanyFromOffCampusTitle(title) ||
      hostname.replace(/^www\./, '').split('.')[0] ||
      'Unknown Company';
  }

  const cleanDescription = description.slice(0, 14000);
  const cleanTitle = (title || 'Untitled Role').replace(/\s+/g, ' ').trim();
  const cleanLocation = (location || 'Not specified').replace(/\s+/g, ' ').trim();

  return {
    id: makeJobId(`${url}::${cleanTitle}`),
    title: cleanTitle,
    company: company.replace(/\s+/g, ' ').trim(),
    location: cleanLocation,
    batchEligibility: extractBatchEligibility(`${cleanTitle}\n${cleanDescription}`),
    deadline: extractDeadline(cleanDescription),
    roleType: classifyRoleTypeHeuristic(cleanTitle, cleanDescription),
    applyUrl: applyUrl || url,
    sourceUrl: url,
    description: cleanDescription,
    scrapedAt: new Date().toISOString(),
  };
}

export async function scrapeJobUrl(url, externalBrowser = null) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Only http/https URLs are supported');
    }
  } catch (err) {
    throw new Error(`Invalid job URL "${url}": ${err.message}`);
  }

  if (isCloudEnvironment()) {
    const html = await fetchPageHtml(parsedUrl.toString(), 20000);
    return parseGenericJobFromHtml(html, parsedUrl.toString());
  }

  const ownsBrowser = !externalBrowser;
  const browser =
    externalBrowser ||
    (await launchChromium({
      headless: true,
    }));

  const context = await browser.newContext({
    userAgent: DEFAULT_USER_AGENT,
    viewport: { width: 1366, height: 850 },
  });

  const page = await context.newPage();
  try {
    await page.goto(parsedUrl.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 25000,
    });
    return await extractJobFromPage(page, parsedUrl.toString());
  } finally {
    await context.close();
    if (ownsBrowser) {
      await browser.close();
    }
  }
}

function parseOffCampusLinksHtml(html, boardOrigin) {
  const $ = cheerio.load(html);
  const seen = new Set();
  const out = [];
  $('article h2 a, article h3 a, .entry-title a, .post-title a, h2.title a, h3 a').each((_idx, el) => {
    const href = $(el).attr('href') || '';
    const title = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href || !title || title.length < 10 || seen.has(href)) return;
    if (!href.startsWith('http') || href.includes('#')) return;
    if (/privacy|contact|about|disclaimer|terms|category|tag\//i.test(href)) return;
    seen.add(href);
    out.push({ title, href, origin: boardOrigin });
  });
  return out.slice(0, 14);
}

function parseDorkLinksHtml(html, originLabel) {
  const $ = cheerio.load(html);
  const out = [];
  $('a.result__a').each((_idx, el) => {
    const href = $(el).attr('href') || '';
    const title = $(el).text().replace(/\s+/g, ' ').trim();
    if (href && title) {
      out.push({ title, href, origin: originLabel });
    }
  });
  return out;
}

function parseOffCampusDetailHtml(html) {
  const $ = cheerio.load(html);
  const contentEl = $('.entry-content, .post-content, article, main').first();
  const root = contentEl.length ? contentEl : $('body');
  const clone = root.clone();
  clone.find('script, style, noscript, nav, footer, ins, .ads').remove();
  const text = clone.text().replace(/\s+/g, ' ').trim();

  let supersetHref = '';
  let careerHref = '';
  root.find('a[href]').each((_idx, el) => {
    const aHref = $(el).attr('href') || '';
    const aText = $(el).text().replace(/\s+/g, ' ').trim();
    if (!supersetHref && /joinsuperset\.com/i.test(aHref)) {
      supersetHref = aHref;
    }
    if (
      !careerHref &&
      /apply\s*(here|now|link|online)?|register|official\s*link|career/i.test(aText) &&
      !/onlinestudy4u|offcampusjobs4u|freshersvoice|whatsapp|telegram|youtube|instagram/i.test(aHref)
    ) {
      careerHref = aHref;
    }
  });

  return {
    text,
    applyUrl: supersetHref || careerHref || '',
    isSuperset: Boolean(supersetHref),
  };
}

/**
 * Dedicated Off-Campus & Superset Hiring scraper for Indian aggregator boards
 * (onlinestudy4u.in, offcampusjobs4u.com, freshersvoice.com) + Superset discovery queries.
 * In cloud mode (page/context null), uses lightweight RSS/XML feeds (including WordPress
 * /feed/ endpoints and Google News RSS) parsed via cheerio in XML mode to avoid 403 blocks.
 */
async function fetchOffCampusAndSupersetJobs(browser, context, page, query, limit) {
  const candidateLinks = [];
  let rawCount = 0;
  const offCampusTitleFilter =
    /off\s*-?\s*campus|hiring|recruitment|intern|superset|software|developer|engineer|java|node|python|android|qa|sdet|quality\s+assurance|software\s+test(?:er|ing)|testingxperts|cigniti|qasource|browserstack|lambdatest|testsigma|trainee|get|fresher|202[5-8]/i;

  // 1. Fetch Indian off-campus aggregator boards (RSS XML in cloud mode, Playwright locally)
  for (const board of OFF_CAMPUS_AGGREGATOR_URLS) {
    try {
      let links = [];
      if (page) {
        await page.goto(board.url, { waitUntil: 'domcontentloaded', timeout: 18000 });
        await page.waitForTimeout(1000);
        links = parseOffCampusLinksHtml(await page.content(), board.name);
      } else {
        links = await fetchRssItems(board.rssUrl || board.url, board.name, 15000);
      }

      rawCount += links.length;
      for (const item of links) {
        if (NON_TECH_TITLE_PATTERNS.some((re) => re.test(item.title))) continue;
        if (offCampusTitleFilter.test(item.title)) {
          candidateLinks.push(item);
        }
      }
    } catch (err) {
      console.warn(`[Scraper][Superset/Off-Campus] Failed ${board.name}: ${err.message}`);
    }
  }

  // 2. Discover direct Superset & off-campus URLs ordered by Skill Tier (Priority 1 -> Priority 2 -> Priority 3)
  if (!page) {
    const offCampusRssList = [
      { url: buildGoogleNewsRssUrl(CLOUD_SUPERSET_RSS_QUERY), label: 'Google News (Superset)', tierCap: 8 },
      { url: buildGoogleNewsRssUrl(CLOUD_TIER1_RSS_QUERY), label: 'Google News (Tier 1 Java/Web)', tierCap: 8 },
      { url: buildGoogleNewsRssUrl(CLOUD_TESTING_RSS_QUERY), label: 'Google News (Tier 2 QA/Testing)', tierCap: 6 },
      { url: buildGoogleNewsRssUrl(CLOUD_PYTHON_RSS_QUERY), label: 'Google News (Tier 3 Python)', tierCap: 3 },
    ];
    for (const feed of offCampusRssList) {
      try {
        const newsItems = await fetchRssItems(feed.url, feed.label, 15000);
        rawCount += newsItems.length;
        for (const item of newsItems.slice(0, feed.tierCap)) {
          if (!NON_TECH_TITLE_PATTERNS.some((re) => re.test(item.title))) {
            candidateLinks.push(item);
          }
        }
      } catch (err) {
        console.warn(`[Scraper][Superset/Off-Campus] ${feed.label} RSS failed: ${err.message}`);
      }
    }
  } else {
    for (const dork of SUPERSET_DORK_QUERIES) {
      try {
        const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(dork)}`;
        await page.goto(ddgUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
        const dorkLinks = parseDorkLinksHtml(await page.content(), 'Superset Discovery');
        rawCount += dorkLinks.length;
        for (const item of dorkLinks.slice(0, 6)) {
          if (
            /joinsuperset\.com|onlinestudy4u|offcampusjobs4u|freshersvoice/i.test(item.href) &&
            !NON_TECH_TITLE_PATTERNS.some((re) => re.test(item.title))
          ) {
            candidateLinks.push(item);
          }
        }
      } catch {
        // Continue gracefully if DuckDuckGo rate-limits
      }
    }
  }

  const dedupedLinksRaw = [];
  const seenHrefs = new Set();
  for (const item of candidateLinks) {
    if (seenHrefs.has(item.href)) continue;
    seenHrefs.add(item.href);
    dedupedLinksRaw.push(item);
  }
  // Collect Priority 1 & Priority 2 candidates ahead of Priority 3
  const dedupedLinks = selectPrioritizedByTier(
    dedupedLinksRaw,
    Math.min(limit * 2, 14),
    (it) => `${it.title}\n${it.contentText || ''}`
  );

  const results = [];
  const detailPage = context ? await context.newPage() : null;

  try {
    for (const item of dedupedLinks.slice(0, Math.min(limit * 2, 12))) {
      if (results.length >= limit) break;
      try {
        let extracted = {
          text: item.contentText || '',
          applyUrl: item.applyUrl || '',
          isSuperset: Boolean(item.isSuperset),
        };

        if (detailPage) {
          await detailPage.goto(item.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await detailPage.waitForTimeout(800);
          extracted = parseOffCampusDetailHtml(await detailPage.content());
        } else if (!extracted.text || extracted.text.length < 120) {
          // On cloud mode, only fetch article detail if RSS XML omitted full body; ignore 403s
          try {
            const detailHtml = await fetchPageHtml(item.href, 10000);
            const parsedDetail = parseOffCampusDetailHtml(detailHtml);
            if (parsedDetail.text && parsedDetail.text.length > extracted.text.length) {
              extracted = parsedDetail;
            }
          } catch {
            // Keep RSS content cleanly if blog article page blocks direct HTTP fetches
          }
        }

        const desc = extracted.text || [item.title, item.pubDate ? `Published: ${item.pubDate}` : ''].filter(Boolean).join('\n');
        if (scoreTechJob({ title: item.title, description: desc }, query) <= 0) continue;

        const batchEligibility = extractBatchEligibility(`${item.title}\n${desc}`);
        const deadline = extractDeadline(desc);
        const company = extractCompanyFromOffCampusTitle(item.title);
        const applyUrl = extracted.applyUrl || item.href;

        const locMatch = desc.match(
          /\b(Greater\s+Noida|Noida|Gurugram|Gurgaon|Delhi\s*NCR|Delhi|Bengaluru|Bangalore|Hyderabad|Pune|Mumbai|Chennai|Kolkata|Pan\s+India|Remote(?:\s+India)?)\b/i
        );
        const location = locMatch ? `${locMatch[1]}, India` : 'India (Off-Campus)';

        results.push({
          id: makeJobId(applyUrl || item.href),
          title: item.title,
          company,
          location,
          batchEligibility,
          deadline,
          stipend: extracted.isSuperset ? 'Superset Drive' : 'Off-Campus Drive',
          source: extracted.isSuperset ? 'Superset' : `Off-Campus (${item.origin})`,
          roleType: classifyRoleTypeHeuristic(item.title, desc),
          applyUrl,
          sourceUrl: item.href,
          description: desc.slice(0, 14000),
          scrapedAt: new Date().toISOString(),
        });
      } catch {
        // Skip unreachable off-campus post
      }
    }
  } finally {
    if (detailPage) {
      await detailPage.close().catch(() => {});
    }
  }

  console.log(
    `[Scraper][Superset/Off-Campus] Raw links: ${rawCount} | Extracted drives: ${results.length}`
  );
  return { jobs: results, rawCount };
}

function parseInternshalaCardsHtml(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('.individual_internship, [id^="individual_internship_"]').each((_idx, el) => {
    const card = $(el);
    const titleEl = card
      .find('h3.job-internship-name a, .job-internship-name, h3 a, .profile a')
      .first();
    const rawTitle = (titleEl.text() || card.find('h3').first().text() || '')
      .replace(/\s+/g, ' ')
      .trim();
    const company = card
      .find('.company-name, p.company-name, .company_name, .heading_6.company_name')
      .first()
      .text()
      .replace(/\bActively hiring\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const location = card
      .find('.locations span a, .location_link, #location_names a, .locations a')
      .map((_i, locEl) => $(locEl).text().trim())
      .get()
      .filter(Boolean)
      .join(', ');
    const stipend = card
      .find('.stipend, span.stipend, [class*="stipend"], .salary')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    const linkEl = card
      .find(
        'a.view_detail_button, h3.job-internship-name a, h3 a, a[href*="/internship/detail/"], a[href*="/job/detail/"]'
      )
      .first();
    const href = linkEl.attr('href') || card.attr('data-href') || '';
    const fullHref = href.startsWith('http')
      ? href
      : href.startsWith('/')
        ? `https://internshala.com${href}`
        : '';
    if (!rawTitle || !fullHref) return;

    const cardText = card.text().replace(/\s+/g, ' ').trim();
    const hasPpoBadge = /job\s+offer|ppo|pre[-\s]?placement/i.test(cardText);
    const title =
      fullHref.includes('/internship/') && !/\bintern/i.test(rawTitle)
        ? `${rawTitle} Intern`
        : rawTitle;
    const snippet = (
      card
        .find('.about_job .text, .internship_other_details_container, .other_details_container')
        .first()
        .text() || cardText
    )
      .replace(/\s+/g, ' ')
      .trim();

    out.push({ title, company, location, stipend, hasPpoBadge, applyUrl: fullHref, snippet });
  });
  return out;
}

function parseInternshalaDetailHtml(html) {
  const $ = cheerio.load(html);
  const rawText = $('.internship_details, #internship_details, .detail_view')
    .first()
    .text()
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const skills = $('.round_tabs, .skill-tag')
    .map((_i, el) => $(el).text().trim())
    .get()
    .filter(Boolean);
  const stipendText = $('.stipend_container .item_body, .stipend')
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();
  return { rawText, skills, stipendText };
}

/**
 * Scrapes Internshala's public internship and fresher job pages (India-only).
 * Uses lightweight fetch() + cheerio on cloud/Render and Playwright locally.
 */
async function fetchInternshalaJobs(context, page, query, limit) {
  const rawCards = [];

  for (const boardUrl of INTERNSHALA_URLS) {
    try {
      let html = '';
      if (page) {
        await page.goto(boardUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await page.waitForTimeout(1500);
        await page.keyboard.press('Escape').catch(() => {});
        await page
          .evaluate(() => {
            document.querySelector('#close_popup, .modal_close, #no_thanks')?.click?.();
          })
          .catch(() => {});
        html = await page.content();
      } else {
        html = await fetchPageHtml(boardUrl, 15000);
      }

      rawCards.push(...parseInternshalaCardsHtml(html));
    } catch (err) {
      console.warn(`[Scraper][Internshala] Failed loading ${boardUrl}: ${err.message}`);
    }
  }

  const dedupedCards = [];
  const seenUrls = new Set();
  for (const card of rawCards) {
    if (seenUrls.has(card.applyUrl)) continue;
    seenUrls.add(card.applyUrl);
    if (isUnpaidOrFeeListing(card.title, card.stipend, card.snippet)) continue;
    dedupedCards.push(card);
  }

  const techCards = dedupedCards.filter(
    (card) =>
      scoreTechJob(
        {
          title: card.title,
          description: `${card.snippet} ${card.location} ${card.stipend}`,
        },
        query
      ) > 0
  );

  const selected = selectPrioritizedByTier(
    techCards,
    limit,
    (card) => `${card.snippet || ''} ${card.location || ''} ${card.stipend || ''}`
  );
  const results = [];
  const detailPage = context ? await context.newPage() : null;

  try {
    for (const card of selected) {
      let fullDescription = [
        `Role: ${card.title}`,
        `Company: ${card.company || 'Company on Internshala'}`,
        `Location: ${card.location || 'India (Work from home)'}`,
        card.stipend ? `Stipend / Salary: ${card.stipend}` : '',
        card.snippet,
      ]
        .filter(Boolean)
        .join('\n');

      try {
        let detailHtml = '';
        if (detailPage) {
          await detailPage.goto(card.applyUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await detailPage.waitForTimeout(800);
          detailHtml = await detailPage.content();
        } else {
          detailHtml = await fetchPageHtml(card.applyUrl, 12000);
        }

        const detailData = parseInternshalaDetailHtml(detailHtml);
        if (detailData.rawText && detailData.rawText.length > 80) {
          fullDescription = [
            card.stipend || detailData.stipendText
              ? `Stipend / Salary: ${detailData.stipendText || card.stipend}`
              : '',
            detailData.skills.length ? `Skills Required: ${detailData.skills.join(', ')}` : '',
            detailData.rawText,
          ]
            .filter(Boolean)
            .join('\n\n');
        }
      } catch {
        // Keep card snippet if detail page fails
      }

      if (isUnpaidOrFeeListing(card.title, card.stipend, fullDescription)) {
        continue;
      }

      const locNormalized =
        card.location && /work\s+from\s+home/i.test(card.location)
          ? 'Remote (India)'
          : card.location || 'India';

      results.push({
        id: makeJobId(card.applyUrl),
        title: card.title,
        company: card.company || 'Unknown Company',
        location: locNormalized,
        batchEligibility: extractBatchEligibility(fullDescription),
        deadline: extractDeadline(fullDescription),
        stipend: card.stipend || 'Paid - Not Disclosed',
        hasPPO: Boolean(card.hasPpoBadge),
        source: 'Internshala',
        roleType: classifyRoleTypeHeuristic(card.title, fullDescription),
        applyUrl: card.applyUrl,
        sourceUrl: card.applyUrl,
        description: fullDescription.slice(0, 14000),
        scrapedAt: new Date().toISOString(),
      });
    }
  } finally {
    if (detailPage) {
      await detailPage.close().catch(() => {});
    }
  }

  console.log(
    `[Scraper][Internshala] Raw extracted: ${dedupedCards.length} | Passed tech filter: ${results.length}`
  );
  return { jobs: results, rawCount: dedupedCards.length };
}

function parseCutshortHtml(html) {
  const $ = cheerio.load(html);
  const seen = new Set();
  const out = [];
  $('a[href*="/job/"]').each((_idx, el) => {
    const rawHref = $(el).attr('href') || '';
    const href = rawHref.startsWith('http')
      ? rawHref
      : rawHref.startsWith('/')
        ? `https://cutshort.io${rawHref}`
        : '';
    if (!href || seen.has(href)) return;
    seen.add(href);
    const title = $(el).text().replace(/\s+/g, ' ').trim();
    if (!title || title.length < 4) return;
    const cardText = $(el).closest('div[class*="Card"], article, section, div').text().replace(/\s+/g, ' ').trim() || title;
    out.push({
      title,
      company: 'Startup on Cutshort',
      location: /noida|gurugram|gurgaon|delhi|ncr/i.test(cardText) ? 'Delhi NCR, India' : 'India',
      applyUrl: href,
      snippet: cardText,
    });
  });
  return out;
}

function parseLinkedInCardsHtml(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('li, .base-card').each((_idx, el) => {
    const card = $(el);
    const title = card.find('.base-search-card__title, h3').first().text().replace(/\s+/g, ' ').trim();
    const company = card.find('.base-search-card__subtitle, h4').first().text().replace(/\s+/g, ' ').trim();
    const location = card.find('.job-search-card__location').first().text().replace(/\s+/g, ' ').trim();
    const applyUrl = card.find('a.base-card__full-link, a[href*="/jobs/view/"]').first().attr('href') || '';
    if (title && applyUrl) {
      out.push({ title, company, location, applyUrl });
    }
  });
  return out;
}

/**
 * Fetches India-only listings from Cutshort, India Greenhouse/Lever boards, and LinkedIn India.
 * Uses fetch() + cheerio / JSON fetch on cloud/Render and Playwright locally.
 */
async function fetchIndiaTechBoards(browser, context, page, query, limit, location = '') {
  const results = [];
  let rawCount = 0;

  // 1. Cutshort NCR / India
  for (const url of CUTSHORT_INDIA_URLS) {
    if (results.length >= limit) break;
    try {
      let html = '';
      if (page) {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForTimeout(1200);
        html = await page.content();
      } else {
        html = await fetchPageHtml(url, 12000);
      }

      const cards = parseCutshortHtml(html);
      rawCount += cards.length;
      for (const c of cards) {
        const job = {
          id: makeJobId(c.applyUrl || `${c.company}-${c.title}`),
          title: c.title,
          company: c.company,
          location: c.location,
          batchEligibility: extractBatchEligibility(c.snippet),
          deadline: '',
          stipend: '',
          source: 'Cutshort',
          roleType: classifyRoleTypeHeuristic(c.title, c.snippet),
          applyUrl: c.applyUrl,
          sourceUrl: c.applyUrl,
          description: c.snippet.slice(0, 14000),
          scrapedAt: new Date().toISOString(),
        };
        if (scoreTechJob(job, query) > 0 && isIndiaLocation(job.location, job.source, job.description)) {
          results.push(job);
        }
      }
    } catch {
      // Continue gracefully
    }
  }

  // 2. India-only ATS boards (Greenhouse, Lever & Ashby JSON APIs — lightweight parallel HTTP everywhere)
  await Promise.allSettled(
    INDIA_GREENHOUSE_BOARDS.map(async (board) => {
      try {
        const data = await fetchJsonSafe(
          `https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`,
          6000
        );
        const jobs = Array.isArray(data.jobs) ? data.jobs : [];
        rawCount += jobs.length;

        for (const item of jobs) {
          const title = (item.title || 'Untitled Role').trim();
          const desc = htmlToPlainText(item.content || '');
          const loc = item.location?.name || '';
          const applyUrl = item.absolute_url || '';
          if (!isIndiaLocation(loc, 'Greenhouse', desc)) continue;
          const job = {
            id: makeJobId(applyUrl || `${board}-${title}`),
            title,
            company: board.charAt(0).toUpperCase() + board.slice(1),
            location: loc,
            batchEligibility: extractBatchEligibility(desc),
            deadline: extractDeadline(desc),
            stipend: '',
            source: 'Greenhouse (India)',
            roleType: classifyRoleTypeHeuristic(title, desc),
            applyUrl,
            sourceUrl: applyUrl,
            description: desc.slice(0, 14000),
            scrapedAt: new Date().toISOString(),
          };
          if (scoreTechJob(job, query) > 0) {
            results.push(job);
          }
        }
      } catch {
        // Skip unavailable Greenhouse board
      }
    })
  );

  await Promise.allSettled(
    INDIA_LEVER_BOARDS.map(async (companySlug) => {
      try {
        const jobs = await fetchJsonSafe(
          `https://api.lever.co/v0/postings/${companySlug}?mode=json`,
          6000
        );
        if (!Array.isArray(jobs)) return;
        rawCount += jobs.length;

        for (const item of jobs) {
          const title = (item.text || 'Untitled Role').trim();
          const desc = htmlToPlainText(
            `${item.description || ''}\n${(item.lists || []).map((l) => `${l.text}: ${l.content}`).join('\n')}`
          );
          const loc = item.categories?.location || '';
          const applyUrl = item.applyUrl || item.hostedUrl || '';
          if (!isIndiaLocation(loc, 'Lever', desc)) continue;
          const job = {
            id: makeJobId(applyUrl || `${companySlug}-${title}`),
            title,
            company: companySlug.charAt(0).toUpperCase() + companySlug.slice(1),
            location: loc,
            batchEligibility: extractBatchEligibility(desc),
            deadline: extractDeadline(desc),
            stipend: '',
            source: 'Lever (India)',
            roleType: classifyRoleTypeHeuristic(title, desc),
            applyUrl,
            sourceUrl: item.hostedUrl || applyUrl,
            description: desc.slice(0, 14000),
            scrapedAt: new Date().toISOString(),
          };
          if (scoreTechJob(job, query) > 0) {
            results.push(job);
          }
        }
      } catch {
        // Skip unavailable Lever board
      }
    })
  );

  await Promise.allSettled(
    INDIA_ASHBY_BOARDS.map(async (companySlug) => {
      try {
        const data = await fetchJsonSafe(
          `https://api.ashbyhq.com/posting-api/job-board/${companySlug}`,
          6000
        );
        const jobs = Array.isArray(data.jobs) ? data.jobs : [];
        rawCount += jobs.length;

        for (const item of jobs) {
          const title = (item.title || 'Untitled Role').trim();
          const desc = htmlToPlainText(item.descriptionHtml || item.descriptionPlain || '');
          const loc = item.location || '';
          const applyUrl = item.jobUrl || item.applyUrl || '';
          if (!isIndiaLocation(loc, 'Ashby', `${title}\n${desc}`)) continue;
          const job = {
            id: makeJobId(applyUrl || `${companySlug}-${title}`),
            title,
            company: companySlug.charAt(0).toUpperCase() + companySlug.slice(1),
            location: loc,
            batchEligibility: extractBatchEligibility(desc),
            deadline: extractDeadline(desc),
            stipend: item.compensationTierSummary || '',
            source: 'Ashby (India)',
            roleType: classifyRoleTypeHeuristic(title, desc),
            applyUrl,
            sourceUrl: applyUrl,
            description: desc.slice(0, 14000),
            scrapedAt: new Date().toISOString(),
          };
          if (scoreTechJob(job, query) > 0) {
            results.push(job);
          }
        }
      } catch {
        // Skip unavailable Ashby board
      }
    })
  );

  // 3. LinkedIn Public Guest Search ordered by Skill Tier (Priority 1 -> Priority 2 -> Priority 3)
  const customKw = buildBoardApiKeywordQuery(query);
  const liQueries = [...SKILL_TIER_QUERIES.TIER_1_JAVA_WEB.slice(0, 4), ...SKILL_TIER_QUERIES.TIER_2_TESTING_QA.slice(0, 2), ...SKILL_TIER_QUERIES.TIER_3_PYTHON_LOW];
  if (customKw && customKw !== 'software' && !liQueries.includes(customKw)) {
    liQueries.unshift(customKw);
  }
  const liLocations =
    location && /ncr|delhi|noida|gurugram/i.test(location)
      ? ['Delhi NCR, India']
      : ['Delhi NCR, India', 'Bengaluru, India'];

  for (const liKw of liQueries.slice(0, 5)) {
    if (results.length >= limit * 2) break;
    for (const liLoc of liLocations) {
      if (results.length >= limit * 2) break;
      try {
        const liUrl = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(
          `${liKw} intern fresher`
        )}&location=${encodeURIComponent(liLoc)}&start=0`;

        let html = '';
        if (page) {
          await page.goto(liUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForTimeout(900);
          html = await page.content();
        } else {
          html = await fetchPageHtml(liUrl, 12000);
        }

        const cards = parseLinkedInCardsHtml(html);
        rawCount += cards.length;

        for (const card of cards.slice(0, 3)) {
          if (!isIndiaLocation(card.location, 'LinkedIn', card.title)) continue;
          if (scoreTechJob({ title: card.title, description: `${card.title} ${card.location}` }, query) <= 0) {
            continue;
          }
          let descText = `${card.title} at ${card.company} (${card.location})`;
          try {
            let detailHtml = '';
            if (context) {
              const detailPage = await context.newPage();
              try {
                await detailPage.goto(card.applyUrl, { waitUntil: 'domcontentloaded', timeout: 12000 });
                await detailPage.waitForTimeout(700);
                detailHtml = await detailPage.content();
              } finally {
                await detailPage.close().catch(() => {});
              }
            } else {
              detailHtml = await fetchPageHtml(card.applyUrl, 10000);
            }
            const $d = cheerio.load(detailHtml);
            const extracted = $d('.show-more-less-html__markup, .description__text, main')
              .first()
              .text()
              .replace(/\s+/g, ' ')
              .trim();
            if (extracted && extracted.length > 60) descText = extracted;
          } catch {
            // Keep summary text
          }

          results.push({
            id: makeJobId(card.applyUrl),
            title: card.title,
            company: card.company || 'Company on LinkedIn',
            location: card.location || liLoc,
            batchEligibility: extractBatchEligibility(descText),
            deadline: extractDeadline(descText),
            stipend: '',
            source: 'LinkedIn (India)',
            roleType: classifyRoleTypeHeuristic(card.title, descText),
            applyUrl: card.applyUrl,
            sourceUrl: card.applyUrl,
            description: descText.slice(0, 14000),
            scrapedAt: new Date().toISOString(),
          });
        }
      } catch {
        // LinkedIn guest endpoint may rate-limit intermittently
      }
    }
  }

  const prioritizedBoards = selectPrioritizedByTier(results, limit);
  console.log(
    `[Scraper][India Tech Boards] Raw extracted: ${rawCount} | Passed India+tech filter: ${prioritizedBoards.length}`
  );
  return { jobs: prioritizedBoards, rawCount };
}

/**
 * Searches Naukri using the persistent Chromium browser profile (./browser-data),
 * extracting salary/stipend, PPO signals, and Delhi NCR locations cleanly.
 */
export async function searchNaukri({
  query = 'software developer intern',
  location = '',
  limit = 6,
  existingJobs = [],
} = {}) {
  const maxResults = Math.min(Math.max(Number(limit) || 6, 1), 15);
  if (isCloudEnvironment()) {
    console.log(
      '[Scraper][Naukri] Cloud/Linux detected — skipping Playwright Chromium launch (512 MB RAM guard).'
    );
    return { jobs: [], rawCount: 0, dedupedCount: 0 };
  }

  const context = await getPersistentChromiumContext({
    headless: false,
    userAgent: DEFAULT_USER_AGENT,
    viewport: { width: 1366, height: 850 },
    args: ['--start-maximized'],
  });

  const slug = buildBoardApiKeywordQuery(query)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const urls = [...NAUKRI_URLS];
  if (slug && !urls.some((u) => u.includes(`/${slug}-jobs`))) {
    urls.unshift(`https://www.naukri.com/${slug}-jobs`);
  }

  const page = await context.newPage();
  const rawCards = [];

  try {
    for (const url of urls.slice(0, 6)) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await page
          .waitForSelector('.srp-jobtuple-wrapper, .cust-job-tuple, article.jobTuple', {
            timeout: 8000,
          })
          .catch(() => {});
        await page.waitForTimeout(1200);

        const cards = await page.evaluate(() => {
          const wrappers = Array.from(
            document.querySelectorAll('.srp-jobtuple-wrapper, .cust-job-tuple, article.jobTuple')
          );
          return wrappers
            .map((el) => {
              const titleEl = el.querySelector('a.title');
              const compEl = el.querySelector('a.comp-name, .comp-name');
              const locEl = el.querySelector('.locWdth, .loc-wrap span[title], .loc-wrap span, [class*="loc"]');
              const expEl = el.querySelector('.expwdth, .exp-wrap span[title], .exp-wrap span');
              const salEl = el.querySelector('.sal-wrap span[title], .sal-wrap span, .sal');
              const descEl = el.querySelector('.job-desc');
              const tags = Array.from(el.querySelectorAll('.tags-gt li, .tag-li'))
                .map((t) => (t.textContent || '').trim())
                .filter(Boolean);

              const readAttrOrText = (node) =>
                ((node?.getAttribute?.('title') || node?.textContent || '')).replace(/\s+/g, ' ').trim();

              return {
                title: readAttrOrText(titleEl),
                company: readAttrOrText(compEl),
                location: readAttrOrText(locEl),
                experience: readAttrOrText(expEl),
                stipend: readAttrOrText(salEl),
                snippet: (descEl?.textContent || '').replace(/\s+/g, ' ').trim(),
                tags,
                applyUrl: titleEl?.href || '',
              };
            })
            .filter((c) => c.title && c.applyUrl);
        });

        rawCards.push(...cards);
      } catch (err) {
        console.warn(`[Scraper][Naukri] Failed loading ${url}: ${err.message}`);
      }
    }

    const candidates = [];
    const seen = new Set();
    for (const card of rawCards) {
      if (seen.has(card.applyUrl)) continue;
      seen.add(card.applyUrl);
      const desc = [
        card.experience ? `Experience: ${card.experience}` : '',
        card.stipend ? `Salary / Stipend: ${card.stipend}` : '',
        card.tags.length ? `Skills: ${card.tags.join(', ')}` : '',
        card.snippet,
      ]
        .filter(Boolean)
        .join('\n');

      if (isUnpaidOrFeeListing(card.title, card.stipend, desc)) continue;

      const job = enrichJobMetadata({
        id: makeJobId(card.applyUrl),
        title: card.title,
        company: card.company || 'Company on Naukri',
        location: card.location || 'India',
        batchEligibility: extractBatchEligibility(desc),
        deadline: extractDeadline(desc),
        stipend: card.stipend || 'Paid - Not Disclosed',
        source: 'Naukri',
        roleType: classifyRoleTypeHeuristic(card.title, desc),
        applyUrl: card.applyUrl,
        sourceUrl: card.applyUrl,
        description: desc.slice(0, 14000),
        scrapedAt: new Date().toISOString(),
      });

      if (
        scoreTechJob(job, query) > 0 &&
        matchesLocationFilter(job.location, location, job.source, job.description)
      ) {
        candidates.push(job);
      }
    }

    const prioritizedNaukri = selectPrioritizedByTier(candidates, candidates.length);
    prioritizedNaukri.sort((a, b) => {
      const tierDiff = getSkillTierRank(b.skillTier) - getSkillTierRank(a.skillTier);
      if (tierDiff !== 0) return tierDiff;
      return Number(b.isDelhiNCR) - Number(a.isDelhiNCR);
    });
    const deduped = deduplicateAgainstExisting(prioritizedNaukri, existingJobs);
    console.log(
      `[Scraper][Naukri] Raw extracted: ${rawCards.length} | Paid India tech: ${candidates.length} | Brand-new after dedupe: ${deduped.length}`
    );
    return { jobs: deduped.slice(0, maxResults), rawCount: rawCards.length, dedupedCount: deduped.length };
  } finally {
    await page.close().catch(() => {});
  }
}

const WALK_IN_SEARCH_QUERIES = [
  {
    source: 'Reddit Walk-In',
    q: '(site:reddit.com/r/developersIndia OR site:reddit.com/r/cscareerquestionsIN) ("walk-in" OR "walk in") (Noida OR Gurugram OR Delhi OR NCR OR Bengaluru OR fresher OR 2026 OR 2027 OR QA OR testing)',
  },
  {
    source: 'YouTube Walk-In',
    q: 'site:youtube.com ("walk-in drive" OR "walk in interview") (Noida OR Gurugram OR Delhi OR India) (fresher OR 2026 OR 2027 OR software OR developer OR QA OR testing)',
  },
  {
    source: 'Instagram Walk-In',
    q: 'site:instagram.com ("walk-in drive" OR "walk in interview") (Noida OR Gurugram OR Delhi OR India) (fresher OR 2026 OR 2027 OR software OR QA OR testing)',
  },
  {
    source: 'Walk-In Portal',
    q: '(site:onlinestudy4u.in OR site:offcampusjobs4u.com OR site:freshersvoice.com OR site:freshersworld.com) ("walk-in" OR "walk in") (Noida OR Gurugram OR Delhi OR India) (2026 OR 2027 OR fresher OR software OR QA OR testing)',
  },
];

function extractWalkInVenueAndDate(text = '') {
  const venueMatch = String(text).match(
    /(?:venue|location|address)\s*[:\-–]?\s*([^\n.]{6,90})/i
  );
  const ncrOrCityMatch = String(text).match(
    /\b(Sector\s*\d+[^,\n]{0,40}(?:Noida|Gurugram|Gurgaon)?|Greater\s+Noida|Noida|Gurugram|Gurgaon|Delhi\s*NCR|New\s+Delhi|Delhi|Ghaziabad|Faridabad|Bengaluru|Hyderabad|Pune|Mumbai|Chennai)\b/i
  );
  const dateTimeMatch = String(text).match(
    /(?:\b\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s*(?:202\d)?|\b\d{1,2}[\/\-]\d{1,2}[\/\-]202\d)(?:\s*[,@|\-–]?\s*\d{1,2}(?::\d{2})?\s*(?:AM|PM)(?:\s*[-–to]+\s*\d{1,2}(?::\d{2})?\s*(?:AM|PM))?)?/i
  );

  return {
    venue: (venueMatch?.[1] || ncrOrCityMatch?.[0] || 'India (Check Source Link)').replace(/\s+/g, ' ').trim(),
    driveDateTime: dateTimeMatch ? dateTimeMatch[0].replace(/\s+/g, ' ').trim() : 'Check Source Announcement',
  };
}

function parseWalkInSnippetsHtml(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('.result').each((_idx, el) => {
    const titleEl = $(el).find('a.result__a').first();
    const snippetEl = $(el).find('.result__snippet').first();
    const title = titleEl.text().replace(/\s+/g, ' ').trim();
    const href = titleEl.attr('href') || '';
    const snippet = snippetEl.text().replace(/\s+/g, ' ').trim();
    if (title && href) {
      out.push({ title, href, snippet });
    }
  });
  return out;
}

/**
 * Searches public web index snippets across Reddit, YouTube, Instagram, and Indian job blogs
 * for recent Walk-In Drives in Delhi NCR & India for 2026/2027 freshers.
 * Uses lightweight fetch() + cheerio on cloud/Render and Playwright locally.
 */
export async function searchWalkInDrives({
  query = 'walk-in drive software developer fresher',
  location = 'Delhi NCR',
  limit = 8,
  existingJobs = [],
  externalBrowser = null,
} = {}) {
  const maxResults = Math.min(Math.max(Number(limit) || 8, 1), 20);
  const cloudMode = isCloudEnvironment();
  const ownsBrowser = !cloudMode && !externalBrowser;
  const browser = cloudMode ? null : externalBrowser || (await launchChromium({ headless: true }));
  const context = browser
    ? await browser.newContext({
        userAgent: DEFAULT_USER_AGENT,
        viewport: { width: 1366, height: 850 },
      })
    : null;
  const page = context ? await context.newPage() : null;

  const rawSnippets = [];
  const results = [];

  try {
    if (!page) {
      // Cloud/Render mode: Google News RSS parsed via cheerio in XML mode (replaces blocked DuckDuckGo/HTML scrapes)
      const rssFeeds = [
        { source: 'Google News Walk-In', rssQuery: CLOUD_WALKIN_RSS_QUERY },
      ];
      if (query && !/walk/i.test(query)) {
        rssFeeds.push({
          source: 'Google News Walk-In',
          rssQuery: `walk-in drive ${buildBoardApiKeywordQuery(query)} India`,
        });
      }

      for (const feed of rssFeeds) {
        if (results.length >= maxResults) break;
        try {
          const items = await fetchRssItems(buildGoogleNewsRssUrl(feed.rssQuery), feed.source, 15000);
          rawSnippets.push(...items);

          for (const entry of items) {
            const snippetText = entry.contentText || entry.title;
            const combined = `${entry.title}\n${snippetText}`;
            if (NON_TECH_TITLE_PATTERNS.some((re) => re.test(entry.title))) continue;
            if (isUnpaidOrFeeListing(entry.title, '', snippetText)) continue;
            if (!/walk[\s-]?in/i.test(combined)) continue;

            const { venue, driveDateTime } = extractWalkInVenueAndDate(combined);
            if (!isIndiaLocation(venue, feed.source, combined) && !INDIA_CITY_OR_COUNTRY_PATTERN.test(combined)) {
              continue;
            }
            if (
              location &&
              !/all/i.test(location) &&
              !matchesLocationFilter(venue, location, feed.source, combined)
            ) {
              continue;
            }

            const company = extractCompanyFromOffCampusTitle(entry.title);
            const desc = [
              `Walk-In Drive Source: ${entry.origin}`,
              `Venue / City: ${venue}`,
              `Drive Date & Time: ${driveDateTime}`,
              entry.pubDate ? `Published: ${entry.pubDate}` : '',
              `Eligibility: ${extractBatchEligibility(combined)}`,
              '',
              snippetText,
            ]
              .filter(Boolean)
              .join('\n');

            results.push(
              enrichJobMetadata({
                id: makeJobId(`walkin::${entry.href}`),
                title: entry.title,
                company,
                location: venue,
                venue,
                driveDateTime,
                batchEligibility: extractBatchEligibility(combined),
                deadline: driveDateTime,
                stipend: 'Paid - Walk-In Drive',
                source: entry.origin,
                isWalkIn: true,
                roleType: classifyRoleTypeHeuristic(entry.title, combined),
                applyUrl: entry.href,
                sourceUrl: entry.href,
                description: desc.slice(0, 14000),
                scrapedAt: new Date().toISOString(),
              })
            );

            if (results.length >= maxResults) break;
          }
        } catch (err) {
          console.warn(`[Scraper][Walk-In][Google News RSS] Failed: ${err.message}`);
        }
      }
    } else {
      for (const item of WALK_IN_SEARCH_QUERIES) {
        if (results.length >= maxResults) break;
        try {
          const searchQ = query && !/walk/i.test(query) ? `${item.q} ${buildBoardApiKeywordQuery(query)}` : item.q;
          const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(searchQ)}`;
          await page.goto(ddgUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForTimeout(700);
          const html = await page.content();

          const entries = parseWalkInSnippetsHtml(html);
          rawSnippets.push(...entries);

          for (const entry of entries) {
            const combined = `${entry.title}\n${entry.snippet}`;
            if (NON_TECH_TITLE_PATTERNS.some((re) => re.test(entry.title))) continue;
            if (isUnpaidOrFeeListing(entry.title, '', entry.snippet)) continue;
            if (!/walk[\s-]?in/i.test(combined)) continue;

            const { venue, driveDateTime } = extractWalkInVenueAndDate(combined);
            if (!isIndiaLocation(venue, 'Walk-In Portal', combined) && !INDIA_CITY_OR_COUNTRY_PATTERN.test(combined)) {
              continue;
            }
            if (
              location &&
              !/all/i.test(location) &&
              !matchesLocationFilter(venue, location, 'Walk-In Portal', combined)
            ) {
              continue;
            }

            const company = extractCompanyFromOffCampusTitle(entry.title);
            const desc = [
              `Walk-In Drive Source: ${item.source}`,
              `Venue / City: ${venue}`,
              `Drive Date & Time: ${driveDateTime}`,
              `Eligibility: ${extractBatchEligibility(combined)}`,
              '',
              entry.snippet,
            ].join('\n');

            results.push(
              enrichJobMetadata({
                id: makeJobId(`walkin::${entry.href}`),
                title: entry.title,
                company,
                location: venue,
                venue,
                driveDateTime,
                batchEligibility: extractBatchEligibility(combined),
                deadline: driveDateTime,
                stipend: 'Paid - Walk-In Drive',
                source: item.source,
                isWalkIn: true,
                roleType: classifyRoleTypeHeuristic(entry.title, combined),
                applyUrl: entry.href,
                sourceUrl: entry.href,
                description: desc.slice(0, 14000),
                scrapedAt: new Date().toISOString(),
              })
            );

            if (results.length >= maxResults) break;
          }
        } catch (err) {
          console.warn(`[Scraper][Walk-In][${item.source}] Failed: ${err.message}`);
        }
      }
    }

    const deduped = deduplicateAgainstExisting(results, existingJobs);
    console.log(
      `[Scraper][Walk-In Drives] Raw snippets: ${rawSnippets.length} | Brand-new walk-ins: ${deduped.length}`
    );
    return {
      jobs: deduped.slice(0, maxResults),
      rawCount: rawSnippets.length,
    };
  } finally {
    if (context) await context.close();
    if (ownsBrowser && browser) await browser.close();
  }
}

function parseIndeedCardsHtml(html) {
  const $ = cheerio.load(html);
  const seen = new Set();
  const out = [];

  $('.job_seen_beacon, td.resultContent, div[data-jk]').each((_idx, el) => {
    const card = $(el);
    const linkEl = card.find('h2.jobTitle a, a[data-jk], a.jcs-JobTitle').first();
    const rawHref = linkEl.attr('href') || '';
    const jk =
      linkEl.attr('data-jk') ||
      card.attr('data-jk') ||
      rawHref.match(/[?&]jk=([a-zA-Z0-9]+)/)?.[1] ||
      '';
    const href = rawHref
      ? rawHref.startsWith('http')
        ? rawHref
        : `https://in.indeed.com${rawHref}`
      : jk
        ? `https://in.indeed.com/viewjob?jk=${jk}`
        : '';
    if (!href || seen.has(href)) return;
    seen.add(href);

    const title = (
      card.find('h2.jobTitle span[title], h2.jobTitle, a.jcs-JobTitle').first().text() || ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!title) return;

    const company =
      card
        .find('[data-testid="company-name"], .companyName')
        .first()
        .text()
        .replace(/\s+/g, ' ')
        .trim() || 'Company on Indeed India';
    const location =
      card
        .find('[data-testid="text-location"], .companyLocation')
        .first()
        .text()
        .replace(/\s+/g, ' ')
        .trim() || 'India';
    const salary = card
      .find(
        '.salary-snippet-container, [data-testid="attribute_snippet_testid"], .metadata.salary-snippet-container'
      )
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = card
      .find('.job-snippet, [class*="jobCardShelfContainer"]')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    out.push({ title, company, location, salary, snippet, jk, href });
  });

  return out;
}

function parseIndeedDetailHtml(html) {
  const $ = cheerio.load(html);
  const text = $('#jobDescriptionText, .jobsearch-JobComponent-description, .jobsearch-jobDescriptionText, main')
    .first()
    .text()
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const applyHref = $('#applyButtonLinkContainer a[href], a[href*="applystart"]').first().attr('href') || '';
  return { text, applyHref };
}

/**
 * Searches Indeed India (in.indeed.com). Uses lightweight fetch() + cheerio on cloud/Render
 * (zero Playwright launch) and Playwright's persistent context (./browser-data) locally on Windows.
 */
export async function searchIndeedIndia({
  query = 'software developer intern',
  location = 'All India',
  limit = 8,
  existingJobs = [],
} = {}) {
  const maxResults = Math.min(Math.max(Number(limit) || 8, 1), 20);
  const cloudMode = isCloudEnvironment();
  const context = cloudMode
    ? null
    : await getPersistentChromiumContext({
        headless: false,
        userAgent: DEFAULT_USER_AGENT,
        viewport: { width: 1366, height: 850 },
        args: ['--start-maximized'],
      });

  const targetUrls = [...INDEED_INDIA_URLS];
  const kw = buildBoardApiKeywordQuery(query);
  if (kw && kw !== 'software') {
    const locParam =
      location && !/all/i.test(location) ? location : 'Delhi NCR, India';
    targetUrls.unshift(
      `https://in.indeed.com/jobs?q=${encodeURIComponent(`${kw} intern fresher`)}&l=${encodeURIComponent(locParam)}&fromage=3`
    );
  }

  const page = context ? await context.newPage() : null;
  const detailPage = context ? await context.newPage() : null;
  const rawCards = [];
  const candidates = [];

  try {
    if (!page) {
      // Cloud/Render mode: in.indeed.com blocks raw fetch with 403, so pull Google News RSS ordered Tier 1 -> Tier 2 -> Tier 3
      const cloudRssQueries = [
        CLOUD_TIER1_RSS_QUERY,
        CLOUD_SUPERSET_RSS_QUERY,
        CLOUD_TESTING_RSS_QUERY,
        CLOUD_PYTHON_RSS_QUERY,
      ];
      if (kw && kw !== 'software' && !ORDERED_SKILL_QUERIES.includes(kw)) {
        cloudRssQueries.unshift(`${kw} intern OR fresher hiring 2027 India`);
      }

      for (const rssQ of cloudRssQueries) {
        if (candidates.length >= maxResults * 2) break;
        try {
          const items = await fetchRssItems(buildGoogleNewsRssUrl(rssQ), 'Google News India Hiring', 15000);
          rawCards.push(...items);

          for (const item of items) {
            if (candidates.length >= maxResults * 2) break;
            const snippetText = item.contentText || item.title;
            const combined = `${item.title}\n${snippetText}`;
            if (isUnpaidOrFeeListing(item.title, '', snippetText)) continue;
            if (NON_TECH_TITLE_PATTERNS.some((re) => re.test(item.title))) continue;

            const locMatch = combined.match(
              /\b(Greater\s+Noida|Noida|Gurugram|Gurgaon|Delhi\s*NCR|Delhi|Bengaluru|Bangalore|Hyderabad|Pune|Mumbai|Chennai|Kolkata|Pan\s+India|India|Remote(?:\s+India)?)\b/i
            );
            const detectedLoc = locMatch ? `${locMatch[1]}, India` : 'India (Off-Campus)';
            if (!matchesLocationFilter(detectedLoc, location, 'Google News RSS', combined)) continue;
            if (scoreTechJob({ title: item.title, description: combined }, query) <= 0) continue;

            const desc = [
              `Source: ${item.origin}`,
              item.pubDate ? `Published: ${item.pubDate}` : '',
              '',
              snippetText,
            ]
              .filter(Boolean)
              .join('\n');

            candidates.push(
              enrichJobMetadata({
                id: makeJobId(item.applyUrl || item.href),
                title: item.title,
                company: extractCompanyFromOffCampusTitle(item.title),
                location: detectedLoc,
                batchEligibility: extractBatchEligibility(combined),
                deadline: extractDeadline(combined),
                stipend: item.isSuperset ? 'Superset / Off-Campus Drive' : 'Paid - Not Disclosed',
                source: item.isSuperset ? 'Superset (Google News RSS)' : 'Google News India RSS',
                roleType: classifyRoleTypeHeuristic(item.title, combined),
                applyUrl: item.applyUrl || item.href,
                sourceUrl: item.href,
                description: desc.slice(0, 14000),
                scrapedAt: new Date().toISOString(),
              })
            );
          }
        } catch (err) {
          console.warn(`[Scraper][Indeed/News RSS] Failed "${rssQ}": ${err.message}`);
        }
      }
    } else {
      for (const searchUrl of targetUrls.slice(0, 4)) {
        try {
          await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
          await page
            .waitForSelector('.job_seen_beacon, li.css-5lfssm, div[data-jk], td.resultContent', {
              timeout: 8000,
            })
            .catch(() => {});
          await page.waitForTimeout(1400);
          await page.keyboard.press('Escape').catch(() => {});
          await page
            .evaluate(() => {
              document.querySelector('button[aria-label="close"], button.icl-CloseButton')?.click?.();
            })
            .catch(() => {});
          const html = await page.content();

          const cards = parseIndeedCardsHtml(html);
          rawCards.push(...cards);

          for (const card of cards) {
            if (candidates.length >= maxResults * 2) break;
            if (isUnpaidOrFeeListing(card.title, card.salary, card.snippet)) continue;
            if (
              !matchesLocationFilter(
                card.location,
                location,
                'Indeed India',
                `${card.title}\n${card.snippet}`
              )
            ) {
              continue;
            }
            if (
              scoreTechJob(
                { title: card.title, description: `${card.snippet} ${card.location} ${card.salary}` },
                query
              ) <= 0
            ) {
              continue;
            }

            let fullDesc = [
              card.salary ? `Salary / Stipend: ${card.salary}` : '',
              card.snippet,
            ]
              .filter(Boolean)
              .join('\n');
            let applyUrl = card.href;

            // 1) Local Playwright: try clicking card to read right-hand pane
            if (card.jk) {
              try {
                const cardLink = page.locator(`a[data-jk="${card.jk}"], h2.jobTitle a[id*="${card.jk}"]`).first();
                if (await cardLink.count()) {
                  await cardLink.click({ timeout: 3000 }).catch(() => {});
                  await page.waitForTimeout(900);
                  const paneData = parseIndeedDetailHtml(await page.content());
                  if (paneData.text && paneData.text.length > 80) fullDesc = paneData.text;
                  if (paneData.applyHref) applyUrl = paneData.applyHref;
                }
              } catch {
                // Fall back to detail viewjob
              }
            }

            // 2) Fallback detail fetch via Playwright
            if (fullDesc.length < 100 && card.href && detailPage) {
              try {
                await detailPage.goto(card.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
                await detailPage.waitForTimeout(900);
                const detailData = parseIndeedDetailHtml(await detailPage.content());
                if (detailData.text && detailData.text.length > 80) fullDesc = detailData.text;
                if (detailData.applyHref) applyUrl = detailData.applyHref;
              } catch {
                // Keep card snippet
              }
            }

            if (isUnpaidOrFeeListing(card.title, card.salary, fullDesc)) continue;

            candidates.push(
              enrichJobMetadata({
                id: makeJobId(card.jk ? `indeed::${card.jk}` : card.href),
                title: card.title,
                company: card.company,
                location: card.location,
                batchEligibility: extractBatchEligibility(fullDesc),
                deadline: extractDeadline(fullDesc),
                stipend: card.salary || 'Paid - Not Disclosed',
                source: 'Indeed India',
                roleType: classifyRoleTypeHeuristic(card.title, fullDesc),
                applyUrl,
                sourceUrl: card.href,
                description: fullDesc.slice(0, 14000),
                scrapedAt: new Date().toISOString(),
              })
            );
          }
        } catch (err) {
          console.warn(`[Scraper][Indeed India] Failed loading ${searchUrl}: ${err.message}`);
        }
      }
    }

    const prioritizedCandidates = selectPrioritizedByTier(candidates, candidates.length);
    prioritizedCandidates.sort((a, b) => {
      const tierDiff = getSkillTierRank(b.skillTier) - getSkillTierRank(a.skillTier);
      if (tierDiff !== 0) return tierDiff;
      return Number(b.isDelhiNCR) - Number(a.isDelhiNCR);
    });
    const brandNew = deduplicateAgainstExisting(prioritizedCandidates, existingJobs);
    console.log(
      `[Scraper][Indeed India] Raw extracted: ${rawCards.length} | Paid India tech: ${candidates.length} | Brand-new after dedupe: ${brandNew.length}`
    );

    return {
      jobs: brandNew.slice(0, maxResults),
      rawCount: rawCards.length,
      dedupedCount: brandNew.length,
    };
  } finally {
    if (detailPage) await detailPage.close().catch(() => {});
    if (page) await page.close().catch(() => {});
  }
}

/**
 * Searches India-only job, Superset off-campus, Indeed India, and Walk-In sources.
 * On cloud/Render (Linux or RENDER=true), runs 100% via lightweight HTTP fetch() + cheerio
 * without launching Playwright Chromium (staying well under Render Free's 512 MB RAM cap).
 */
function withPortalTimeout(promise, timeoutMs, portalLabel) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`${portalLabel} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
}

export async function searchJobs({
  query = 'Software Engineer Intern 2027',
  location = 'All India',
  limit = 10,
  sources = {
    supersetOffCampus: true,
    internshala: true,
    indeedIndia: true,
    indiaTechBoards: true,
    walkIns: true,
    wellfound: true,
    careerlift: true,
    naukri: false,
  },
  existingJobs = [],
} = {}) {
  const maxResults = Math.min(Math.max(Number(limit) || 10, 1), 30);
  const perSourceCap = Math.max(5, Math.ceil(maxResults * 0.75));
  const techQuery = buildTechSearchQuery(query);
  const cloudMode = isCloudEnvironment();

  const useSuperset = sources?.supersetOffCampus !== false;
  const useInternshala = sources?.internshala !== false;
  const useIndeedIndia = sources?.indeedIndia !== false;
  const useIndiaBoards = sources?.indiaTechBoards !== false && sources?.remoteBoards !== false;
  const useWalkIns = sources?.walkIns !== false;
  const useWellfound = sources?.wellfound !== false;
  const useCareerlift = sources?.careerlift !== false;
  const useNaukri = Boolean(sources?.naukri);

  const collected = [];
  const warnings = [];
  const sourceCounts = {};

  console.log(
    `[Scraper] Mode=${cloudMode ? 'HTTP+Cheerio (Cloud/Render Low-RAM)' : 'Playwright (Local)'}`
  );

  const browser = cloudMode ? null : await launchChromium({ headless: true });
  const context = browser
    ? await browser.newContext({
        userAgent: DEFAULT_USER_AGENT,
        viewport: { width: 1366, height: 850 },
      })
    : null;
  const page = context ? await context.newPage() : null;

  try {
    if (useSuperset) {
      try {
        const res = await fetchOffCampusAndSupersetJobs(browser, context, page, techQuery, perSourceCap);
        collected.push(...res.jobs);
        sourceCounts.supersetOffCampus = { raw: res.rawCount, filtered: res.jobs.length };
      } catch (err) {
        warnings.push(`Superset/Off-Campus fetch failed: ${err.message}`);
      }
    }

    if (useInternshala) {
      try {
        const res = await fetchInternshalaJobs(context, page, techQuery, perSourceCap);
        collected.push(...res.jobs);
        sourceCounts.internshala = { raw: res.rawCount, filtered: res.jobs.length };
      } catch (err) {
        warnings.push(`Internshala fetch failed: ${err.message}`);
      }
    }

    if (useIndeedIndia) {
      try {
        const res = await searchIndeedIndia({
          query: techQuery,
          location,
          limit: perSourceCap,
          existingJobs,
        });
        collected.push(...res.jobs);
        sourceCounts.indeedIndia = {
          raw: res.rawCount,
          filtered: res.jobs.length,
          afterDedupe: res.dedupedCount,
        };
      } catch (err) {
        warnings.push(`Indeed India fetch failed: ${err.message}`);
      }
    }

    if (useIndiaBoards) {
      try {
        const res = await fetchIndiaTechBoards(browser, context, page, techQuery, perSourceCap, location);
        collected.push(...res.jobs);
        sourceCounts.indiaTechBoards = { raw: res.rawCount, filtered: res.jobs.length };
      } catch (err) {
        warnings.push(`India Tech Boards fetch failed: ${err.message}`);
      }
    }

    if (useWalkIns) {
      try {
        const res = await searchWalkInDrives({
          query: techQuery,
          location,
          limit: Math.min(6, perSourceCap),
          existingJobs,
          externalBrowser: browser,
        });
        collected.push(...res.jobs);
        sourceCounts.walkIns = { raw: res.rawCount, filtered: res.jobs.length };
      } catch (err) {
        warnings.push(`Walk-In Drives fetch failed: ${err.message}`);
      }
    }

    if (useWellfound) {
      try {
        const res = await withPortalTimeout(
          searchWellfound({
            query: techQuery,
            location,
            limit: perSourceCap,
            existingJobs,
            timeoutMs: 15000,
          }),
          15000,
          'Wellfound'
        );
        collected.push(...res.jobs);
        sourceCounts.wellfound = {
          raw: res.rawCount,
          filtered: res.jobs.length,
          blocked: res.blockedCount || 0,
        };
      } catch (err) {
        console.warn(`[Scraper][Wellfound] Skipped after error/timeout: ${err.message}`);
        warnings.push(`Wellfound fetch failed: ${err.message}`);
      }
    }

    if (useCareerlift) {
      try {
        const res = await withPortalTimeout(
          searchCareerlift({
            query: techQuery,
            location,
            limit: perSourceCap,
            existingJobs,
            timeoutMs: 15000,
          }),
          15000,
          'Careerlift'
        );
        collected.push(...res.jobs);
        sourceCounts.careerlift = {
          raw: res.rawCount,
          filtered: res.jobs.length,
        };
      } catch (err) {
        console.warn(`[Scraper][Careerlift] Skipped after error/timeout: ${err.message}`);
        warnings.push(`Careerlift fetch failed: ${err.message}`);
      }
    }

    if (useNaukri) {
      try {
        const res = await searchNaukri({
          query: techQuery,
          location,
          limit: perSourceCap,
          existingJobs,
        });
        collected.push(...res.jobs);
        sourceCounts.naukri = {
          raw: res.rawCount,
          filtered: res.jobs.length,
          afterDedupe: res.dedupedCount,
        };
      } catch (err) {
        warnings.push(`Naukri fetch failed: ${err.message}`);
      }
    }

    const scored = [];
    for (const rawJob of collected) {
      const job = enrichJobMetadata(rawJob);

      // Strict Paid-Only & Fee Exclusion
      if (isUnpaidOrFeeListing(job.title, job.stipendOrSalary, job.description)) continue;

      let techScore = job.isWalkIn ? Math.max(8, scoreTechJob(job, techQuery)) : scoreTechJob(job, techQuery);
      if (techScore <= 0) continue;
      if (!matchesLocationFilter(job.location, location, job.source, `${job.title}\n${job.description}`)) {
        continue;
      }

      // Skill-Tier Weighting + Delhi NCR Boost (Tier 1 & Tier 2 collected before filling remaining slots with Tier 3)
      let tierBonus = 0;
      if (job.skillTier === 'TIER_1_JAVA_WEB') tierBonus = 25;
      else if (job.skillTier === 'TIER_2_TESTING_QA') tierBonus = 10;
      else if (job.skillTier === 'TIER_3_PYTHON_LOW') tierBonus = -15;

      techScore += tierBonus;
      if (job.isDelhiNCR) {
        techScore += 15;
      }
      if (job.hasPPO) {
        techScore += 3;
      }
      if (job.source === 'Superset' || String(job.source || '').startsWith('Off-Campus')) {
        techScore += 4;
      } else if (['Internshala', 'Indeed India', 'Naukri', 'wellfound', 'careerlift'].includes(job.source)) {
        techScore += 2;
      }

      scored.push({ job, techScore });
    }

    const tier1Group = scored.filter((s) => s.job.skillTier === 'TIER_1_JAVA_WEB').sort((a, b) => b.techScore - a.techScore);
    const tier2Group = scored.filter((s) => s.job.skillTier === 'TIER_2_TESTING_QA').sort((a, b) => b.techScore - a.techScore);
    const tier3Group = scored.filter((s) => s.job.skillTier === 'TIER_3_PYTHON_LOW').sort((a, b) => b.techScore - a.techScore);

    const rankedJobs = [...tier1Group, ...tier2Group, ...tier3Group].map((entry) => entry.job);
    const dedupedNew = deduplicateAgainstExisting(rankedJobs, existingJobs);
    const finalJobs = dedupedNew.slice(0, maxResults);

    console.log(
      `[Scraper] India-only paid collected: ${collected.length} | After existing dedupe: ${dedupedNew.length} | Returning: ${finalJobs.length}`,
      JSON.stringify(sourceCounts)
    );

    return {
      jobs: finalJobs,
      warnings,
      sourceCounts,
    };
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
  }
}
