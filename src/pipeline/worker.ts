import { setImmediate } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { PageFetcher } from '../jobpages/fetch.ts';
import type { Jev } from '../judgment/jev.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { createPipelineEngine } from './engine.ts';
import { inProcessPipelineQueue, type PipelineQueue } from './queue.ts';

export function startPipeline(db: DatabaseSync, pages: JobPageStore, judgments: JudgmentStore, jev: Jev,
  queue: PipelineQueue = inProcessPipelineQueue(), fetchPage?: PageFetcher,
  liveOptions?: { maxClosedFetches?: number; now?: () => Date },
) {
  let task: Promise<void> | undefined;
  let closed = false;
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  const engine = createPipelineEngine(db, pages, judgments, jev, fetchPage, dispatch, liveOptions);
  const unsubscribe = engine.subscribe(changed);

  async function drain() {
    while (!closed) {
      await setImmediate();
      if (closed) return;
      const jobId = await queue.consume();
      if (closed || jobId === undefined) return;
      await engine.runAttempt(jobId, { origin: 'intake' });
      changed();
    }
  }

  function dispatch(jobId: string) {
    if (closed) return;
    queue.enqueue(jobId);
    startDrain();
    changed();
  }

  function startDrain() {
    task ??= drain().then(() => {
      task = undefined;
      if (!closed && queue.depth() > 0) startDrain();
    }, error => {
      task = undefined;
      console.error('Pipeline queue failed:', error);
    });
  }

  return {
    engine,
    enqueue(jobId: string) {
      if (closed) return false;
      engine.supersede(jobId);
      if (engine.isEnabled()) { dispatch(jobId); return true; }
      changed();
      return false;
    },
    async runOne(jobId: string): Promise<
      | false
      | { pending: true; pendingReason: 'jev'; retryAt: string; probing: boolean }
      | { pending: true }
      | { interrupted: true }
      | { pipelineError: string | null }
    > {
      const result = await engine.preview(jobId);
      switch (result.status) {
        case 'unavailable': return false;
        case 'deferred': return { pending: true };
        case 'jev-wait': return { pending: true, pendingReason: 'jev', retryAt: result.wait.retryAt, probing: result.wait.probing };
        case 'interrupted': case 'superseded': return { interrupted: true };
        default: return { pipelineError: result.status === 'error' ? result.reason ?? 'A Pipeline step failed.' : null };
      }
    },
    inspect: () => ({ intakeQueueDepth: queue.depth(), ...engine.inspect() }),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async idle() { while (task) await task; },
    async close() {
      closed = true;
      unsubscribe();
      await Promise.all([engine.close(), task]);
      listeners.clear();
    },
  };
}

export type Pipeline = ReturnType<typeof startPipeline>;
