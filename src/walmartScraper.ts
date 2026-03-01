import { BrowserContext, Page } from 'playwright';
import { ProductData, ScrapeResult } from './types';
import { logInfo, logError, logWarn } from './logger';
import { sanitise, sleep, randomInt, simulateHumanBehavior, isBlockedPage, blockReason } from './utils';

const BASE_URL = 'https://www.walmart.com/ip/';

// ─── Selector helpers ─────────────────────────────────────────────────────────

async function trySelector(page: Page, selectors: string[]): Promise<string | null> {
  for (const sel of selectors) {
    try {
      const el = await page.$(sel);
      if (el) {
        const text = await el.textContent();
        if (text?.trim()) return text.trim();
      }
    } catch {
      // try next selector
    }
  }
  return null;
}

async function tryAttribute(
  page: Page,
  selectors: string[],
  attr: string
): Promise<string | null> {
  for (const sel of selectors) {
    try {
      const el = await page.$(sel);
      if (el) {
        const val = await el.getAttribute(attr);
        if (val?.trim()) return val.trim();
      }
    } catch {
      // try next
    }
  }
  return null;
}

// ─── __NEXT_DATA__ extraction ─────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function dig(obj: any, ...keys: string[]): any {
  return keys.reduce((cur, k) => (cur != null && typeof cur === 'object' ? cur[k] : undefined), obj);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getNextDataProduct(page: Page): Promise<any | null> {
  try {
    const json = await page.evaluate(
      'JSON.parse(document.getElementById("__NEXT_DATA__")?.textContent ?? "null")'
    );
    if (!json) return null;
    return (
      dig(json, 'props', 'pageProps', 'initialData', 'data', 'product') ??
      dig(json, 'props', 'pageProps', 'initialData', 'data', 'idmlMap') ??
      null
    );
  } catch {
    return null;
  }
}

// ─── Field extractors ─────────────────────────────────────────────────────────

async function extractPrice(page: Page): Promise<string> {
  const product = await getNextDataProduct(page);
  if (product) {
    const fromJson =
      dig(product, 'priceInfo', 'currentPrice', 'priceDisplay') ??
      dig(product, 'priceInfo', 'currentPrice', 'price') ??
      dig(product, 'price', 'currentPrice', 'priceDisplay') ??
      dig(product, 'priceInfo', 'wasPrice', 'priceDisplay');
    if (fromJson) return sanitise(String(fromJson));
  }

  const attrVal = await tryAttribute(page, ['[itemprop="price"]'], 'content');
  if (attrVal) return sanitise(attrVal);

  const bodyText = await page.evaluate('document.body.innerText') as string;
  const m = bodyText.match(/current price(?:\s+is)?\s+(?:Now\s+)?(\$[\d,]+(?:\.\d{2})?)/i);
  if (m) return sanitise(m[1]);

  return 'N/A';
}

async function extractDescription(page: Page): Promise<string> {
  const product = await getNextDataProduct(page);
  if (product) {
    const fromJson =
      dig(product, 'shortDescription') ??
      dig(product, 'longDescription') ??
      dig(product, 'description');
    if (fromJson && typeof fromJson === 'string' && fromJson.trim()) {
      return sanitise(fromJson.replace(/<[^>]+>/g, ' '));
    }
  }

  const sel = await trySelector(page, [
    '[data-testid="product-description-content"] p',
    '[data-automation-id="product-description"] p',
    '[data-testid="product-description"] li',
    '.about-desc',
    '.product-short-description',
    '#product-overview-section p',
    '[itemprop="description"]',
  ]);
  if (sel) return sanitise(sel);

  try {
    const bullets = await page.$$eval(
      '[data-testid="product-description-content"] li, [data-automation-id="product-description"] li',
      (els: { textContent?: string | null }[]) => els.map(e => e.textContent?.trim() ?? '').filter(Boolean).join(' | ')
    );
    if (bullets) return sanitise(bullets);
  } catch { /* ignore */ }

  return 'N/A';
}

