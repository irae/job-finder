<script lang="ts">
import type { Router } from 'vue-router';

type ReturnState = { router: Router; selectedId: number; previewAll: boolean; allInGroup: boolean; jobUrl: string | undefined; group: string; stop: () => void };
let returnState: ReturnState | null = null;
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { descriptionCheckIssues, finalScoreIssues, jevQuestions, promptIssues, questionIssue, type Criterion, type Prompt, type Question } from '../src/judgment/prompt.ts';
import { ordinaryPromptIssues } from '../src/pipeline/definition.ts';
import type { Outcome } from '../src/judgment/evaluate.ts';
import { contextParts as splitContext, isPill, PILLS, usesPill, type PillToken } from '../src/judgment/pills.ts';
import type { JobDetail, ListedJob, PreviewJob } from '../src/jobs/job.ts';
import type { JevFailure, PromptJudgment } from '../src/store/judgments.ts';
import { judgmentLines, questionLabel } from './answers.ts';
import { fmtUtcTimestamp, jobName, rateLimitNotice } from './format.ts';
import JobRow from './JobRow.vue';
import JobPipelineDebug, { type PipelineDebug } from './JobPipelineDebug.vue';
import JudgmentDebugTable from './JudgmentDebugTable.vue';
import JudgmentModeSwitch from './JudgmentModeSwitch.vue';
import { judgmentMode } from './judgment-mode.ts';
import { refreshCounts, refreshStatus, showToast } from './triage.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import './judgment.css';

document.title = 'Judgment · Job Finder';

type Kind = Question['kind'];

const kinds: Record<Kind, string> = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' };
const nextId = () => crypto.getRandomValues(new Uint32Array(2)).reduce((id, part) => id * 2097152 + (part & 0x1fffff), 0) + 1;
const criterion = (name = '', description = ''): Criterion => ({ id: nextId(), name, description });
const newQuestion = (kind: Kind): Question => ({
  id: nextId(), kind, instructions: '', yes: '', no: '', dealBreaker: false, threshold: 0.70, excludeFromFinalScore: false,
  criteria: kind === 'noul' ? [] : [criterion()],
});
const copy = (prompt: Prompt): Prompt => JSON.parse(JSON.stringify(prompt)) as Prompt;

function blankPrompt(): Prompt {
  return { id: nextId(), title: '', summary: '', context: '<Job>', questions: [], created: '', edited: '', archived: false, enabled: false };
}

const initial = blankPrompt();
const prompts = ref<Prompt[]>([]);
const jobs = ref<PreviewJob[]>([]);
const group = ref('starred');
type Picker = { group: string; jobs: PreviewJob[]; starredUrls: string[] };
const starredUrls = ref<string[]>([]);
const groupLabels: Record<string, string> = { starred: 'Starred', invalid: 'Invalid', best: 'Best score', lower: 'Lower score', 'deal-breakers': 'Deal breakers', 'not-run': 'Not run', incomplete: 'Incomplete', stopped: 'Stopped', examples: 'Example Jobs' };
const selectedId = ref(initial.id);
const drafts = ref<Record<number, Prompt>>({ [initial.id]: initial });
const draft = computed(() => drafts.value[selectedId.value]);
const saved = computed(() => prompts.value.find(prompt => prompt.id === selectedId.value));
const dirty = computed(() => !saved.value || JSON.stringify(draft.value) !== JSON.stringify(saved.value));
const unsavedPrompt = computed(() => Object.values(drafts.value).find(draft => !prompts.value.some(prompt => prompt.id === draft.id)));
const hideArchived = ref(false);
const library = computed(() => (unsavedPrompt.value ? [...prompts.value, unsavedPrompt.value] : prompts.value)
  .filter(prompt => !hideArchived.value || !prompt.archived));
const finalScoreId = ref<number | null>(null);
const isFinalScore = computed(() => saved.value !== undefined && saved.value.id === finalScoreId.value);
const descriptionCheckId = ref<number | null>(null);
const isDescriptionCheck = computed(() => saved.value !== undefined && saved.value.id === descriptionCheckId.value);
const inUseIds = ref<number[]>([]);
const isInUse = computed(() => saved.value !== undefined && inUseIds.value.includes(saved.value.id));
const isGuarded = computed(() => isFinalScore.value || isDescriptionCheck.value || isInUse.value);
const guardBlocks = computed(() => isFinalScore.value ? finalScoreIssues(draft.value)
  : isDescriptionCheck.value ? descriptionCheckIssues(draft.value)
  : isInUse.value ? ordinaryPromptIssues(draft.value) : []);
const finalScoreHelp = 'This is the Final Score Prompt. Keep the Outlet pill and only Rating questions; unbind it in Pipeline before archiving it.';
const descriptionCheckHelp = 'This is the Description Check Prompt. Keep exactly one Yes / No question and only the Job and Job Metadata pills; unbind it in Pipeline before archiving it.';
const inUseHelp = 'This Prompt is in use in the Pipeline. Keep the Job pill, valid questions, and no Outlet pill; unbind it in Pipeline before archiving it.';
const promptsInUse = computed(() => prompts.value.filter(prompt => inUseIds.value.includes(prompt.id) && !prompt.archived));
const router = useRouter();
const previewAll = ref(false);
const allInGroup = ref(false);
const jobUrl = ref<string>();
const checkInput = ref<'auto' | 'intake' | 'page'>('auto');
const checkPreview = computed(() => !previewAll.value && isDescriptionCheck.value);
const pickerUrl = () => `/api/judgment/preview-jobs?group=${encodeURIComponent(group.value)}`;
const inputChoice = () => checkPreview.value ? { input: checkInput.value } : {};
const loading = ref(true);
const loadError = ref(false);
const pickerLoading = ref(false);
const saving = ref(false);
const running = ref(false);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const promptTitle = (id: number) => prompts.value.find(prompt => prompt.id === id)?.title || 'Prompt';
const titleField = ref<HTMLInputElement>();
const markdown = ref<HTMLTextAreaElement>();
const contextMode = ref<HTMLButtonElement>();
const editingMarkdown = ref(false);
const openQuestion = ref<number>();
const addingKind = ref<Kind>('noul');
watch(isFinalScore, final => { if (final) addingKind.value = 'score'; });
const notice = ref('');
const libraryDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const questionElements = new Map<number, HTMLButtonElement>();

const finalScorePrompt = computed(() => prompts.value.find(prompt => prompt.id === finalScoreId.value && !prompt.archived));
const previewPrompts = computed(() => previewAll.value
  ? promptsInUse.value.length && finalScorePrompt.value ? [...promptsInUse.value, finalScorePrompt.value] : promptsInUse.value
  : saved.value && !saved.value.archived ? [saved.value] : []);
const runIssues = computed(() => isInUse.value ? ordinaryPromptIssues(draft.value) : promptIssues(draft.value));
const previewIssues = computed(() => previewAll.value ? [] : previewPrompts.value.flatMap(prompt => promptIssues(prompt)));
const previewDocuments = computed(() => PILLS.filter(pill => pill.scope === 'candidate' &&
  previewPrompts.value.some(prompt => usesPill(prompt.context, pill.token))).map(pill => pill.label));

const contextParts = computed(() => splitContext(draft.value.context));

function openPrompt(prompt: Prompt) {
  drafts.value[prompt.id] ??= copy(prompt);
  selectedId.value = prompt.id;
  editingMarkdown.value = false;
  openQuestion.value = undefined;
  notice.value = '';
  previewAll.value = false;
}

