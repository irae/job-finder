import { loadConfig } from '../src/config.ts';
import { extractDescription } from '../src/jobpages/extract.ts';
import { openDatabase } from '../src/store/database.ts';
import { JobPageStore, isSuccess } from '../src/store/job-pages.ts';

const { dataDir } = loadConfig();
const db = openDatabase(dataDir);
db.exec('PRAGMA synchronous = NORMAL');
try {
  const pages = new JobPageStore(db, dataDir);
  const counts = new Map<string, number>();
  let changed = 0;
  for (const page of pages.all()) {
    const extracted = extractDescription({ ...page, body: pages.raw(page) });
    if (extracted?.description !== (page.description ?? undefined)) changed++;
    pages.setDescription(page.url, extracted);
    const key = extracted?.method ?? (isSuccess(page.status) ? 'none' : `http ${page.status}`);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log(`Re-extracted Job Pages in ${dataDir}`);
  console.log(`  changed descriptions: ${changed}`);
  for (const [key, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${key}: ${count}`);
} finally { db.close(); }