async function extractReviewsAndRating(
  page: Page
): Promise<{ numberOfReviews: string; rating: string }> {
  const product = await getNextDataProduct(page);
  if (product) {
    const ratingVal =
      dig(product, 'averageRating') ??
      dig(product, 'rating', 'averageRating') ??
      dig(product, 'reviewStatistics', 'averageOverallRating');
    const reviewVal =
      dig(product, 'numberOfReviews') ??
      dig(product, 'rating', 'numberOfReviews') ??
      dig(product, 'reviewStatistics', 'totalReviewCount');
    if (ratingVal != null || reviewVal != null) {
      return {
        rating: ratingVal != null ? sanitise(String(ratingVal) + ' out of 5') : 'N/A',
        numberOfReviews: reviewVal != null ? sanitise(String(reviewVal) + ' reviews') : 'N/A',
      };
    }
  }

  const bodyText = await page.evaluate('document.body.innerText') as string;
  const ratingMatch = bodyText.match(/(\d+(?:\.\d+)?)\s+out of\s+5\s+stars?/i);
  const reviewMatch = bodyText.match(/([\d,\.]+[KkMm]?)\s+(?:ratings?|reviews?)/i);

  return {
    rating: ratingMatch ? sanitise(ratingMatch[0]) : 'N/A',
    numberOfReviews: reviewMatch ? sanitise(reviewMatch[0]) : 'N/A',
  };
}

// ─── Page configuration ───────────────────────────────────────────────────────

/**
 * FIX 1: Don't hardcode sec-ch-ua — read the real UA from the browser and derive
 * the correct client hint dynamically. A mismatch between the actual Chromium
 * version and the hardcoded hint is an immediate bot-detection signal.
 */
async function configureWalmartPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();

  // Derive the real Chromium major version from the UA string so that
  // sec-ch-ua matches exactly what the browser would send natively.
  const ua: string = await page.evaluate('navigator.userAgent');
  const chromeMajor = ua.match(/Chrome\/(\d+)/)?.[1] ?? '121';
  const secChUa = `"Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}", "Not A(Brand";v="99"`;

  await page.setExtraHTTPHeaders({
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://www.google.com/',
    'sec-ch-ua': secChUa,
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
  });

  // Block only media and fonts — images are sometimes used by Walmart's bot
  // detection scripts (pixel beacons), so leave them alone.
  await page.route('**/*', (route) => {
    const rt = route.request().resourceType();
    if (['media', 'font'].includes(rt)) route.abort();
    else route.continue();
  });

  return page;
}

// ─── Warm-up ──────────────────────────────────────────────────────────────────

async function warmUpWalmartHome(page: Page, ctx: string): Promise<void> {
  logInfo(ctx, 'Loading walmart.com homepage to establish session…');
  try {
    // FIX 2: Use page.goto() for the FIRST load (no prior page context exists),
    // then rely on softNavigate for all subsequent navigations to keep referrer
    // set to walmart.com.
    await page.goto('https://www.walmart.com', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // FIX 3: Wait for full hydration, not just domcontentloaded, before
    // simulating behaviour. This prevents mouse events landing on ghost elements
    // that Walmart's bot scripts flag.
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await simulateHumanBehavior(page);
    await sleep(randomInt(2500, 4500));
  } catch {
    logWarn(ctx, 'Homepage load failed – proceeding anyway.');
  }
}

// ─── Navigation helpers ───────────────────────────────────────────────────────

async function waitForProductHeading(page: Page, ctx: string): Promise<void> {
  try {
    await page.waitForSelector(
      'h1[itemprop="name"], h1.prod-ProductTitle, [data-automation-id="product-title"]',
      { timeout: 12_000 }
    );
  } catch {
    logWarn(ctx, 'Product heading did not appear – page may still be loading.');
  }
}

/**
 * FIX 4: Rewritten softNavigate.
 *
 * The old version had a race condition where waitForNavigation could resolve
 * before the target page was stable, because the Promise.all resolved as soon
 * as EITHER promise settled. The new version:
 *   a) Navigates via window.location.href (preserves walmart.com referrer).
 *   b) Awaits the resulting navigation event with a generous timeout.
 *   c) Then awaits networkidle so React hydration has finished before we
 *      proceed — critical for preventing false-positive bot signals from
 *      Walmart's in-page scripts.
 */
async function softNavigate(page: Page, targetUrl: string, timeout = 35_000): Promise<void> {
  await Promise.all([
    // Wait for the navigation the href assignment will trigger.
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout }).catch(() => {}),
    // Assign href — the execution context is destroyed immediately on navigation,
    // so the evaluate promise rejects; that is expected and harmless.
    page.evaluate((url: string) => { (globalThis as any).location.href = url; }, targetUrl).catch(() => {}),
  ]);

  // FIX 3 (continued): Wait for full hydration after every navigation.
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await sleep(randomInt(500, 1000));
}

