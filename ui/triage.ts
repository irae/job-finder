import { ref } from 'vue';

import { views, type Flags } from '../src/jobs/job.ts';
import { jobName, rateLimitNotice } from './format.ts';
import { loadSetting, saveSetting } from './local-settings.ts';
import type { IconName } from './icons.ts';

export type TriageJob = Flags & { closed: boolean; id: string; url: string; title: string | null };

export const counts = ref<Record<string, number> | null>(null);
export const changes = ref(0);
export type AppStatus = {
  environment: string;
  promptsInUse: number;
  profileInUse: string | null;
  totalJobs: number;
  pipelineEnabled?: boolean;
  pipelineMissingBindings?: string[];
};
export const appStatus = ref<AppStatus | null>(null);
export const toast = ref<{ icon: IconName; message: string; undo?: () => Promise<void> } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

export const sorts = { rating: 'Rating', lastSeen: 'Last seen', posted: 'Posted date', lastJudged: 'Last judged' } as const;
export type ViewSettings = { hideDealBreakers: boolean; incomplete: boolean; sort: keyof typeof sorts; questionFilters: Record<string, 'yes' | 'no'> };


function hideDealBreakersSetting() {
  const legacyInbox = loadSetting<Partial<ViewSettings>>('jobs-inbox', {});
  return loadSetting<boolean>('jobs-hide-deal-breakers', legacyInbox.hideDealBreakers ?? false);
}

export function viewSettings(view: string): ViewSettings {
  const saved = loadSetting<Partial<ViewSettings>>(`jobs-${view}`, {});
  return { hideDealBreakers: hideDealBreakersSetting(), incomplete: saved.incomplete ?? false, sort: saved.sort ?? 'rating', questionFilters: loadSetting('jobs-question-filters', {}) };
}

export function saveViewSettings(view: string, settings: ViewSettings) {
  if (localStorage.getItem('jobs-hide-deal-breakers') === null) saveSetting('jobs-hide-deal-breakers', hideDealBreakersSetting());
  saveSetting(`jobs-${view}`, { incomplete: settings.incomplete, sort: settings.sort });
  void refreshCounts();
}

export function saveSharedFilterSettings(settings: Pick<ViewSettings, 'hideDealBreakers' | 'questionFilters'>) {
  saveSetting('jobs-hide-deal-breakers', settings.hideDealBreakers);
  saveSetting('jobs-question-filters', settings.questionFilters);
  void refreshCounts();
}

export function settingsQuery({ hideDealBreakers, incomplete, sort, questionFilters }: ViewSettings) {
  const filters = Object.keys(questionFilters).length ? `&questionFilters=${encodeURIComponent(JSON.stringify(questionFilters))}` : '';
  return `${hideDealBreakers ? '&hideDealBreakers=true' : ''}${incomplete ? '&incomplete=true' : ''}${filters}&sort=${sort}`;
}

let countsRequest = 0;
export async function refreshCounts() {
  const current = ++countsRequest;
  const toggles = (['hideDealBreakers', 'incomplete'] as const)
    .map(toggle => [toggle, views.filter(view => viewSettings(view)[toggle]).join(',')])
    .filter(([, on]) => on).map(([toggle, on]) => `${toggle}=${on}`).join('&');
  const filters = viewSettings('inbox').questionFilters;
  const questionFilters = Object.keys(filters).length ? `questionFilters=${encodeURIComponent(JSON.stringify(filters))}` : '';
  const query = [toggles, questionFilters].filter(Boolean).join('&');
  try {
    const response = await fetch(`/api/jobs/counts${query ? `?${query}` : ''}`);
    const next = response.ok ? await response.json() : null;
    if (current === countsRequest) counts.value = next;
  } catch {
    if (current === countsRequest) counts.value = null;
  }
}

let statusRequest = 0;
export async function refreshStatus() {
  const current = ++statusRequest;
  try {
    const response = await fetch('/api/status');
    const next = response.ok ? await response.json() as AppStatus : null;
    if (current === statusRequest) appStatus.value = next;
  } catch {
    if (current === statusRequest) appStatus.value = null;
  }
}

export async function setFlags(job: TriageJob, flags: Partial<Flags>) {
  const response = await fetch(`/api/jobs/${job.id}/flags`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(flags),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? 'Could not update Job');
  }
  const { starred, read, archived, applied, closed } = await response.json() as Flags & { closed: boolean };
  Object.assign(job, { starred, read, archived, applied, closed });
  changes.value++;
  void refreshCounts();
}

export async function requestJudgment(job: TriageJob, mode: 'missing' | 'stale') {
  const fallback = 'The Pipeline could not run for this Job';
  try {
    const response = await fetch(`/api/jobs/${job.id}/judge`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }),
    });
    const body = await response.json().catch(() => null) as {
      error?: string; pending?: boolean; pendingReason?: string; retryAt?: string; probing?: boolean; interrupted?: boolean;
      pipelineError?: string | null; pipelineAttempt?: { finishedAt: string | null; stopped: boolean };
    } | null;
    if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : fallback);
    if (body?.pending) {
      showToast('check', body.pendingReason === 'jev' && body.retryAt
        ? `Pipeline paused for ${jobName(job)}; ${rateLimitNotice(body.retryAt, body.probing === true, 'continuing')}`
        : `Pipeline deferred for ${jobName(job)}; it will resume when the Job Page can be fetched`);
      return { completed: false, pending: true };
    }
    if (body?.interrupted) {
      showToast('check', `Pipeline interrupted for ${jobName(job)}; no new outcome was published`);
      return { completed: false, pending: false };
    }
    if (body?.pipelineError) {
      showToast('x', `Pipeline stopped for ${jobName(job)} · ${body.pipelineError}`);
      return { completed: false, pending: false };
    }
    const completed = Boolean(body?.pipelineAttempt?.finishedAt);
    showToast(completed ? 'runs' : 'check', completed
      ? `Pipeline completed for ${jobName(job)}`
      : `Pipeline did not finish for ${jobName(job)}; see its Debug details`);
    return { completed, pending: false };
  } catch (error) {
    showToast('x', `Couldn’t judge ${jobName(job)} · ${error instanceof Error ? error.message : fallback}`);
    return null;
  }
}

export function showToast(icon: IconName, message: string, undo?: () => Promise<void>) {
  clearTimeout(timer);
  toast.value = { icon, message, undo };
  timer = setTimeout(() => { toast.value = null; }, 6000);
}

export function dismissToast() {
  clearTimeout(timer);
  toast.value = null;
}

const name = (job: TriageJob) => job.title?.trim() || job.url;

export async function archive(job: TriageJob) {
  const before = { archived: job.archived };
  const wasClosed = job.closed;
  await setFlags(job, { archived: true });
  showToast('archive', `Archived ${name(job)}`, wasClosed ? undefined : () => setFlags(job, before));
}

export async function restore(job: TriageJob) {
  const before = { archived: job.archived };
  const wasClosed = job.closed;
  await setFlags(job, { archived: false });
  showToast('restore', `Restored ${name(job)}`, wasClosed ? undefined : () => setFlags(job, before));
}