async function request<T>(url: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, headers: data === undefined ? undefined : { 'content-type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${response.status}).`);
  }
  return response.json();
}

onUnmounted(() => {
  returnState?.stop();
  if (router.currentRoute.value.meta.view !== 'judgment') { returnState = null; return; }
  const stop = router.beforeEach(next => {
    if (next.meta.view !== 'judgment') { returnState = null; stop(); }
  });
  returnState = { router, selectedId: selectedId.value, previewAll: previewAll.value, allInGroup: allInGroup.value, jobUrl: jobUrl.value, group: group.value, stop };
});

async function loadPage() {
  const restored = returnState?.router === router ? returnState : null;
  if (restored) { restored.stop(); returnState = null; }
  loading.value = true;
  loadError.value = false;
  notice.value = '';
  if (restored) group.value = restored.group;
  const [library, picker, pipeline] = await Promise.allSettled([
    request<Prompt[]>('/api/prompts'),
    request<Picker>(restored ? pickerUrl() : '/api/judgment/preview-jobs'),
    request<{ finalScorePromptId: number | null; descriptionCheckPromptId?: number | null; inUsePromptIds?: number[] }>('/api/pipeline'),
  ]);
  if (library.status !== 'fulfilled' || picker.status !== 'fulfilled' || pipeline.status !== 'fulfilled') {
    loadError.value = true;
    loading.value = false;
    return;
  }
  if (pipeline.status === 'fulfilled') {
    finalScoreId.value = pipeline.value.finalScorePromptId;
    descriptionCheckId.value = pipeline.value.descriptionCheckPromptId ?? null;
    inUseIds.value = pipeline.value.inUsePromptIds ?? [];
  }
  prompts.value = library.value;
  if (library.value.length) {
    drafts.value = {};
    const prior = restored ? library.value.find(prompt => prompt.id === restored.selectedId) : undefined;
    openPrompt(prior ?? library.value.find(prompt => inUseIds.value.includes(prompt.id) && !prompt.archived)
      ?? library.value.find(prompt => !prompt.archived) ?? library.value[0]);
    if (restored) previewAll.value = restored.previewAll;
  }
  jobUrl.value = restored?.jobUrl;
  allInGroup.value = restored?.allInGroup ?? false;
  applyPicker(picker.value);
  loading.value = false;
}
onMounted(() => { void loadPage(); });

async function createPrompt() {
  openPrompt(unsavedPrompt.value ?? blankPrompt());
  await nextTick();
  titleField.value?.focus();
}

async function persist(prompt: Prompt, message: string, draftBefore?: Prompt) {
  if (saving.value) return;
  saving.value = true;
  try {
    const saved = await request<Prompt>(`/api/prompts/${prompt.id}`, 'PUT', prompt);
    const index = prompts.value.findIndex(item => item.id === saved.id);
    if (index < 0) prompts.value.push(saved);
    else prompts.value[index] = saved;
    const current = drafts.value[saved.id];
    if (current) {
      const base = draftBefore ?? prompt;
      const changed = Object.fromEntries(Object.entries(current).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(base[key as keyof Prompt])));
      drafts.value[saved.id] = { ...copy(saved), ...changed };
    }
    notice.value = message;
    void refreshCounts();
    void refreshStatus();
  } catch (error) {
    notice.value = error instanceof Error ? error.message : 'Could not save Prompt.';
  } finally {
    saving.value = false;
  }
}

async function save() {
  if (!draft.value.title.trim() || draft.value.archived || guardBlocks.value.length) return;
  const before = copy(draft.value);
  await persist({ ...before, title: before.title.trim() }, 'Prompt saved.', before);
}

async function discard() {
  if (saved.value) drafts.value[selectedId.value] = copy(saved.value);
  else {
    delete drafts.value[selectedId.value];
    openPrompt(prompts.value[0] ?? blankPrompt());
  }
  openQuestion.value = undefined;
  editingMarkdown.value = false;
  notice.value = 'Draft changes discarded.';
  await nextTick();
  titleField.value?.focus();
}

async function toggleArchive() {
  if (!saved.value || dirty.value || isGuarded.value) return;
  const prompt = copy(saved.value);
  prompt.archived = !prompt.archived;
  if (prompt.archived) prompt.enabled = false;
  await persist(prompt, prompt.archived ? 'Prompt archived.' : 'Prompt restored. Bind it in Pipeline to include it.', copy(draft.value));
  await nextTick();
  document.getElementById('jpx2-archive')?.focus();
}

async function editContext() {
  editingMarkdown.value = true;
  await nextTick();
  markdown.value?.focus();
}

async function showPills() {
  editingMarkdown.value = false;
  await nextTick();
  contextMode.value?.focus();
}

async function insertPill(pill: PillToken) {
  const field = markdown.value;
  if (!field) return;
  const text = draft.value.context;
  const start = editingMarkdown.value ? field.selectionStart : text.length;
  const end = editingMarkdown.value ? field.selectionEnd : text.length;
  draft.value.context = text.slice(0, start) + pill + text.slice(end);
  await editContext();
  field.setSelectionRange(start + pill.length, start + pill.length);
}

function bindQuestion(id: number, element: unknown) {
  if (element instanceof HTMLButtonElement) questionElements.set(id, element);
  else questionElements.delete(id);
}

async function addQuestion() {
  const question = newQuestion(isFinalScore.value ? 'score' : addingKind.value);
  draft.value.questions.push(question);
  openQuestion.value = question.id;
  await nextTick();
  document.getElementById(`jpx2-instructions-${question.id}`)?.focus();
}

async function moveQuestion(index: number, offset: number) {
  const questions = draft.value.questions;
  const [question] = questions.splice(index, 1);
  questions.splice(index + offset, 0, question);
  await nextTick();
  questionElements.get(question.id)?.focus();
}

async function removeQuestion(index: number) {
  const [question] = draft.value.questions.splice(index, 1);
  if (openQuestion.value === question.id) openQuestion.value = undefined;
  await nextTick();
  const neighbor = draft.value.questions[index] ?? draft.value.questions[index - 1];
  if (neighbor) questionElements.get(neighbor.id)?.focus();
  else document.getElementById('jpx2-add-kind')?.focus();
}

function ruleLabel(question: Question) {
  return question.kind === 'noul' ? (question.dealBreaker ? 'No is a deal breaker' : '') : question.kind === 'score' ? 'Counts toward Final Score' : 'Informational';
}

type StoredOutcome = { outcome: Outcome | null; reused: boolean; lastFailure?: JevFailure };
type PreviewEntry = { url?: string; promptId: number; outcome: Outcome | null; reused?: boolean; lastFailure?: JevFailure | null };
type PreviewResults = { results: PreviewEntry[] };
type BatchReport = {
  jobs: number; prompts: number; answered: number; reused: number; failed: number; skipped?: number; unchecked: number; invalid: number;
  failures: { url: string; promptId: number; reason: string }[]; problems: { promptId: number; reason: string }[];
  results: { url: string; promptId: number; outcome: Outcome; reused: boolean; lastFailure?: JevFailure }[];
  rateLimit?: { retryAt: string; probing: boolean }; unattempted?: number;
};
type PipelinePreviewDetail = { job: JobDetail; judgments: PromptJudgment[]; debug: PipelineDebug };
type PipelinePreviewReply = { job: Pick<ListedJob, 'id'>; pipelineError?: string | null }
  | { pending: true; pendingReason?: string; retryAt?: string; probing?: boolean } | { interrupted: true };
