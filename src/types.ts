export interface SKUEntry {
  Type: 'Amazon' | 'Walmart';
  SKU: string;
}

export interface SKUFile {
  skus: SKUEntry[];
}

export interface ProductData {
  SKU: string;
  Source: 'Amazon' | 'Walmart';
  Title: string;
  Description: string;
  Price: string;
  NumberOfReviews: string;
  Rating: string;
}

export interface ScraperOptions {
  maxRetries?: number;
  retryDelayMs?: number;
  concurrency?: number;
  headless?: boolean;
  timeoutMs?: number;
  /** ms to wait for manual CAPTCHA solution when headless=false; 0 = skip immediately */
  captchaPauseMs?: number;
}

export interface ScrapeResult {
  success: boolean;
  data?: ProductData;
  error?: string;
}