type NavigationStatus = 'ready' | 'retry' | 'captcha' | 'notFound';

/**
 * Decodes the destination URL embedded in Walmart's /blocked?url=<base64> page.
 * Returns null when the param is absent or cannot be decoded.
 */
function decodeBlockedDestination(blockedUrl: string): string | null {
  try {
    const u = new URL(blockedUrl);
    const encoded = u.searchParams.get('url');
    if (!encoded) return null;
    // The param is base64-encoded. Walmart uses standard base64 with possible
    // URL-safe substitutions (+→- /→_). Normalize before decoding.
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8');
    // decoded should be a path like /ip/123456 or a full URL
    if (decoded.startsWith('/') || decoded.startsWith('http')) return decoded;
    return null;
  } catch {
    return null;
  }
}

/**
 * Waits for the CAPTCHA/bot-check challenge to be solved by the user.
 *
 * Strategy:
 *  1. Poll isBlockedPage() every 2s. If it returns false, the challenge is done.
 *  2. Also watch page.url() — Walmart sometimes redirects away from /blocked
 *     before the DOM fully updates.
 *
 * Returns true when the challenge is cleared, false on timeout.
 */
async function waitForCaptchaSolve(
  page: Page,
  captchaPauseMs: number,
  ctx: string
): Promise<boolean> {
  const pollMs = 2_000;
  const deadline = Date.now() + captchaPauseMs;

  while (Date.now() < deadline) {
    await sleep(pollMs);

    const currentUrl = page.url();
    const stillBlocked = await isBlockedPage(page);

    // Challenge cleared when:
    //  a) isBlockedPage() returns false AND we're no longer on /blocked, OR
    //  b) Walmart has already redirected us to the product page
    if (!stillBlocked && !currentUrl.includes('/blocked')) {
      logInfo(ctx, `Challenge cleared. Current URL: ${currentUrl}`);
      return true;
    }

    if (currentUrl.includes('/ip/')) {
      logInfo(ctx, `Walmart auto-redirected to product during solve: ${currentUrl}`);
      return true;
    }
  }

  return false;
}