type GroupPipelineEntry =
  | { url: string; pending: true; pendingReason?: 'jev'; retryAt?: string; probing?: boolean }
  | { url: string; interrupted: true }
  | { url: string; pipelineError: string | null; job: { id: string } };
type GroupPipelineReply = { results: GroupPipelineEntry[]; rateLimit?: { retryAt: string; probing: boolean }; unattempted?: number };
type ShownPipelineEntry = {
  url: string; name: string; detail?: PipelinePreviewDetail; pipelineError?: string | null;
  pending?: { pendingReason?: 'jev'; retryAt?: string; probing?: boolean }; interrupted?: boolean;
};

function applyPicker(picker: Picker) {
  group.value = picker.group;
  jobs.value = picker.jobs;
  starredUrls.value = picker.starredUrls;
  if (!picker.jobs.some(job => job.url === jobUrl.value)) jobUrl.value = picker.jobs[0]?.url;
  if (!jobs.value.length) allInGroup.value = false;
}
function changeGroup() {
  pipelineResult.value = undefined;
  pipelineGroup.value = undefined;
  allInGroup.value = false;
  if (group.value === 'examples') previewAll.value = false;
  void reloadPicker();
}
watch([previewAll, isDescriptionCheck], () => {
  if (previewAll.value || !isDescriptionCheck.value) checkInput.value = 'auto';
});

async function reloadPicker() {
  const url = pickerUrl();
  pickerLoading.value = true;
  try {
    const picker = await request<Picker>(url).catch(() => null);
    if (url !== pickerUrl()) return;
    if (picker) applyPicker(picker);
    else notice.value ||= 'Could not load preview Jobs. Reload to try again.';
  } finally { if (url === pickerUrl()) pickerLoading.value = false; }
}

const outcomeKey = (url: string, promptId: number) => `${url}\0${promptId}`;
const targetJobs = computed(() => {
  if (allInGroup.value) return jobs.value;
  const selected = jobs.value.find(job => job.url === jobUrl.value);
  return selected ? [selected] : [];
});
const runScope = computed(() => JSON.stringify([
  allInGroup.value,
  previewAll.value,
  checkPreview.value ? checkInput.value : null,
  previewPrompts.value.map(prompt => [prompt.id, prompt.context, jevQuestions(prompt), promptIssues(prompt)]),
]));
const previewKey = computed(() => JSON.stringify([
  runScope.value,
  group.value,
  allInGroup.value ? targetJobs.value.map(job => job.url) : jobUrl.value,
]));
const savedPreview = ref<{ key: string; outcomes: Record<string, StoredOutcome> }>();
const pipelineResult = ref<{ detail: PipelinePreviewDetail }>();
const pipelineGroup = ref<{
  entries: ShownPipelineEntry[];
  rateLimit?: { retryAt: string; probing: boolean; unattempted: number; continuing: boolean };
}>();
const lastRun = ref<{ key: string; outcomes: Record<string, StoredOutcome>; problems: { promptId: number; reason: string }[]; rateLimit?: { retryAt: string; probing: boolean; unattempted: number } }>();
const previewError = ref('');

watch(previewKey, async (key, _, onCleanup) => {
  if (previewAll.value) return;
  const promptId = previewAll.value ? 'all' : previewPrompts.value[0]?.id;
  if (promptId === undefined || !previewPrompts.value.length || !targetJobs.value.length) return;
  const batch = allInGroup.value;
  const url = jobUrl.value;
  let current = true;
  onCleanup(() => { current = false; });
  const { results } = await request<PreviewResults>(
    batch ? '/api/judgment/starred-batch/answer' : '/api/judgment/preview/answer',
    'POST',
    batch ? { promptId, group: group.value, urls: targetJobs.value.map(job => job.url), ...inputChoice() } : { promptId, jobUrl: url, group: group.value, ...inputChoice() },
  ).catch(() => ({ results: [] }));
  if (!current) return;
  const outcomes: Record<string, StoredOutcome> = {};
  for (const entry of results) {
    const entryUrl = batch ? entry.url : url;
    if (entryUrl !== undefined && (entry.outcome || entry.lastFailure)) {
      outcomes[outcomeKey(entryUrl, entry.promptId)] = {
        outcome: entry.outcome, reused: true, ...(entry.lastFailure ? { lastFailure: entry.lastFailure } : {}),
      };
    }
  }
  savedPreview.value = { key, outcomes };
});

async function showGroupPipeline(report: GroupPipelineReply, names: Map<string, string>) {
  const entries: ShownPipelineEntry[] = [];
  for (const result of report.results) {
    const name = names.get(result.url) ?? result.url;
    if ('job' in result) {
      const detail = await request<PipelinePreviewDetail>(`/api/jobs/${result.job.id}?view=inbox&incomplete=true`);
      entries.push({ url: result.url, name, detail, pipelineError: result.pipelineError });
    } else if ('pending' in result) {
      entries.push({ url: result.url, name, pending: {
        ...(result.pendingReason ? { pendingReason: result.pendingReason } : {}),
        ...(result.retryAt ? { retryAt: result.retryAt } : {}),
        ...(result.probing !== undefined ? { probing: result.probing } : {}),
      } });
    } else entries.push({ url: result.url, name, interrupted: true });
  }
  const continuing = entries.some(entry => entry.pending?.pendingReason === 'jev');
  const rateLimit = report.rateLimit ? { ...report.rateLimit, unattempted: report.unattempted ?? 0, continuing } : undefined;
  pipelineGroup.value = { entries, ...(rateLimit ? { rateLimit } : {}) };
  const failed = entries.filter(entry => entry.pipelineError).length;
  const deferred = entries.filter(entry => entry.pending && entry.pending.pendingReason !== 'jev').length;
  const finished = entries.filter(entry => entry.detail).length;
  if (rateLimit) {
    showToast('x', `Pipeline preview stopped · ${rateLimitNotice(rateLimit.retryAt, rateLimit.probing, rateLimit.continuing ? 'continuing' : 'retry')} · ${rateLimit.unattempted} not attempted`);
  } else if (failed) showToast('x', `Pipeline preview finished with problems · ${plural(failed, 'Job')}`);
  else if (entries.some(entry => entry.interrupted)) showToast('x', 'Pipeline preview finished with interruptions');
  else {
    const extra = deferred ? ` · ${plural(deferred, 'Job')} deferred` : '';
    showToast('runs', `Pipeline preview complete · ${plural(finished, 'Job')}${extra}`);
  }
}

