import { createObjectCsvWriter } from 'csv-writer';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ProductData } from './types';
import { logInfo } from './logger';

const CSV_PATH = path.resolve(process.cwd(), 'product_data.csv');

const CSV_HEADER = [
  { id: 'SKU',             title: 'SKU'             },
  { id: 'Source',          title: 'Source'          },
  { id: 'Title',           title: 'Title'           },
  { id: 'Description',     title: 'Description'     },
  { id: 'Price',           title: 'Price'           },
  { id: 'NumberOfReviews', title: 'Number of Reviews'},
  { id: 'Rating',          title: 'Rating'          },
];

/**
 * Writes product records to product_data.csv.
 * Creates or overwrites the file on the first call, then appends.
 */
export async function writeProductsToCsv(
  records: ProductData[],
  append = false
): Promise<void> {
  const fileExists = fs.existsSync(CSV_PATH);
  const shouldAppend = append && fileExists;

  const writer = createObjectCsvWriter({
    path: CSV_PATH,
    header: CSV_HEADER,
    append: shouldAppend,
  });

  await writer.writeRecords(records);
  logInfo('CsvWriter', `Wrote ${records.length} record(s) to ${CSV_PATH} (append=${shouldAppend})`);
}

/**
 * Initialises an empty CSV with only the header row.
 * Called once at the start of a scraping run.
 */
export function initCsv(): void {
  const header = CSV_HEADER.map((h) => h.title).join(',');
  fs.writeFileSync(CSV_PATH, header + '\n', 'utf8');
  logInfo('CsvWriter', `Initialised ${CSV_PATH}`);
}
