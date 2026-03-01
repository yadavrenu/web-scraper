import { logWarn } from './logger';
import type { Page } from 'playwright';

/**
 * Sleeps for the given number of milliseconds.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retries an async function up to `maxRetries` times with exponential back-off.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  context: string,
  maxRetries = 3,
  baseDelayMs = 2000
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      logWarn(context, `Attempt ${attempt}/${maxRetries} failed. Retrying in ${delay}ms…`);
      await sleep(delay);
    }
  }

  throw lastError;
}

/**
 * Returns a random integer between min and max (inclusive).
 */
export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Returns a random user-agent string to help avoid bot detection.
 */
export function randomUserAgent(): string {
  const agents = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Gecko/20100101 Firefox/122.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  ];
  return agents[randomInt(0, agents.length - 1)];
}

/**
 * Sanitises a string for safe CSV storage: trims whitespace and collapses
 * internal newlines / excessive spaces.
 */
export function sanitise(value: string | null | undefined): string {
  if (!value) return 'N/A';
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Returns a human-readable reason string if the page is a CAPTCHA/block page,
 * or an empty string if it appears to be a normal page.
 */
export async function blockReason(page: Page): Promise<string> {
  const url = page.url();
  const urlPatterns: [RegExp, string][] = [
    [/validateCaptcha/i, 'URL contains validateCaptcha'],
    [/\/captcha/i,       'URL contains /captcha'],
    [/\/blocked/i,       'URL contains /blocked'],
    [/\/sorry\//i,       'URL contains /sorry/'],
    [/\/errors\//i,      'URL contains /errors/'],
  ];
  for (const [p, reason] of urlPatterns) {
    if (p.test(url)) return reason;
  }

  const title = await page.title().catch(() => '');
  const titlePatterns: [RegExp, string][] = [
    [/robot check/i,       'Title: Robot Check'],
    [/captcha/i,           'Title contains captcha'],
    [/access denied/i,     'Title: Access Denied'],
    [/are you a robot/i,   'Title: Are you a robot'],
    [/just a moment/i,     'Title: Just a moment (Cloudflare)'],
    [/attention required/i,'Title: Attention Required'],
    [/robot or human/i,    'Title: Robot or Human'],
  ];
  for (const [p, reason] of titlePatterns) {
    if (p.test(title)) return reason;
  }

  const bodyText = await page
    .evaluate('document.body?.innerText ?? ""')
    .catch(() => '') as string;
  const bodyPatterns: [RegExp, string][] = [
    [/verify you.?re not a bot/i, 'Body: verify you\'re not a bot'],
    [/are you a human/i,          'Body: are you a human'],
    [/unusual traffic from your/i,'Body: unusual traffic'],
    [/please enable cookies/i,    'Body: please enable cookies'],
  ];
  for (const [p, reason] of bodyPatterns) {
    if (p.test(bodyText)) return reason;
  }

  return '';
}

/**
 * Checks whether a page is blocked by a CAPTCHA or bot-detection wall.
 *
 * Uses page title and URL as the primary signal — much more reliable than
 * scanning raw HTML which contains the word "robot" in normal scripts.
 * Falls back to visible body text only if title/URL give no signal.
 */
export async function isBlockedPage(page: Page): Promise<boolean> {
  // Primary: URL patterns that only appear on actual CAPTCHA/block pages
  const url = page.url();
  const urlPatterns = [
    /validateCaptcha/i,
    /\/captcha/i,
    /\/blocked/i,
    /\/sorry\//i,
    /\/errors\//i,
  ];
  if (urlPatterns.some((p) => p.test(url))) return true;

  // Secondary: page title (fast, no HTML parsing needed)
  const title = await page.title().catch(() => '');
  const titlePatterns = [
    /robot check/i,
    /captcha/i,
    /access denied/i,
    /are you a robot/i,
    /just a moment/i,   // Cloudflare
    /attention required/i,
    /robot or human/i,  // Walmart-specific
  ];
  if (titlePatterns.some((p) => p.test(title))) return true;

  // Fallback: only check the visible <body> text, not scripts/styles
  const bodyText = await page
    .evaluate('document.body?.innerText ?? ""')
    .catch(() => '') as string;
  const bodyPatterns = [
    /verify you.?re not a bot/i,
    /are you a human/i,
    /unusual traffic from your/i,
    /please enable cookies/i,
  ];
  return bodyPatterns.some((p) => p.test(bodyText));
}

/**
 * @deprecated Use isBlockedPage(page) instead.
 * Left for unit-test compatibility.
 */
export function isCaptchaPage(htmlContent: string): boolean {
  // Only the URL/title-independent signals that are safe on raw HTML
  return (
    /validateCaptcha/i.test(htmlContent) ||
    />Robot Check</i.test(htmlContent) ||
    /verify you.?re not a bot/i.test(htmlContent) ||
    /are you a human\?/i.test(htmlContent) ||
    /unusual traffic from your/i.test(htmlContent)
  );
}

/**
 * When a CAPTCHA is detected, optionally wait for the user to solve it manually.
 *
 * @param page         The Playwright page that hit the CAPTCHA.
 * @param ctx          Log context label.
 * @param pauseMs      How long to wait for a manual solve (0 = skip immediately).
 * @returns            true if the page is now clear of CAPTCHA, false if still blocked.
 */
export async function handleCaptchaWait(
  page: Page,
  ctx: string,
  pauseMs: number
): Promise<boolean> {
  const reason = await blockReason(page);
  if (!reason) return true; // page is clear — no CAPTCHA

  if (pauseMs <= 0) return false; // headless mode – nothing we can do

  // Bring the browser window into focus so the user can see it immediately
  try { await page.bringToFront(); } catch { /* non-fatal */ }

  const currentUrl   = page.url();
  const currentTitle = await page.title().catch(() => '(unknown)');

  const border = '='.repeat(70);
  console.log(`\n${border}`);
  console.log(`  CAPTCHA / BOT-CHECK DETECTED  [${ctx}]`);
  console.log(`  Reason  : ${reason}`);
  console.log(`  URL     : ${currentUrl}`);
  console.log(`  Title   : ${currentTitle}`);
  console.log(`  → The browser window has been brought to the front.`);
  console.log(`  → Please solve the challenge. You have ${Math.round(pauseMs / 1000)}s.`);
  console.log(`${border}\n`);

  const pollMs = 3_000;
  const deadline = Date.now() + pauseMs;

  while (Date.now() < deadline) {
    await sleep(pollMs);
    if (!(await isBlockedPage(page))) {
      console.log(`\n[${ctx}] CAPTCHA resolved – continuing.\n`);
      return true;
    }
  }

  console.log(`\n[${ctx}] CAPTCHA wait timed out. Skipping this SKU.\n`);
  return false;
}

/**
 * Simulates realistic human mouse movement + brief pauses on the given page.
 * Call this after navigation to make the session harder to fingerprint as a bot.
 */
export async function simulateHumanBehavior(page: Page): Promise<void> {
  const viewport = page.viewportSize() ?? { width: 1366, height: 768 };
  const numMoves = randomInt(3, 6);
  for (let i = 0; i < numMoves; i++) {
    const x = randomInt(80, viewport.width - 80);
    const y = randomInt(80, viewport.height - 80);
    // steps spreads the move across multiple intermediate points (looks like real cursor path)
    await page.mouse.move(x, y, { steps: randomInt(8, 20) });
    await sleep(randomInt(80, 250));
  }
  // Simulate a small scroll
  const scrollAmount = randomInt(100, 400);
  await page.evaluate(`window.scrollBy(0, ${scrollAmount})`);
  await sleep(randomInt(400, 900));
  // Occasionally scroll back up a little
  if (Math.random() > 0.5) {
    const scrollBack = randomInt(20, 80);
    await page.evaluate(`window.scrollBy(0, -${scrollBack})`);
    await sleep(randomInt(200, 500));
  }
}