async function runPreview() {
  const batch = allInGroup.value;
  const url = jobUrl.value;
  const batchUrls = targetJobs.value.map(job => job.url);
  const names = new Map(targetJobs.value.map(job => [job.url, jobName(job)]));
  const promptId = previewAll.value ? 'all' : previewPrompts.value[0]?.id;
  if (running.value || pickerLoading.value || promptId === undefined || !targetJobs.value.length) return;
  running.value = true;
  previewError.value = '';
  const scope = runScope.value;
  const key = previewKey.value;
  lastRun.value = undefined;
  pipelineResult.value = undefined;
  pipelineGroup.value = undefined;
  try {
    const outcomes: Record<string, StoredOutcome> = {};
    if (previewAll.value && batch) {
      const report = await request<GroupPipelineReply>('/api/judgment/preview-pipeline', 'POST', { group: group.value, urls: batchUrls });
      await showGroupPipeline(report, names);
      void refreshCounts();
      void refreshStatus();
      await reloadPicker();
      return;
    }
    if (previewAll.value) {
      const result = await request<PipelinePreviewReply>('/api/judgment/preview-pipeline', 'POST', { group: group.value, jobUrl: url });
      if ('pending' in result || 'interrupted' in result) {
        const paused = 'pending' in result && result.pendingReason === 'jev' && result.retryAt
          ? rateLimitNotice(result.retryAt, result.probing === true, 'continuing')
          : null;
        showToast('check', paused ?? ('pending' in result
          ? 'Pipeline deferred; this Job will resume when its Job Page can be fetched.'
          : 'Pipeline interrupted; no new outcome was published.'));
        return;
      }
      const detail = await request<PipelinePreviewDetail>(`/api/jobs/${result.job.id}?view=inbox&incomplete=true`);
      pipelineResult.value = { detail };
      if (result.pipelineError) showToast('x', `Pipeline stopped · ${result.pipelineError}`);
      void refreshCounts();
      void refreshStatus();
      await reloadPicker();
      return;
    }
    if (batch) {
      const report = await request<BatchReport>('/api/judgment/starred-batch', 'POST', { promptId, group: group.value, urls: batchUrls, ...inputChoice() });
      for (const { url: entryUrl, promptId: id, outcome, reused, lastFailure } of report.results) {
        outcomes[outcomeKey(entryUrl, id)] = { outcome, reused, ...(lastFailure ? { lastFailure } : {}) };
      }
      const rateLimit = report.rateLimit ? { ...report.rateLimit, unattempted: report.unattempted ?? 0 } : undefined;
      if (runScope.value === scope) lastRun.value = { key, outcomes, problems: report.problems, ...(rateLimit ? { rateLimit } : {}) };
      const skipped = report.skipped ? ` · ${report.skipped} skipped` : '';
      if (rateLimit) {
        showToast('x', `JEV batch stopped · ${rateLimitNotice(rateLimit.retryAt, rateLimit.probing, 'retry')} · ${rateLimit.unattempted} not attempted`);
      } else if (report.failed || report.problems.length) {
        showToast('x', `JEV batch finished with problems · ${report.failed} failed · ${plural(report.problems.length, 'Prompt problem')}${skipped}`);
      } else if (report.skipped && report.skipped === report.jobs) {
        showToast('runs', `JEV batch skipped all ${plural(report.skipped, 'Job')}`);
      } else {
        const status = skipped ? 'finished with skips' : 'complete';
        showToast('runs', `JEV batch ${status} · ${report.answered} answered · ${report.reused} reused${skipped}`);
      }
    } else {
      const { results } = await request<PreviewResults>('/api/judgment/preview', 'POST', { promptId, jobUrl: url, group: group.value, ...inputChoice() });
      for (const { promptId: id, outcome, reused, lastFailure } of results) {
        if (outcome || lastFailure) outcomes[outcomeKey(url!, id)] = { outcome, reused: Boolean(reused), ...(lastFailure ? { lastFailure } : {}) };
      }
      lastRun.value = { key, outcomes, problems: [] };
    }
    void refreshCounts();
    void refreshStatus();
  } catch (error) {
    previewError.value = error instanceof Error ? error.message : 'Could not run preview.';
    if (batch && previewError.value.includes('group changed')) {
      await reloadPicker();
      previewError.value = previewAll.value
        ? 'The Preview Job group changed. Review the refreshed list and run the Pipeline again.'
        : 'The Preview Job group changed. Review the refreshed list and run the batch again.';
    }
    if (previewAll.value && batch) showToast('x', `Pipeline preview could not complete · ${previewError.value}`);
    else if (batch) showToast('x', `JEV batch could not complete · ${previewError.value}`);
  } finally {
    running.value = false;
  }
}

const activeOutcomes = computed(() => {
  if (lastRun.value?.key === previewKey.value) return lastRun.value.outcomes;
  if (savedPreview.value?.key === previewKey.value) return savedPreview.value.outcomes;
  return {};
});
const runProblems = computed(() => lastRun.value?.key === previewKey.value ? lastRun.value.problems : []);
const batchLimit = computed(() => lastRun.value?.key === previewKey.value ? lastRun.value.rateLimit : undefined);
const judgmentState = (outcome: Outcome | null): PromptJudgment['state'] =>
  !outcome || outcome.status === 'Failed' || outcome.status === 'Rate limited' ? 'Not judged' : outcome.status;
const previewRows = computed(() => targetJobs.value.map(job => {
  const groups = previewPrompts.value.map(prompt => {
    const entry = activeOutcomes.value[outcomeKey(job.url, prompt.id)] ?? null;
    const outcome = entry?.outcome ?? null;
    const answer = outcome?.status === 'Answered' ? outcome : null;
    const judgment: PromptJudgment = {
      prompt, state: judgmentState(outcome),
      answer, evaluatedAt: answer?.evaluatedAt ?? null,
      ...(entry?.lastFailure ? { lastFailure: entry.lastFailure } : {}),
      ...previewAll.value && prompt.id === finalScoreId.value ? { finalScore: true as const } : {},
    };
    return { prompt, outcome, reused: entry?.reused ?? false, judgment };
  }).toSorted((a, b) => Number(!!b.judgment.finalScore) - Number(!!a.judgment.finalScore));
  const lines = judgmentLines(groups.map(group => group.judgment));
  const inUse = groups.filter(group => !group.judgment.finalScore);
  const final = groups.find(group => group.judgment.finalScore && group.judgment.answer);
  const ratings = final ? judgmentLines([{ ...final.judgment, finalScore: undefined }]).flatMap(line => line.normalized === null ? [] : [line.normalized])
    : lines.flatMap(line => line.normalized === null ? [] : [line.normalized]);
  const state = groups.map(group => group.judgment.state).find(state => state === 'Unchecked' || state === 'Invalid') ?? null;
  const listed: ListedJob = {
    ...job, id: job.id ?? '', read: true, starred: starredUrls.value.includes(job.url), archived: false, applied: null, appliedAt: null, applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, closed: false, closedReason: null, closedAt: null, descriptionUpdatedAt: null, lastSeen: '',
    state, incomplete: inUse.some(group => !group.judgment.answer), stopped: false,
    finalScore: ratings.length ? Math.round(100 * ratings.reduce((sum, value) => sum + value, 0) / ratings.length) : null,
    finalScoreStale: previewAll.value && !final && inUse.some(group => group.judgment.answer !== null), lastJudged: null,
  };
  return { job: listed, groups, lines };
}));
const hasPreviewResults = computed(() => previewRows.value.some(row => row.groups.some(group => group.outcome || group.judgment.lastFailure)) || runProblems.value.length > 0 || !!batchLimit.value);
const previewCounts = computed(() => {
  const totals = { answered: 0, reused: 0, failed: 0, skipped: 0, unchecked: 0, invalid: 0 };
  for (const row of previewRows.value) {
    for (const { outcome, reused } of row.groups) {
      if (!outcome) continue;
      if (outcome.status === 'Answered') totals[reused ? 'reused' : 'answered']++;
      else if (outcome.status === 'Failed') totals.failed++;
      else if (outcome.status === 'Unchecked') totals.unchecked++;
      else if (outcome.status === 'Invalid') totals.invalid++;
      else if (outcome.status === 'Not judged' && allInGroup.value && checkPreview.value) totals.skipped++;
    }
  }
  return totals;
});
const jobNote = computed(() => !jobs.value.length
  ? 'No preview Jobs available.'
  : allInGroup.value
    ? `${previewAll.value ? 'Previewing the Pipeline on' : 'Running on'} all ${plural(jobs.value.length, 'Job')} in ${groupLabels[group.value]}.`
    : `Previewing ${groupLabels[group.value] ?? 'Jobs'}.`);
