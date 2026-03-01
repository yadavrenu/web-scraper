// playwright-extra adds `.use()` on top of Playwright's BrowserType.
// Using require avoids TypeScript declaration conflicts between the two packages.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const chromiumExtra = require('playwright-extra').chromium;
// eslint-disable-next-line @typescript-eslint/no-require-imports
chromiumExtra.use(require('puppeteer-extra-plugin-stealth')());

import { BrowserContext } from 'playwright';
import * as path from 'node:path';
import * as fs from 'node:fs';
import pLimit from 'p-limit';

import { SKUEntry, SKUFile, ProductData, ScraperOptions } from './types';
import { logInfo, logError, logWarn, initLogger } from './logger';
import { writeProductsToCsv, initCsv } from './csvWriter';
import { scrapeAmazon } from './amazonScraper';
import { scrapeWalmart } from './walmartScraper';
import { withRetry, randomUserAgent, sleep, randomInt } from './utils';

// Load SKUs from JSON
const skusPath = path.resolve(process.cwd(), 'skus.json');
const skuFile: SKUFile = require(skusPath);

// ─── Default options ────────────────────────────────────────────────────────
const DEFAULT_OPTIONS: Required<ScraperOptions> = {
  maxRetries: 3,
  retryDelayMs: 2000,
  concurrency: 1,       // keep at 1 – two simultaneous sessions from the same IP doubles detection risk
  // Default to visible browser – headless browsers are the #1 cause of bot detection.
  // Set env var HEADLESS=true for CI/server environments.
  headless: process.env.HEADLESS === 'true',
  timeoutMs: 30_000,
  // When a CAPTCHA is detected in visible mode, wait up to 5 minutes for the user to solve it.
  // Walmart's Arkose/FunCaptcha challenges can take time to notice + complete.
  captchaPauseMs: process.env.HEADLESS === 'true' ? 0 : 300_000,
};

// Persistent browser profile directory – cookies/localStorage survive between runs
const PROFILE_DIR = path.resolve(process.cwd(), '.browser-profile');

// ─── Browser context factory ─────────────────────────────────────────────────
async function createBrowserContext(
  opts: Required<ScraperOptions>
): Promise<{ context: BrowserContext; close: () => Promise<void> }> {
  if (!fs.existsSync(PROFILE_DIR)) fs.mkdirSync(PROFILE_DIR, { recursive: true });

  // Random viewport so every run looks like a slightly different device
  const viewport = {
    width:  randomInt(1280, 1440),
    height: randomInt(768,  900),
  };

  const context: BrowserContext = await chromiumExtra.launchPersistentContext(PROFILE_DIR, {
    headless: opts.headless,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--disable-infobars',
      '--window-size=' + viewport.width + ',' + viewport.height,
    ],
    userAgent: randomUserAgent(),
    viewport,
    locale: 'en-US',
    timezoneId: 'America/New_York',
    extraHTTPHeaders: {
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
    },
    javaScriptEnabled: true,
  });

  // Extra patches on top of what the stealth plugin already applies
  await context.addInitScript(`
    // Ensure no Playwright globals leak into the page
    try { delete window.__playwright; } catch(e){}
    try { delete window.__pwInitScripts; } catch(e){}
    // Ensure chrome object looks complete
    if (!window.chrome) {
      window.chrome = { runtime: {}, loadTimes: function(){}, csi: function(){}, app: {} };
    }
    // Override hardwareConcurrency / deviceMemory to typical desktop values
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
    try { Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 }); } catch(e){}
  `);

  return {
    context,
    close: async () => {
      try { await context.close(); } catch { /* ignore */ }
    },
  };
}

/** Errors that should never be retried – retrying won't help. */
const NON_RETRIABLE_ERRORS = new Set(['Product not found', 'CAPTCHA encountered']);

// ─── Process a single SKU entry ──────────────────────────────────────────────
async function processSku(
  entry: SKUEntry,
  context: BrowserContext,
  opts: Required<ScraperOptions>
): Promise<ProductData | null> {
  const label = `${entry.Type}:${entry.SKU}`;

  const placeholder: ProductData = {
    SKU: entry.SKU,
    Source: entry.Type,
    Title: 'N/A',
    Description: 'N/A',
    Price: 'N/A',
    NumberOfReviews: 'N/A',
    Rating: 'N/A',
  };

  try {
    const result = await withRetry(
      async () => {
        const res =
          entry.Type === 'Amazon'
            ? await scrapeAmazon(context, entry.SKU, opts.captchaPauseMs)
            : await scrapeWalmart(context, entry.SKU, opts.captchaPauseMs);

        if (!res.success) {
          if (NON_RETRIABLE_ERRORS.has(res.error ?? '')) {
            logWarn(label, `Non-retriable result: ${res.error} – skipping retries.`);
            return res; // return without throwing so withRetry stops immediately
          }
          throw new Error(res.error ?? 'Unknown scrape error');
        }
        return res;
      },
      label,
      opts.maxRetries,
      opts.retryDelayMs
    );

    if (result.success && result.data) {
      return result.data;
    }

    // Non-retriable failure (product not found / CAPTCHA) – write placeholder
    logError(label, `Skipping SKU – ${result.error ?? 'unknown reason'}. Writing placeholder row.`);
    return placeholder;
  } catch (err) {
    // All retries exhausted or unexpected error – never let one SKU crash the run
    logError(label, 'All attempts failed. Writing placeholder row.', err);
    return placeholder;
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  const opts = { ...DEFAULT_OPTIONS };

  initLogger();
  initCsv();

  logInfo('Main', `Starting scraper for ${skuFile.skus.length} SKU(s)…`);

  const { context, close } = await createBrowserContext(opts);

  try {
    const limit = pLimit(opts.concurrency);
    const results: ProductData[] = [];

    const tasks = skuFile.skus.map((entry) =>
      limit(async () => {
        // Stagger task starts to reduce simultaneous requests
        await sleep(randomInt(500, 1500));
        const data = await processSku(entry, context, opts);
        if (data) {
          results.push(data);
          // Write incrementally so data is never lost if the process crashes
          await writeProductsToCsv([data], true);
        }
      })
    );

    await Promise.all(tasks);

    logInfo('Main', `Scraping complete. ${results.length} record(s) written to product_data.csv`);
  } finally {
    await close();
  }
}

main().catch((err) => {
  logError('Main', 'Unhandled top-level error', err);
  process.exit(1);
});
