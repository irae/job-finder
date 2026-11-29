import type { IncomingMessage, ServerResponse } from 'node:http';
import { backfillJobPages } from '../jobpages/backfill.ts';
import type { PageFetcher } from '../jobpages/fetch.ts';
import type { Jev } from '../judgment/jev.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import type { JudgmentStore } from '../store/judgments.ts';

export function getJobPageBackfill(pages: JobPageStore, judgments: JudgmentStore, jev: Jev, shutdown: AbortSignal, fetchPage?: PageFetcher) {
  let running = false;
  return async (_req: IncomingMessage, res: ServerResponse) => {
    const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (running) {
      res.writeHead(409, headers);
      return res.end('A Job Page backfill is already running\n');
    }
    running = true;
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    res.writeHead(200, headers);
    try {
      const signal = AbortSignal.any([controller.signal, shutdown]);
      await backfillJobPages({ pages, judgments, jev, fetchPage, signal, log: line => res.write(`${line}\n`) });
    } catch (error) {
      res.write(`Backfill failed: ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      running = false;
      res.end();
    }
  };
}
