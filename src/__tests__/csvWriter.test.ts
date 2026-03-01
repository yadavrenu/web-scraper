import * as fs from 'node:fs';
import * as path from 'node:path';
import { initCsv, writeProductsToCsv } from '../csvWriter';
import { ProductData } from '../types';

// Mock the logger so no file I/O happens during tests
jest.mock('../logger', () => ({
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
  initLogger: jest.fn(),
}));

const CSV_PATH = path.resolve(process.cwd(), 'product_data.csv');

const sampleRecord: ProductData = {
  SKU: 'TEST123',
  Source: 'Amazon',
  Title: 'Test Product',
  Description: 'A sample description',
  Price: '$9.99',
  NumberOfReviews: '100 ratings',
  Rating: '4.5 out of 5 stars',
};

describe('CSV writing', () => {
  afterEach(() => {
    if (fs.existsSync(CSV_PATH)) {
      fs.unlinkSync(CSV_PATH);
    }
  });

  it('initCsv creates a file with the header row', () => {
    initCsv();
    expect(fs.existsSync(CSV_PATH)).toBe(true);
    const content = fs.readFileSync(CSV_PATH, 'utf8');
    expect(content).toContain('SKU');
    expect(content).toContain('Title');
    expect(content).toContain('Price');
  });

  it('writeProductsToCsv appends a product row', async () => {
    initCsv();
    await writeProductsToCsv([sampleRecord], true);

    const content = fs.readFileSync(CSV_PATH, 'utf8');
    expect(content).toContain('TEST123');
    expect(content).toContain('Amazon');
    expect(content).toContain('Test Product');
    expect(content).toContain('$9.99');
  });
});
