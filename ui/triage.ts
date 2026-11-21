import { ref } from 'vue';

export type Flags = { starred: boolean; read: boolean; archived: boolean };
export type TriageJob = Flags & { id: string; url: string; title: string | null };

export const counts = ref<Record<string, number> | null>(null);
export const changes = ref(0);
export const toast = ref<{ message: string; undo: () => Promise<void> } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

export async function refreshCounts() {
  try {
    const response = await fetch('/api/jobs/counts');
    if (response.ok) counts.value = await response.json();
  } catch {
    counts.value = null;
  }
}

export async function setFlags(job: TriageJob, flags: Partial<Flags>) {
  const response = await fetch('/api/job/flags', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: job.id, ...flags }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? 'Could not update Job');
  }
  const { starred, read, archived } = await response.json() as Flags;
  Object.assign(job, { starred, read, archived });
  changes.value++;
  void refreshCounts();
}

function showToast(message: string, undo: () => Promise<void>) {
  clearTimeout(timer);
  toast.value = { message, undo };
  timer = setTimeout(() => { toast.value = null; }, 6000);
}

export function dismissToast() {
  clearTimeout(timer);
  toast.value = null;
}

const name = (job: TriageJob) => job.title?.trim() || job.url;

export async function archive(job: TriageJob) {
  const before = { archived: job.archived };
  await setFlags(job, { archived: true });
  showToast(`Archived ${name(job)}`, () => setFlags(job, before));
}

export async function restore(job: TriageJob) {
  const before = { archived: job.archived, starred: job.starred };
  await setFlags(job, { archived: false, starred: true });
  showToast(`Restored ${name(job)}`, () => setFlags(job, before));
}