async function navigateAndValidatePage(
  page: Page,
  url: string,
  sku: string,
  ctx: string,
  attempt: number,
  maxAttempts: number,
  captchaPauseMs: number
): Promise<NavigationStatus> {
  logInfo(ctx, `Navigation attempt ${attempt}/${maxAttempts} → ${url}`);
  await softNavigate(page, url);
  await simulateHumanBehavior(page);
  await sleep(randomInt(800, 1500));

  // Maximum number of CAPTCHA challenges we'll handle per navigation attempt.
  // Each solve attempt costs one pass. After MAX_SOLVE_ATTEMPTS we give up.
  const MAX_SOLVE_ATTEMPTS = 3;
  let solveAttempts = 0;

  while (true) {
    const currentUrl = page.url();
    const captchaActive = await isBlockedPage(page);
    const onProductPage = currentUrl.includes('/ip/');

    // ── Success ──────────────────────────────────────────────────────────────
    if (!captchaActive && onProductPage) break;

    // ── Guard against infinite loops ─────────────────────────────────────────
    if (solveAttempts >= MAX_SOLVE_ATTEMPTS) {
      logWarn(ctx, `Exceeded ${MAX_SOLVE_ATTEMPTS} CAPTCHA solve attempts. Aborting.`);
      return 'captcha';
    }

    // ── CAPTCHA / bot-check page ──────────────────────────────────────────────
    if (captchaActive) {
      if (captchaPauseMs <= 0) return 'captcha';

      solveAttempts++;

      try { await page.bringToFront(); } catch { /* non-fatal */ }

      const reason = await blockReason(page);
      const blockedUrl = currentUrl;

      // Decode the destination so we can navigate there directly after the solve,
      // instead of relying on Walmart's unreliable auto-redirect.
      const destination = decodeBlockedDestination(blockedUrl);
      logWarn(ctx, `Bot-check (solve attempt ${solveAttempts}/${MAX_SOLVE_ATTEMPTS}). Reason: ${reason || 'unknown'}. Destination: ${destination ?? 'unknown'}`);

      const border = '='.repeat(70);
      console.log(`\n${border}`);
      console.log(`  CAPTCHA / BOT-CHECK  [${ctx}]  (attempt ${solveAttempts}/${MAX_SOLVE_ATTEMPTS})`);
      console.log(`  Reason      : ${reason || 'unknown'}`);
      console.log(`  Blocked URL : ${blockedUrl}`);
      console.log(`  Destination : ${destination ?? '(could not decode — will navigate to product URL)'}`);
      console.log(``);
      console.log(`  ➜  Solve the challenge in the browser window.`);
      console.log(`  ➜  Do NOT navigate away manually.`);
      console.log(`  Waiting up to ${Math.round(captchaPauseMs / 1000)}s…`);
      console.log(`${border}\n`);

      const solved = await waitForCaptchaSolve(page, captchaPauseMs, ctx);

      if (!solved) {
        console.log(`\n[${ctx}] Timed out waiting for CAPTCHA solve.\n`);
        return 'captcha';
      }

      // ── Post-solve navigation ─────────────────────────────────────────────
      // CRITICAL: Do NOT navigate directly to the product URL after a solve.
      // Walmart's bot detection re-blocks direct /ip/ hits even with valid
      // CAPTCHA cookies, because the session needs to be "warmed" through
      // organic internal navigation first.
      //
      // Strategy: homepage → search results page → product page.
      // This mimics exactly how a real user arrives at a product and causes
      // Walmart's risk scoring to assign a low-threat score to our session.
      //
      // We also wait 4s before the first hop so any session tokens Walmart
      // writes asynchronously after the challenge handshake are fully committed
      // to the cookie jar before we fire any navigation.
      await sleep(4_000);

      logInfo(ctx, 'Post-solve: navigating to homepage first…');
      await softNavigate(page, 'https://www.walmart.com');
      await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => {});
      await simulateHumanBehavior(page);
      await sleep(randomInt(2_000, 3_500));

      // Extract a search term from the product URL or fall back to a generic term.
      // Using the SKU as a search term is intentional — it's the most direct
      // route to the product that still looks like an organic search flow.
      const searchTerm = encodeURIComponent(sku);
      const searchUrl = `https://www.walmart.com/search?q=${searchTerm}`;
      logInfo(ctx, `Post-solve: navigating to search results (${searchUrl})…`);
      await softNavigate(page, searchUrl);
      await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => {});
      await simulateHumanBehavior(page);
      await sleep(randomInt(1_500, 2_500));

      logInfo(ctx, `Post-solve: navigating to product page (${url})…`);
      await softNavigate(page, url);
      await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => {});
      await sleep(randomInt(800, 1200));

      // Loop back to re-check — if another CAPTCHA appears, we handle it in the
      // next iteration (solveAttempts will increment again).
      continue;
    }

    // ── Not on a product page and not on a CAPTCHA page ───────────────────────
    // Silent redirect to homepage or search results. Navigate directly.
    logWarn(ctx, `Not on product page and no CAPTCHA detected. URL: ${currentUrl} — navigating to product.`);
    await softNavigate(page, url);
    await simulateHumanBehavior(page);
    await sleep(randomInt(800, 1500));
  }

  // ── 404 / not-found check ─────────────────────────────────────────────────
  const pageTitle = await page.title().catch(() => '');
  if (/Page Not Found|404|not found/i.test(pageTitle)) {
    logWarn(ctx, `Product not found (page title: "${pageTitle}")`);
    return 'notFound';
  }

  await waitForProductHeading(page, ctx);
  return 'ready';
}

