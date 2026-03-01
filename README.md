# Amazon & Walmart Product Scraper

A TypeScript + Playwright web scraper that fetches product **price, title, description, reviews, and rating** for a configurable list of SKUs from Amazon and Walmart, then writes the results to `product_data.csv`.

---

## Project Structure

```
/project-root
├── /src
│   ├── scraper.ts          # Entry point – orchestrates all scraping
│   ├── amazonScraper.ts    # Amazon-specific scraping logic
│   ├── walmartScraper.ts   # Walmart-specific scraping logic
│   ├── csvWriter.ts        # CSV output helpers (csv-writer)
│   ├── logger.ts           # Structured logger (stdout + errors.log)
│   ├── utils.ts            # Retry, sleep, user-agent, sanitise helpers
│   ├── types.ts            # Shared TypeScript interfaces
│   └── __tests__/          # Jest unit tests
│       ├── utils.test.ts
│       ├── retry.test.ts
│       └── csvWriter.test.ts
├── skus.json               # Input – list of SKUs to scrape
├── package.json
├── tsconfig.json
├── product_data.csv        # Output – generated at runtime
├── errors.log              # Error log – generated at runtime
└── README.md
```

---

## Prerequisites

| Tool | Version |
|------|---------|
| Node.js | ≥ 18 LTS |
| npm | ≥ 9 |

---

## Installation

```bash
# 1. Clone / enter the project directory
cd project-root

# 2. Install Node dependencies
npm install

# 3. Install the Playwright browser binaries (Chromium only)
npx playwright install chromium
```

---

## Running the Scraper

```bash
# Compile TypeScript and run
npm run scrape

# ── or run directly without a compile step ──
npm run dev
```

The scraper will:
1. Read product SKUs from `skus.json`.
2. Open a **single Chromium browser** (headless by default).
3. Scrape up to **2 product pages concurrently**.
4. Write each result to `product_data.csv` immediately (incremental writes).
5. Log errors to `errors.log`.

---

## Input Format (`skus.json`)

```json
{
  "skus": [
    { "Type": "Amazon",  "SKU": "B0CT4BB651" },
    { "Type": "Walmart", "SKU": "5326288985" },
    { "Type": "Amazon",  "SKU": "B01LR5S6HK" }
  ]
}
```

`Type` must be exactly `"Amazon"` or `"Walmart"`.

---

## Output Format (`product_data.csv`)

| Column | Description |
|--------|-------------|
| SKU | The original product identifier |
| Source | `Amazon` or `Walmart` |
| Title | Product title |
| Description | Bullet points / short description |
| Price | Current listed price |
| Number of Reviews | Review count string (e.g. `"1,234 ratings"`) |
| Rating | Star rating string (e.g. `"4.5 out of 5 stars"`) |

If a field cannot be extracted it defaults to `N/A`.

---

## Running Unit Tests

```bash
npm test

# With coverage report
npm test -- --coverage
```

---

## Configuration

Edit the `DEFAULT_OPTIONS` constant at the top of `src/scraper.ts`:

| Option | Default | Description |
|--------|---------|-------------|
| `maxRetries` | `3` | Retry attempts per SKU on transient failures |
| `retryDelayMs` | `2000` | Base delay for exponential back-off (ms) |
| `concurrency` | `2` | Maximum simultaneous browser tabs |
| `headless` | `true` | Set `false` to watch the browser |
| `timeoutMs` | `30000` | Navigation timeout per page (ms) |

---

## Assumptions

1. **Amazon URLs** follow the pattern `https://www.amazon.com/dp/<SKU>`.
2. **Walmart URLs** follow the pattern `https://www.walmart.com/ip/<SKU>`.
3. The machine running the scraper has **outbound internet access** on port 443.
4. Playwright Chromium binaries have been installed (`npx playwright install chromium`).
5. A scraping run may encounter **geo-based price variants** – prices reflect what Amazon/Walmart returns for the scraper's IP location.
6. Product data is scraped in real time; prices and availability may differ from cached values.

---

## Limitations

1. **Anti-bot measures** – Both Amazon and Walmart actively detect and block automated traffic. The scraper uses:
   - Random user-agent rotation
   - Suppressed `navigator.webdriver` flag
   - Human-like delays between requests
   - Resource blocking (images, fonts) to reduce fingerprinting

   Despite these countermeasures, CAPTCHA pages may still appear. When detected, the SKU is skipped and logged to `errors.log`.

2. **Selector fragility** – Page layouts and CSS class names change frequently. Multiple fallback selectors are tried for each field, but a site redesign may require selector updates.

3. **No JavaScript rendering bypass** – The scraper relies on Playwright's full browser rendering. Server-side rendered alternative APIs (e.g., Amazon's PA API) are not used.

4. **Rate limiting** – Aggressive scraping may result in temporary IP bans. The default concurrency of 2 and random delays mitigate this but do not eliminate the risk.

5. **Geography** – Prices, availability, and page layout can vary by region/IP. Results may differ from what a browser in a different location would see.

6. **No session / login support** – Logged-in pricing (e.g., Amazon Prime discounts) is not captured.

---

## Error Logging

All errors and warnings are appended to `errors.log` using the format:

```
[2026-02-28T10:00:00.000Z] [ERROR] [Amazon:B0CT4BB651] Failed to scrape … | <error message>
```

A fresh log file is created at the start of each run.
