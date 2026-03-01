import { BrowserContext, Page } from 'playwright';
import { ProductData, ScrapeResult } from './types';
import { logInfo, logError, logWarn } from './logger';
import { sanitise, sleep, randomInt, simulateHumanBehavior, handleCaptchaWait, isBlockedPage } from './utils';

const BASE_URL = 'https://www.amazon.com/dp/';

/**
 * Attempts to extract text from the first matching selector.
 * Returns null when none of the selectors match.
 */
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

/**
 * Scrapes a single Amazon product page.
 * @param captchaPauseMs  ms to wait for manual CAPTCHA solve; 0 = skip immediately
 */
export async function scrapeAmazon(
  context: BrowserContext,
  sku: string,
  captchaPauseMs = 0
): Promise<ScrapeResult> {
  const url = `${BASE_URL}${sku}`;
  const ctx = `Amazon:${sku}`;
  let page: Page | null = null;

  try {
    page = await context.newPage();

    // Realistic headers for Amazon
    await page.setExtraHTTPHeaders({
      'Referer': 'https://www.google.com/',
      'sec-ch-ua': '"Chromium";v="121", "Not A(Brand";v="99"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
    });

    // Block only font and media resources; leave images so the server fingerprint matches a real visit
    await page.route('**/*', (route) => {
      const resourceType = route.request().resourceType();
      if (['media', 'font'].includes(resourceType)) {
        route.abort();
      } else {
        route.continue();
      }
    });

    logInfo(ctx, `Navigating to ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });

    // Simulate human interaction before checking page content
    await simulateHumanBehavior(page);
    await sleep(randomInt(800, 1500));

    // Check for CAPTCHA – if in visible mode, pause and let the user solve it
    if (await isBlockedPage(page)) {
      logWarn(ctx, 'CAPTCHA or bot-detection page encountered.');
      const resolved = await handleCaptchaWait(page, ctx, captchaPauseMs);
      if (!resolved) return { success: false, error: 'CAPTCHA encountered' };
      // CAPTCHA solved – wait for the product page to fully settle before extracting
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await sleep(2000);
    }

    // Check for product-not-found page
    const title404 = await page.title().catch(() => '');
    if (/Page Not Found|404|Sorry/i.test(title404)) {
      logWarn(ctx, `Product not found (page title: "${title404}")`);
      return { success: false, error: 'Product not found' };
    }

    // ── Title ─────────────────────────────────────────────────────────────
    const title = sanitise(
      await trySelector(page, [
        '#productTitle',
        '#title span',
        'h1.a-size-large',
      ])
    );

    // ── Price ─────────────────────────────────────────────────────────────
    const price = sanitise(
      await trySelector(page, [
        '.a-price .a-offscreen',
        '#priceblock_ourprice',
        '#priceblock_dealprice',
        '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen',
        '.apexPriceToPay .a-offscreen',
        '#apex_desktop .a-price .a-offscreen',
        '.reinventPricePriceToPayMargin .a-offscreen',
      ])
    );

    // ── Description ───────────────────────────────────────────────────────
    // Prefer bullet points, fall back to full description block
    let description = sanitise(
      await trySelector(page, [
        '#feature-bullets .a-list-item',
        '#productDescription p',
        '#bookDescription_feature_div .a-expander-content',
        '#aplus_feature_div .a-section',
      ])
    );

    // If feature bullets gave us only the first bullet, get all of them
    if (description === 'N/A') {
      try {
        const bullets = await page.$$eval(
          '#feature-bullets .a-list-item',
          (els) =>
            els
              .map((e) => e.textContent?.trim() ?? '')
              .filter(Boolean)
              .join(' | ')
        );
        if (bullets) description = sanitise(bullets);
      } catch {
        // ignore
      }
    }

    // ── Reviews & Rating ──────────────────────────────────────────────────
    const numberOfReviews = sanitise(
      await trySelector(page, [
        '#acrCustomerReviewText',
        '#ratings-count',
        'span[data-hook="total-review-count"]',
      ])
    );

    const rating = sanitise(
      await trySelector(page, [
        '#acrPopover .a-declarative .a-size-base.a-color-base',
        'span[data-hook="rating-out-of-text"]',
        '#averageCustomerReviews .a-size-base.a-color-base',
        'i.a-icon-star span.a-icon-alt',
      ])
    );

    const data: ProductData = {
      SKU: sku,
      Source: 'Amazon',
      Title: title,
      Description: description,
      Price: price,
      NumberOfReviews: numberOfReviews,
      Rating: rating,
    };

    logInfo(ctx, `Scraped successfully – Title: "${title}", Price: ${price}`);
    return { success: true, data };
  } catch (err) {
    logError(ctx, `Failed to scrape ${url}`, err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (page) {
      try { await page.close(); } catch { /* ignore */ }
    }
  }
}
