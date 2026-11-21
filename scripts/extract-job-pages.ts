import { loadConfig } from '../src/config.ts';
import { extractDescription } from '../src/jobpages/extract.ts';
import { openDatabase } from '../src/store/database.ts';
import { JobPageStore, isSuccess } from '../src/store/job-pages.ts';

const { dataDir } = loadConfig();
const db = openDatabase(dataDir);
try {
  const pages = new JobPageStore(db, dataDir);
  const counts = new Map<string, number>();
  for (const page of pages.all()) {
    const extracted = extractDescription({ ...page, body: pages.raw(page) });
    pages.setDescription(page.url, extracted);
    const key = extracted?.method ?? (isSuccess(page.status) ? 'none' : `http ${page.status}`);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log(`Re-extracted Job Pages in ${dataDir}`);
  for (const [key, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${key}: ${count}`);
} finally { db.close(); }
