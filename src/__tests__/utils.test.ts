import { sanitise, isCaptchaPage, randomInt, randomUserAgent, sleep } from '../utils';

describe('sanitise()', () => {
  it('returns N/A for null values', () => {
    expect(sanitise(null)).toBe('N/A');
    expect(sanitise(undefined)).toBe('N/A');
    expect(sanitise('')).toBe('N/A');
  });

  it('trims leading/trailing whitespace', () => {
    expect(sanitise('  hello  ')).toBe('hello');
  });

  it('collapses internal whitespace', () => {
    expect(sanitise('foo   bar  baz')).toBe('foo bar baz');
  });

  it('handles a normal string unchanged', () => {
    expect(sanitise('Product Title')).toBe('Product Title');
  });
});

describe('isCaptchaPage()', () => {
  it('detects Amazon validateCaptcha URL signal in HTML', () => {
    expect(isCaptchaPage('<html>action="/errors/validateCaptcha"</html>')).toBe(true);
  });

  it('detects "Robot Check" title tag in HTML', () => {
    expect(isCaptchaPage('<title>Robot Check</title><body>Enter the characters</body>')).toBe(true);
  });

  it('detects "unusual traffic from your" phrase', () => {
    expect(isCaptchaPage('We noticed unusual traffic from your network')).toBe(true);
  });

  it('returns false for a normal product page (no false positives on "robot")', () => {
    // The word "robot" appears in Amazon scripts on every page – must NOT trigger
    expect(isCaptchaPage('<script>robotEnabled = true;</script><h1>Product Title</h1>')).toBe(false);
  });
});

describe('randomInt()', () => {
  it('returns a value within [min, max]', () => {
    for (let i = 0; i < 100; i++) {
      const val = randomInt(5, 10);
      expect(val).toBeGreaterThanOrEqual(5);
      expect(val).toBeLessThanOrEqual(10);
    }
  });

  it('returns min when min === max', () => {
    expect(randomInt(7, 7)).toBe(7);
  });
});

describe('randomUserAgent()', () => {
  it('returns a non-empty string', () => {
    const ua = randomUserAgent();
    expect(typeof ua).toBe('string');
    expect(ua.length).toBeGreaterThan(0);
  });

  it('contains Mozilla', () => {
    const ua = randomUserAgent();
    expect(ua).toMatch(/Mozilla/);
  });
});

describe('sleep()', () => {
  it('resolves after approximately the given delay', async () => {
    const start = Date.now();
    await sleep(100);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(90);
  });
});