// ─── Data extraction ──────────────────────────────────────────────────────────

async function extractProductData(page: Page, sku: string): Promise<ProductData> {
  const ctx = `Walmart:${sku}`;
  const title = sanitise(
    await trySelector(page, [
      'h1[itemprop="name"]',
      'h1.prod-ProductTitle',
      '[data-automation-id="product-title"]',
      'h1',
    ])
  );
  const price = await extractPrice(page);
  const description = await extractDescription(page);
  const { numberOfReviews, rating } = await extractReviewsAndRating(page);

  const allNA = [price, description, numberOfReviews, rating].every(v => v === 'N/A');
  if (allNA) {
    try {
      const nd = await page.evaluate(`
        (() => {
          const el = document.getElementById('__NEXT_DATA__');
          if (!el) return null;
          const root = JSON.parse(el.textContent ?? 'null');
          const product =
            root?.props?.pageProps?.initialData?.data?.product ?? null;
          if (!product) return { raw_top_keys: Object.keys(root?.props?.pageProps?.initialData?.data ?? {}) };
          return {
            product_keys: Object.keys(product),
            priceInfo_keys: product.priceInfo ? Object.keys(product.priceInfo) : 'absent',
            currentPrice: product.priceInfo?.currentPrice ?? 'absent',
            shortDescription_preview: typeof product.shortDescription === 'string'
              ? product.shortDescription.slice(0, 200)
              : String(product.shortDescription ?? 'absent'),
            averageRating: product.averageRating ?? 'absent',
            numberOfReviews: product.numberOfReviews ?? 'absent',
          };
        })()
      `);
      logWarn(ctx, 'All fields N/A – __NEXT_DATA__ diagnostic:\n' + JSON.stringify(nd, null, 2));
    } catch (e) {
      logWarn(ctx, 'All fields N/A and __NEXT_DATA__ diagnostic threw: ' + String(e));
    }
  }

  return {
    SKU: sku,
    Source: 'Walmart',
    Title: title,
    Description: description,
    Price: price,
    NumberOfReviews: numberOfReviews,
    Rating: rating,
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Scrapes a single Walmart product page.
 *
 * IMPORTANT — caller responsibilities:
 *   • Reuse the same BrowserContext across SKUs so CAPTCHA-solved cookies
 *     persist between calls. Never create a new context per SKU.
 *   • Use a persistent context (e.g. launchPersistentContext) so cookies
 *     survive across process restarts if needed.
 *
 * @param captchaPauseMs  ms to wait for manual CAPTCHA solve; 0 = skip immediately
 */
export async function scrapeWalmart(
  context: BrowserContext,
  sku: string,
  captchaPauseMs = 0
): Promise<ScrapeResult> {
  const url = `${BASE_URL}${sku}`;
  const ctx = `Walmart:${sku}`;
  let page: Page | null = null;
  const MAX_NAV_ATTEMPTS = 3;

  try {
    page = await configureWalmartPage(context);
    await warmUpWalmartHome(page, ctx);

    for (let attempt = 1; attempt <= MAX_NAV_ATTEMPTS; attempt++) {
      const status = await navigateAndValidatePage(
        page,
        url,
        sku,
        ctx,
        attempt,
        MAX_NAV_ATTEMPTS,
        captchaPauseMs
      );

      if (status === 'retry') continue;
      if (status === 'captcha') return { success: false, error: 'CAPTCHA encountered' };
      if (status === 'notFound') return { success: false, error: 'Product not found' };

      const data = await extractProductData(page, sku);
      logInfo(ctx, `Scraped successfully – Title: "${data.Title}", Price: ${data.Price}`);
      return { success: true, data };
    }

    return { success: false, error: 'All navigation attempts failed' };
  } catch (err) {
    logError(ctx, `Failed to scrape ${url}`, err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (page) {
      try { await page.close(); } catch { /* ignore */ }
    }
  }
}