import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

let activePersistentContext = null;

/**
 * Returns true when running in a Linux container or Render cloud environment.
 */
export function isCloudEnvironment() {
  return process.platform === 'linux' || process.env.RENDER === 'true';
}

/**
 * Returns true when running on Render or a headless Linux environment without a desktop display.
 */
export function isHeadlessCloudEnvironment() {
  return process.env.RENDER === 'true' || (process.platform === 'linux' && !process.env.DISPLAY);
}

/**
 * Normalizes Playwright launch options for cloud/Linux environments by forcing
 * headless: true and adding --no-sandbox / --disable-setuid-sandbox flags.
 */
export function applyCloudSafeOptions(baseOptions = {}) {
  const cloud = isCloudEnvironment();
  const baseArgs = Array.isArray(baseOptions.args) ? [...baseOptions.args] : [];

  if (!cloud) {
    return {
      ...baseOptions,
      args: baseArgs,
    };
  }

  const filteredArgs = baseArgs.filter((arg) => arg !== '--start-maximized');
  for (const requiredArg of ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']) {
    if (!filteredArgs.includes(requiredArg)) {
      filteredArgs.push(requiredArg);
    }
  }

  return {
    ...baseOptions,
    headless: true,
    viewport: baseOptions.viewport === null ? { width: 1366, height: 850 } : baseOptions.viewport,
    args: filteredArgs,
  };
}

/**
 * Resolves launch options for Playwright Chromium, preferring bundled Chromium
 * if installed, and falling back to system Chrome or Edge channels on Windows/macOS.
 */
function resolveLaunchOptions(baseOptions = {}) {
  const safeOptions = applyCloudSafeOptions(baseOptions);
  const bundledPath = chromium.executablePath();
  if (bundledPath && fs.existsSync(bundledPath)) {
    return [safeOptions];
  }
  return [
    { ...safeOptions, channel: 'chrome' },
    { ...safeOptions, channel: 'msedge' },
    safeOptions,
  ];
}

/**
 * Launches a headless or headed Chromium browser using bundled binary or system channel fallback.
 */
export async function launchChromium(options = {}) {
  const candidates = resolveLaunchOptions(options);
  let lastError;
  for (const opts of candidates) {
    try {
      return await chromium.launch(opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/**
 * Launches a persistent Chromium context using bundled binary or system channel fallback.
 */
export async function launchPersistentChromium(userDataDir, options = {}) {
  const candidates = resolveLaunchOptions(options);
  let lastError;
  for (const opts of candidates) {
    try {
      return await chromium.launchPersistentContext(userDataDir, opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/**
 * Reuses an already-open persistent Chromium context on ./browser-data (or launches one),
 * avoiding userDataDir lock collisions between scraping and application autofill.
 */
export async function getPersistentChromiumContext(options = {}) {
  const userDataDir = path.resolve(process.cwd(), 'browser-data');
  await fsp.mkdir(userDataDir, { recursive: true });

  if (activePersistentContext) {
    try {
      activePersistentContext.pages();
      return activePersistentContext;
    } catch {
      activePersistentContext = null;
    }
  }

  const context = await launchPersistentChromium(userDataDir, {
    headless: isCloudEnvironment(),
    viewport: isCloudEnvironment() ? { width: 1366, height: 850 } : null,
    args: isCloudEnvironment() ? [] : ['--start-maximized'],
    ...options,
  });

  activePersistentContext = context;
  context.on('close', () => {
    if (activePersistentContext === context) {
      activePersistentContext = null;
    }
  });

  return context;
}