const runLabel = computed(() => running.value
  ? previewAll.value && allInGroup.value ? 'Running Pipeline on every Job…'
    : previewAll.value ? 'Running Pipeline…'
    : allInGroup.value ? 'Running on every Job…'
    : 'Running preview…'
  : previewAll.value && allInGroup.value ? 'Run Pipeline on every Job'
    : previewAll.value ? 'Run Pipeline'
    : 'Run preview');
const pipelineSummary = computed(() => {
  const entries = pipelineGroup.value?.entries ?? [];
  const finished = entries.filter(entry => entry.detail).length;
  const deferred = entries.filter(entry => entry.pending && entry.pending.pendingReason !== 'jev').length;
  const stillRunning = entries.filter(entry => entry.pending?.pendingReason === 'jev').length;
  const interrupted = entries.filter(entry => entry.interrupted).length;
  const parts = [`${plural(finished, 'Job')} previewed`];
  if (deferred) parts.push(`${plural(deferred, 'Job')} deferred`);
  if (stillRunning) parts.push(`${plural(stillRunning, 'Job')} still running`);
  if (interrupted) parts.push(`${plural(interrupted, 'Job')} interrupted`);
  return parts.join(' · ');
});

</script>

<template>
  <AppLayout>
    <PageHeader title="Judgment">Configure Prompts and try them on Jobs.</PageHeader>
    <p v-if="loading" role="status">Loading Judgment…</p>
    <div v-else-if="loadError" class="jpx2-root">
      <p role="alert">Couldn’t load Judgment. Make sure the Job Finder server is running, then try again.</p>
      <button type="button" class="jpx2-btn" @click="loadPage">Try again</button>
    </div>
    <div v-else class="jpx2-root">
      <section class="jpx2-frame jpx2-library" aria-labelledby="jpx2-library-heading">
        <h2 id="jpx2-library-heading" class="jpx2-panel-title">prompt library</h2>
        <div class="jpx2-library-bar">
          <p class="jpx2-status">
            <span class="jpx2-dot" :class="{ 'jpx2-dot-paused': !promptsInUse.length }" aria-hidden="true"></span>
            {{ promptsInUse.length ? `${promptsInUse.length} ${promptsInUse.length === 1 ? 'Prompt' : 'Prompts'} in use in the Inbox` : 'No Prompts in use in the Inbox' }}
          </p>
          <label class="jpx2-check jpx2-edge"><input v-model="hideArchived" class="jpx2-check-input jpx2-hide-archived" type="checkbox"> Hide archived</label>
          <button type="button" class="jpx2-btn" @click="createPrompt">+ New Prompt</button>
        </div>
        <div class="jpx2-register">
          <button v-for="prompt in library" :key="prompt.id" type="button" class="jpx2-record"
            :class="{ 'is-archived': prompt.archived }" :aria-pressed="prompt.id === selectedId" @click="openPrompt(prompt)">
            <span class="jpx2-record-title">{{ prompt.title || 'Untitled Prompt' }}</span>
            <span class="jpx2-record-summary">{{ prompt.summary || 'No summary' }}</span>
            <span v-if="prompt.created" class="jpx2-meta">
              {{ plural(prompt.questions.length, 'Question') }} · Created <time :datetime="prompt.created" :title="longDate.format(new Date(prompt.created))">{{ libraryDate.format(new Date(prompt.created)) }}</time>
              / Edited <time :datetime="prompt.edited" :title="longDate.format(new Date(prompt.edited))">{{ libraryDate.format(new Date(prompt.edited)) }}</time>
            </span>
            <span v-else class="jpx2-meta">Unsaved draft</span>
            <span v-if="prompt.id === finalScoreId && prompt.created" class="jpx2-record-tag jpx2-final-tag">Final Score</span>
            <span v-if="prompt.id === descriptionCheckId && prompt.created" class="jpx2-record-tag jpx2-final-tag">Description Check</span>
            <span v-if="prompt.archived || inUseIds.includes(prompt.id)" class="jpx2-record-tag" :class="{ 'is-archived': prompt.archived }">{{ prompt.archived ? 'Archived' : 'In use' }}</span>
          </button>
        </div>
      </section>

      <div class="jpx2-workspace">
        <div class="jpx2-author">
          <section class="jpx2-frame jpx2-panel" aria-labelledby="jpx2-editor-heading">
            <h2 id="jpx2-editor-heading" class="jpx2-panel-title">prompt editor</h2>
            <div class="jpx2-toolbar jpx2-editor-bar">
              <span class="jpx2-state" :class="{ 'jpx2-state-ready': !draft.archived && !runIssues.length }">
                {{ draft.archived ? 'Archived · read only' : runIssues.length ? 'Draft · needs work to run' : 'Ready to try' }}
              </span>
              <span v-if="dirty" class="jpx2-meta">Unsaved changes</span>
              <a class="jpx2-mobile-jump jpx2-link" href="#review">Try on Jobs ↓</a>
            </div>
            <div class="jpx2-metadata">
              <label class="jpx2-field">
                <span class="jpx2-label">Title</span>
                <input ref="titleField" v-model="draft.title" class="jpx2-input" :readonly="draft.archived" required placeholder="Name this Prompt">
              </label>
              <label class="jpx2-field">
                <span class="jpx2-label">Summary <span class="jpx2-meta">(optional)</span></span>
                <input v-model="draft.summary" class="jpx2-input" :readonly="draft.archived" placeholder="What are you trying to learn?">
              </label>
            </div>
            <div class="jpx2-toolbar jpx2-save-bar">
              <template v-if="!draft.archived">
                <button type="button" class="jpx2-btn jpx2-primary" :disabled="saving || !dirty || !draft.title.trim() || !!guardBlocks.length" @click="save">Save Prompt</button>
                <button v-if="dirty" type="button" class="jpx2-btn jpx2-quiet-btn" :disabled="saving" @click="discard">Discard changes</button>
              </template>
              <div v-if="saved" class="jpx2-toolbar jpx2-edge jpx2-prompt-actions">
                <button id="jpx2-archive" type="button" class="jpx2-btn jpx2-quiet-btn"
                  :disabled="saving || dirty || isGuarded"
                  :aria-describedby="isGuarded ? 'jpx2-guard-help' : undefined" @click="toggleArchive">{{ draft.archived ? 'Restore Prompt' : 'Archive Prompt' }}</button>
              </div>
            </div>
            <p v-if="isFinalScore" id="jpx2-guard-help" class="jpx2-help jpx2-final-help">{{ finalScoreHelp }}</p>
            <p v-else-if="isDescriptionCheck" id="jpx2-guard-help" class="jpx2-help jpx2-description-check-help">{{ descriptionCheckHelp }}</p>
            <p v-else-if="isInUse" id="jpx2-guard-help" class="jpx2-help jpx2-in-use-help">{{ inUseHelp }}</p>
            <div v-if="guardBlocks.length" class="jpx2-run-issues">
              <strong>Before you save</strong>
              <ul class="jpx2-issues-list"><li v-for="issue in guardBlocks" :key="issue">{{ issue }}</li></ul>
            </div>
          </section>

          <section class="jpx2-frame jpx2-panel" aria-labelledby="jpx2-context-heading">
            <h2 id="jpx2-context-heading" class="jpx2-panel-title">context template</h2>
            <div v-if="!draft.archived" class="jpx2-toolbar jpx2-context-tools">
              <span class="jpx2-meta">Insert at cursor</span>
              <button v-for="pill in PILLS" :key="pill.token" type="button" class="jpx2-pill jpx2-pill-btn" @mousedown.prevent @click="insertPill(pill.token)">+ {{ pill.label }}</button>
              <button v-if="editingMarkdown" type="button" class="jpx2-btn jpx2-edge" @click="showPills">Show pills</button>
              <button v-else ref="contextMode" type="button" class="jpx2-btn jpx2-edge" @click="editContext">Edit Markdown</button>
            </div>
            <textarea v-show="editingMarkdown && !draft.archived" ref="markdown" v-model="draft.context"
              class="jpx2-input jpx2-markdown" rows="5" aria-label="Context template Markdown" spellcheck="false"></textarea>
            <pre v-if="!editingMarkdown || draft.archived" class="jpx2-source" aria-label="Context template"><template v-for="(part, index) in contextParts" :key="index"><span v-if="isPill(part)" class="jpx2-pill">{{ part }}</span><template v-else>{{ part }}</template></template><span v-if="!draft.context" class="jpx2-meta">Empty context template</span></pre>
            <p class="jpx2-help">Job inserts the Job's Description, or the selected input in a Description Check Preview. Job Metadata inserts the details from its latest Intake submission. Outlet inserts the Judgments of the Prompts in use, for a Final Score Prompt. Profile and Candidate Preferences insert the corresponding Candidate documents. Job is required to use a Prompt in the Pipeline. All are saved as literal placeholders.</p>
          </section>

          <section class="jpx2-frame jpx2-questions" aria-labelledby="jpx2-questions-heading">
            <h2 id="jpx2-questions-heading" class="jpx2-panel-title">questions · {{ draft.questions.length }}</h2>
            <p v-if="!draft.questions.length" class="jpx2-empty">You can save a Prompt with zero questions. Add one to try it on a Job.</p>
            <ol v-else class="jpx2-question-list">
              <li v-for="(question, index) in draft.questions" :key="question.id" class="jpx2-question">
                <div class="jpx2-question-row">
                  <button :ref="element => bindQuestion(question.id, element)" type="button" class="jpx2-question-open"
                    :aria-expanded="openQuestion === question.id" :aria-controls="'jpx2-question-' + question.id"
                    @click="openQuestion = openQuestion === question.id ? undefined : question.id">
                    <span class="jpx2-ordinal">{{ String(index + 1).padStart(2, '0') }}</span>
                    <span class="jpx2-question-summary">
                      <strong class="jpx2-question-name" :title="question.instructions">{{ (openQuestion === question.id ? question.instructions.trim() : questionLabel(question)) || 'New question' }}</strong>
                      <span v-if="openQuestion !== question.id && question.displayName?.trim()" class="jpx2-question-full">{{ question.instructions }}</span>
                      <span class="jpx2-question-meta">
                        <span>{{ kinds[question.kind] }}</span>
                        <span v-if="ruleLabel(question)" class="jpx2-rule">{{ ruleLabel(question) }}</span>
                        <span>{{ question.kind === 'noul' ? `threshold ${question.threshold.toFixed(2)}` : plural(question.criteria.length, question.kind === 'score' ? 'level' : 'option') }}</span>
                        <span v-if="questionIssue(question)" class="jpx2-rule">{{ questionIssue(question) }}</span>
                      </span>
                    </span>
                    <span class="jpx2-caret" aria-hidden="true">{{ openQuestion === question.id ? '−' : '+' }}</span>
                  </button>
                </div>
                <div v-show="openQuestion === question.id" :id="'jpx2-question-' + question.id" class="jpx2-question-body">
                  <fieldset class="jpx2-fieldset" :disabled="draft.archived">
                    <label class="jpx2-field">
                      <span class="jpx2-label">Instructions</span>
                      <textarea :id="'jpx2-instructions-' + question.id" v-model="question.instructions" class="jpx2-input" rows="2"
                        :aria-invalid="!question.instructions.trim()"></textarea>
                    </label>
                    <label class="jpx2-field">
                      <span class="jpx2-label">Display name <span class="jpx2-meta">(optional)</span></span>
                      <input v-model="question.displayName" class="jpx2-input" aria-label="Display name"
                        :placeholder="questionLabel({ ...question, displayName: '' })">
                    </label>
                    <template v-if="question.kind === 'noul'">
                      <div class="jpx2-pair">
                        <label class="jpx2-field"><span class="jpx2-label">Yes description <span class="jpx2-meta">(optional)</span></span><input v-model="question.yes" class="jpx2-input"></label>
                        <label class="jpx2-field"><span class="jpx2-label">No description <span class="jpx2-meta">(optional)</span></span><input v-model="question.no" class="jpx2-input"></label>
                      </div>
                      <label class="jpx2-check"><input v-model="question.dealBreaker" class="jpx2-check-input" type="checkbox"> No is a deal breaker</label>
                      <p v-if="question.dealBreaker" class="jpx2-help">Ask what the Job must have. A no hides it when Hide deal breakers is on.</p>
                      <details class="jpx2-advanced">
                        <summary class="jpx2-disclosure">Advanced</summary>
                        <label class="jpx2-slider">
                          <span>JEV noul threshold <strong>{{ question.threshold.toFixed(2) }}</strong></span>
                          <input v-model.number="question.threshold" class="jpx2-range" type="range" min="0" max="1" step="0.01"
                            aria-label="JEV noul threshold" :aria-describedby="'jpx2-threshold-help-' + question.id">
                        </label>
                        <p :id="'jpx2-threshold-help-' + question.id" class="jpx2-help">At or above the threshold resolves to yes. Save to apply it to the Inbox and to previews.</p>
                      </details>
                    </template>
                    <label class="jpx2-check"><input v-model="question.excludeFromFinalScore" class="jpx2-check-input" type="checkbox" aria-label="Exclude from Final Score">
                      Exclude from Final Score
                      <span class="jpx2-tooltip-anchor">
                        <button type="button" class="jpx2-info" aria-label="About Exclude from Final Score" :aria-describedby="'jpx2-exclude-help-' + question.id">i</button>
                        <span :id="'jpx2-exclude-help-' + question.id" role="tooltip" class="jpx2-tooltip">Some questions can skew the Final Score. If you created a question mainly to filter the Inbox, turn this on to hide it and its answer from the Final Score Prompt. The question still works as an Inbox filter.</span>
                      </span>
                    </label>
                    <template v-if="question.kind !== 'noul'">
                      <p class="jpx2-label">{{ question.kind === 'score' ? 'Levels, lowest to highest' : 'Options' }}</p>
                      <div v-for="(item, itemIndex) in question.criteria" :key="item.id" class="jpx2-criterion">
                        <label class="jpx2-criterion-label">
                          <span class="jpx2-ordinal">{{ itemIndex + 1 }}</span>
                          <input v-model="item.name" class="jpx2-input"
                            :aria-label="question.kind === 'score' ? 'Level ' + (itemIndex + 1) + ' description' : 'Option ' + (itemIndex + 1) + ' name'"
                            :placeholder="question.kind === 'score' ? 'Level description' : 'Option name'">
                        </label>
                        <input v-if="question.kind === 'choice'" v-model="item.description" class="jpx2-input"
                          :aria-label="'Option ' + (itemIndex + 1) + ' description'" placeholder="Description (optional)">
                        <button v-if="!draft.archived" type="button" class="jpx2-btn" :disabled="question.criteria.length === 1"
                          :aria-label="'Remove ' + (question.kind === 'score' ? 'level ' : 'option ') + (itemIndex + 1)"
                          @click="question.criteria.splice(itemIndex, 1)">×</button>
                      </div>
                      <button v-if="!draft.archived" type="button" class="jpx2-btn"
                        :disabled="question.criteria.length >= (question.kind === 'score' ? 10 : 255)"
                        @click="question.criteria.push(criterion())">+ Add {{ question.kind === 'score' ? 'level' : 'option' }}</button>
                    </template>
                  </fieldset>
                  <div v-if="!draft.archived" class="jpx2-toolbar jpx2-question-actions">
                    <button type="button" class="jpx2-btn" :disabled="index === 0" @click="moveQuestion(index, -1)">↑ Move up</button>
                    <button type="button" class="jpx2-btn" :disabled="index === draft.questions.length - 1" @click="moveQuestion(index, 1)">↓ Move down</button>
                    <button type="button" class="jpx2-btn jpx2-quiet-btn jpx2-edge" @click="removeQuestion(index)">Remove question</button>
                  </div>
                </div>
              </li>
            </ol>
            <div v-if="!draft.archived" class="jpx2-toolbar jpx2-add-row">
              <select id="jpx2-add-kind" v-model="addingKind" class="jpx2-input jpx2-select" aria-label="New question type">
                <option v-for="(label, kind) in kinds" :key="kind" :value="kind" :disabled="isFinalScore && kind !== 'score'">{{ label }}</option>
              </select>
              <button type="button" class="jpx2-btn" @click="addQuestion">+ Add question</button>
            </div>
          </section>
          <p class="jpx2-notice" role="status">{{ notice }}</p>
        </div>

        <div id="review" class="jpx2-review">
          <section id="jpx2-station" class="jpx2-frame jpx2-panel jpx2-station" aria-labelledby="jpx2-preview-heading" tabindex="-1">
            <h2 id="jpx2-preview-heading" class="jpx2-panel-title">try on jobs</h2>
            <div class="jpx2-picker-row">
              <div class="jpx2-field">
                <label for="jpx2-group" class="jpx2-label">Job group</label>
                <select id="jpx2-group" v-model="group" class="jpx2-input" :disabled="running" @change="changeGroup">
                  <option v-for="(label, value) in groupLabels" :key="value" :value="value">{{ label }}</option>
                </select>
              </div>
              <div class="jpx2-field">
                <label for="jpx2-job" class="jpx2-label">Preview Job</label>
                <select id="jpx2-job" v-model="jobUrl" class="jpx2-input" :disabled="allInGroup || running" aria-describedby="jpx2-job-note"
                  @change="pipelineResult = undefined; pipelineGroup = undefined">
                  <option v-for="job in jobs" :key="job.url" :value="job.url">{{ job.company?.trim() || 'Company not given' }} - {{ job.title?.trim() || job.url }}</option>
                </select>
                <p id="jpx2-job-note" class="jpx2-picker-note">{{ jobNote }}</p>
              </div>
            </div>
            <div class="jpx2-preview-options">
              <label class="jpx2-check">
                <input v-model="previewAll" class="jpx2-check-input" type="checkbox" :disabled="group === 'examples'"> Preview Pipeline
              </label>
              <label class="jpx2-check">
                <input v-model="allInGroup" class="jpx2-check-input" type="checkbox" :disabled="!jobs.length"> Run on every Job in this group
              </label>
              <fieldset class="seg" :disabled="!checkPreview || running" aria-label="Description Check input">
                <label><input v-model="checkInput" type="radio" name="jpx2-description-input" value="intake"> Intake description</label>
                <label><input v-model="checkInput" type="radio" name="jpx2-description-input" value="page"> Job Page</label>
                <label><input v-model="checkInput" type="radio" name="jpx2-description-input" value="auto"> Auto</label>
              </fieldset>
            </div>
            <p v-if="previewDocuments.length" class="jpx2-help">Running this preview sends your {{ previewDocuments.join(' and ') }} to JEV for Prompts that use them.</p>
            <button type="button" class="jpx2-btn jpx2-primary jpx2-run" :disabled="running || pickerLoading || dirty || !targetJobs.length || !previewPrompts.length || !!previewIssues.length"
              @click="runPreview">{{ runLabel }}</button>
            <p v-if="dirty" class="jpx2-help jpx2-save-note">Save before previewing</p>
            <div v-if="previewIssues.length" class="jpx2-run-issues">
              <strong>Before you run</strong>
              <ul class="jpx2-issues-list"><li v-for="issue in previewIssues" :key="issue">{{ issue }}</li></ul>
            </div>
            <p v-if="!previewPrompts.length" class="jpx2-help">{{ previewAll ? 'Bind an ordinary Prompt in Pipeline first.' : 'Restore this Prompt to run it again.' }}</p>
            <p v-if="previewError" class="jpx2-run-issues" role="alert">{{ previewError }}</p>
            <p v-for="problem in runProblems" :key="problem.promptId" class="jpx2-run-issues" role="alert">
              <strong>{{ promptTitle(problem.promptId) }} was not used in this JEV batch</strong> · {{ problem.reason }}
            </p>
            <p v-if="batchLimit" class="jpx2-run-issues" role="alert">
              <strong>{{ rateLimitNotice(batchLimit.retryAt, batchLimit.probing, 'retry') }}</strong> · {{ batchLimit.unattempted }} not attempted
            </p>
            <div v-if="previewAll && pipelineGroup" class="jpx2-result" aria-live="polite">
              <div class="jpx2-result-header"><JudgmentModeSwitch debug /></div>
              <p v-if="pipelineGroup.rateLimit" class="jpx2-run-issues" role="alert">
                <strong>{{ rateLimitNotice(pipelineGroup.rateLimit.retryAt, pipelineGroup.rateLimit.probing, pipelineGroup.rateLimit.continuing ? 'continuing' : 'retry') }}</strong>
                · {{ pipelineGroup.rateLimit.unattempted }} not attempted
              </p>
              <p class="jpx2-help">{{ pipelineSummary }}</p>
              <template v-for="entry in pipelineGroup.entries" :key="entry.url">
                <p v-if="entry.pending?.pendingReason === 'jev' && entry.pending.retryAt" class="jpx2-run-issues" role="alert">
                  <strong>{{ entry.name }}</strong> · {{ rateLimitNotice(entry.pending.retryAt, entry.pending.probing === true, 'continuing') }}
                </p>
                <p v-else-if="entry.pending" class="jpx2-help">{{ entry.name }} · Pipeline deferred; this Job will resume when its Job Page can be fetched.</p>
                <p v-else-if="entry.interrupted" class="jpx2-run-issues" role="alert">{{ entry.name }} · Pipeline interrupted; no new outcome was published.</p>
                <template v-else-if="entry.detail">
                  <p v-if="entry.pipelineError" class="jpx2-run-issues" role="alert"><strong>{{ entry.name }}</strong> · Pipeline stopped · {{ entry.pipelineError }}</p>
                  <JobRow :job="entry.detail.job" :lines="judgmentLines(entry.detail.judgments)" view="judgment" static link />
                  <template v-if="judgmentMode !== 'inbox'">
                    <JobPipelineDebug v-if="judgmentMode === 'debug'" :debug="entry.detail.debug" :state="entry.detail.job.state" />
                    <p v-if="entry.detail.job.state === 'Unchecked'" class="judgment-unusable">Unchecked · This Job has no checked description yet, so it cannot be judged.</p>
                    <p v-else-if="entry.detail.job.state === 'Invalid'" class="judgment-unusable">Invalid · Its Job Page has no usable description, so it is never judged.</p>
                    <p v-else-if="!entry.detail.judgments.length" class="judgment-unusable missing">No Prompts are in use. Bind an ordinary Prompt on the Pipeline screen.</p>
                    <JudgmentDebugTable v-else :judgments="entry.detail.judgments.filter(judgment => !judgment.finalScore)" />
                  </template>
                </template>
              </template>
              <p v-if="judgmentMode === 'inbox' && pipelineGroup.entries.some(entry => entry.detail)" class="jpx2-help">How these Jobs read in the Inbox.</p>
            </div>
            <div v-else-if="previewAll && pipelineResult" class="jpx2-result" aria-live="polite">
              <div class="jpx2-result-header"><JudgmentModeSwitch debug /></div>
              <JobRow :job="pipelineResult.detail.job" :lines="judgmentLines(pipelineResult.detail.judgments)" view="judgment" static link />
              <template v-if="judgmentMode === 'inbox'">
                <p class="jpx2-help">How this Job reads in the Inbox.</p>
              </template>
              <template v-else>
                <JobPipelineDebug v-if="judgmentMode === 'debug'" :debug="pipelineResult.detail.debug" :state="pipelineResult.detail.job.state" />
                <p v-if="pipelineResult.detail.job.state === 'Unchecked'" class="judgment-unusable">Unchecked · This Job has no checked description yet, so it cannot be judged.</p>
                <p v-else-if="pipelineResult.detail.job.state === 'Invalid'" class="judgment-unusable">Invalid · Its Job Page has no usable description, so it is never judged.</p>
                <p v-else-if="!pipelineResult.detail.judgments.length" class="judgment-unusable missing">No Prompts are in use. Bind an ordinary Prompt on the Pipeline screen.</p>
                <JudgmentDebugTable v-else :judgments="pipelineResult.detail.judgments.filter(judgment => !judgment.finalScore)" />
              </template>
            </div>
            <div v-else-if="!previewAll && hasPreviewResults && previewRows.length" class="jpx2-result" aria-live="polite">
              <div class="jpx2-result-header">
                <dl class="jpx2-counters" role="status">
                  <div><dt>answered</dt><dd class="num">{{ previewCounts.answered }}</dd></div>
                  <div><dt>reused</dt><dd class="num">{{ previewCounts.reused }}</dd></div>
                  <div><dt>failed</dt><dd class="num">{{ previewCounts.failed }}</dd></div>
                  <div v-if="previewCounts.skipped"><dt>skipped</dt><dd class="num">{{ previewCounts.skipped }}</dd></div>
                  <div><dt>Unchecked</dt><dd class="num">{{ previewCounts.unchecked }}</dd></div>
                  <div><dt>Invalid</dt><dd class="num">{{ previewCounts.invalid }}</dd></div>
                </dl>
                <JudgmentModeSwitch />
              </div>
              <template v-for="row in previewRows" :key="row.job.url">
                <template v-for="group in row.groups" :key="group.prompt.id">
                  <p v-if="group.outcome?.status === 'Rate limited'" class="jpx2-run-issues" role="alert">
                    <strong>{{ rateLimitNotice(group.outcome.retryAt, group.outcome.probing, 'retry') }}</strong>
                    <template v-if="previewRows.length > 1"> · {{ jobName(row.job) }}</template>
                  </p>
                  <p v-else-if="group.outcome?.status === 'Failed'" class="jpx2-run-issues" role="alert">
                    <strong>JEV call failed</strong> · <template v-if="previewRows.length > 1">{{ jobName(row.job) }} · </template><template v-if="row.groups.length > 1">{{ group.prompt.title }} · </template>{{ group.outcome.reason }} No Judgment was saved for this call.
                  </p>
                  <p v-else-if="group.judgment.lastFailure" class="jpx2-run-issues" role="alert">
                    <strong>No Judgment was saved for this call.</strong> <template v-if="previewRows.length > 1">{{ jobName(row.job) }} · </template><template v-if="row.groups.length > 1">{{ group.prompt.title }} · </template>{{ group.judgment.lastFailure.reason }} · {{ fmtUtcTimestamp(group.judgment.lastFailure.failedAt) }}
                  </p>
                  <p v-else-if="group.outcome?.status === 'Not judged'" class="jpx2-run-issues" role="alert">
                    <strong>{{ checkPreview && checkInput === 'auto' ? 'Auto Description Check stopped' : 'No JEV call was made' }}</strong> · <template v-if="previewRows.length > 1">{{ jobName(row.job) }} · </template><template v-if="row.groups.length > 1">{{ group.prompt.title }} · </template>{{ group.outcome.reason }}
                  </p>
                  <p v-else-if="group.outcome && group.outcome.status !== 'Answered'" class="jpx2-help">
                    <template v-if="previewRows.length > 1">{{ jobName(row.job) }} · </template><template v-if="row.groups.length > 1">{{ group.prompt.title }} · </template>{{ group.outcome.status }} · {{ group.outcome.reason }}
                  </p>
                </template>
              </template>
              <template v-if="judgmentMode === 'inbox'">
                <div class="preview-row">
                  <JobRow v-for="row in previewRows" :key="row.job.url" :job="row.job" :lines="row.lines" view="judgment" static link />
                </div>
                <p class="jpx2-help">{{ previewRows.length > 1
                  ? (previewAll ? 'How these Jobs read in the Inbox.' : 'How these Jobs read in the Inbox, with this Prompt’s answers only.')
                  : (previewAll ? 'How this Job reads in the Inbox.' : 'How this Job reads in the Inbox, with this Prompt’s answers only.') }}</p>
              </template>
              <template v-else>
                <section v-for="row in previewRows" :key="row.job.url" class="jpx2-result-job">
                  <h3 v-if="previewRows.length > 1" class="jpx2-job-heading">
                    <RouterLink v-if="row.job.id" :to="`/judgment/${row.job.id}`">{{ jobName(row.job) }}</RouterLink>
                    <template v-else>{{ jobName(row.job) }}</template>
                  </h3>
                  <p v-else-if="row.job.id" class="jpx2-job-heading">
                    <RouterLink :to="`/judgment/${row.job.id}`">{{ jobName(row.job) }}</RouterLink>
                  </p>
                  <section v-for="group in row.groups" :key="group.prompt.id" class="jpx2-result-group">
                    <component :is="previewRows.length > 1 ? 'h4' : 'h3'" v-if="row.groups.length > 1" class="jpx2-group-title">{{ group.prompt.title || 'Untitled Prompt' }}</component>
                    <JudgmentDebugTable :judgments="[group.judgment]" />
                    <template v-if="group.outcome?.status === 'Answered'">
                      <details class="jpx2-expanded">
                        <summary class="jpx2-disclosure">JEV payload <code>state</code></summary>
                        <pre class="jpx2-expanded-text">{{ group.outcome.state }}</pre>
                      </details>
                      <details class="jpx2-expanded">
                        <summary class="jpx2-disclosure">Raw JEV answers</summary>
                        <pre class="jpx2-expanded-text">{{ JSON.stringify({ model: group.outcome.model, answers: group.outcome.answers }, null, 2) }}</pre>
                      </details>
                    </template>
                  </section>
                </section>
              </template>
            </div>
            <p v-else class="jpx2-help">A preview sends the Job description and your questions to JEV if there is no matching answer. Its answers count in the Inbox like a Run's.</p>
          </section>
        </div>
      </div>
    </div>
  </AppLayout>
</template>
