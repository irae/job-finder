<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { ListedJob as BaseJob } from '../src/jobs/job.ts';
import type { Prompt } from '../src/judgment/prompt.ts';
import type { CompactJudgment } from '../src/store/judgments.ts';
import { judgmentLines } from './answers.ts';
import AppLayout from './AppLayout.vue';
import { jobName, plural } from './format.ts';
import JobRow from './JobRow.vue';
import PageHeader from './PageHeader.vue';
import { archive, changes, refreshCounts, requestJudgment, restore, saveSharedFilterSettings, saveViewSettings, setFlags, settingsQuery, showToast, sorts, viewSettings } from './triage.ts';

type ListedJob = BaseJob & { judgments: CompactJudgment[] };
type Page = { jobs: ListedJob[]; total: number; hasMore: boolean; nextOffset: number | null; inbox: { total: number; unread: number; stale: number; notScored: number }; result: { stale: number; notScored: number }; prompts: Prompt[] };
type JobsState = { status: 'loading' } | { status: 'error' } | ({ status: 'ready' } & Page);
type Mode = 'missing' | 'stale';

const pageSize = 50;
const state = ref<JobsState>({ status: 'loading' });
const more = ref<'idle' | 'loading' | 'error'>('idle');
const judging = reactive<Record<string, Mode>>({});
const route = useRoute();
const view = computed(() => route.meta.view as string);
const viewTitle = computed(() => view.value[0]!.toUpperCase() + view.value.slice(1));
const settings = ref(viewSettings(view.value));
const filterPrompts = ref<Prompt[] | null>(null);
const filterLoading = ref(false);
const filterQuestions = computed(() => filterPrompts.value ?? (state.value.status === 'ready' ? state.value.prompts : []));
const activeQuestionFilters = computed(() => Object.entries(settings.value.questionFilters).flatMap(([key, answer]) => {
  const [promptId, questionId] = key.split(':').map(Number);
  const question = filterQuestions.value.find(prompt => prompt.id === promptId)?.questions.find(question => question.id === questionId && question.kind === 'noul');
  return question ? [{ key, answer, label: question.displayName || question.instructions }] : [];
}));
const filterCount = computed(() => Number(settings.value.hideDealBreakers) + Number(settings.value.incomplete) + activeQuestionFilters.value.length);
const list = ref<HTMLOListElement | null>(null);
const sentinel = ref<HTMLElement | null>(null);

function setFilter() {
  saveViewSettings(view.value, settings.value);
  void loadJobs(true);
}

function setSharedFilters() {
  saveSharedFilterSettings(settings.value);
  void loadJobs(true);
}

let filterLoadRequest = 0;
async function filterPopupToggled(event: Event) {
  if (!(event.target instanceof HTMLDetailsElement) || !event.target.open) return;
  const loadRequest = ++filterLoadRequest;
  const current = ++questionListRequest;
  filterLoading.value = true;
  try {
    const [promptsResponse, pipelineResponse] = await Promise.all([fetch('/api/prompts'), fetch('/api/pipeline')]);
    if (!promptsResponse.ok || !pipelineResponse.ok) return;
    const [prompts, pipeline] = await Promise.all([promptsResponse.json() as Promise<Prompt[]>, pipelineResponse.json() as Promise<{ inUsePromptIds: number[] }>]);
    const inUse = new Set(pipeline.inUsePromptIds);
    if (current === questionListRequest) filterPrompts.value = prompts.filter(prompt => inUse.has(prompt.id) && !prompt.archived);
  } catch {} finally {
    if (loadRequest === filterLoadRequest) filterLoading.value = false;
  }
}

const starError = ref('');
async function act(action: () => Promise<void>) {
  starError.value = '';
  try { await action(); }
  catch (error) { starError.value = error instanceof Error ? error.message : 'Could not update Job'; }
}

async function fetchPage(offset: number, limit: number): Promise<Page> {
  const response = await fetch(`/api/jobs?view=${view.value}${settingsQuery(settings.value)}&limit=${limit}&offset=${offset}`);
  if (!response.ok) throw new Error('Could not load Jobs');
  const body = await response.json() as Partial<Page> & { jobs: ListedJob[] };
  if (!Array.isArray(body.jobs)) throw new Error('Expected a Jobs collection');
  const total = body.total ?? offset + body.jobs.length;
  return {
    jobs: body.jobs, total, hasMore: body.hasMore ?? false, nextOffset: body.nextOffset ?? null,
    inbox: body.inbox ?? { total, unread: body.jobs.filter(job => !job.read).length, stale: 0, notScored: 0 }, result: body.result ?? { stale: 0, notScored: 0 }, prompts: body.prompts ?? [],
  };
}

let request = 0;
let questionListRequest = 0;
function applyPage(page: Page, questionVersion: number) {
  state.value = { status: 'ready', ...page };
  if (questionVersion === questionListRequest) filterPrompts.value = page.prompts;
}

async function loadJobs(silent = false) {
  const current = ++request;
  const questionVersion = ++questionListRequest;
  more.value = 'idle';
  const ready = state.value.status === 'ready' ? state.value : null;
  const limit = silent && ready ? Math.max(pageSize, ready.jobs.length) : pageSize;
  if (!silent || !ready) state.value = { status: 'loading' };
  try {
    const page = await fetchPage(0, limit);
    if (current === request) applyPage(page, questionVersion);
  } catch {
    if (current === request) state.value = { status: 'error' };
  }
}

async function loadMore() {
  const ready = state.value.status === 'ready' ? state.value : null;
  if (!ready?.hasMore || ready.nextOffset === null || more.value === 'loading' || placing) return;
  const current = request;
  const questionVersion = ++questionListRequest;
  more.value = 'loading';
  try {
    const page = await fetchPage(ready.nextOffset, pageSize);
    if (current !== request || state.value.status !== 'ready') return;
    const known = new Set(state.value.jobs.map(job => job.id));
    applyPage({ ...state.value, ...page, jobs: [...state.value.jobs, ...page.jobs.filter(job => !known.has(job.id))] }, questionVersion);
    more.value = 'idle';
    await nextTick();
    rewatch();
  } catch {
    if (current === request) more.value = 'error';
  }
}

let observer: IntersectionObserver | null = null;
function rewatch() {
  if (!observer || !sentinel.value) return;
  observer.unobserve(sentinel.value);
  observer.observe(sentinel.value);
}

onMounted(() => {
  if (typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && more.value === 'idle') void loadMore();
    }, { rootMargin: '400px 0px' });
    if (sentinel.value) observer.observe(sentinel.value);
  }
  void loadJobs();
});
watch(sentinel, (element, previous) => {
  if (previous) observer?.unobserve(previous);
  if (element) observer?.observe(element);
});
watch(view, () => {
  settings.value = viewSettings(view.value);
  void loadJobs();
  void refreshCounts();
});
watch(changes, () => loadJobs(true));
onUnmounted(() => { request++; observer?.disconnect(); });

function lines(job: ListedJob) {
  if (state.value.status !== 'ready') return [];
  const byId = new Map(job.judgments.map(judgment => [judgment.promptId, judgment]));
  return judgmentLines(state.value.prompts.flatMap(prompt => {
    const judgment = byId.get(prompt.id);
    return judgment ? [{ ...judgment, prompt }] : [];
  }));
}

async function judge(job: ListedJob, mode: Mode) {
  if (judging[job.id]) return;
  judging[job.id] = mode;
  const report = await requestJudgment(job, mode);
  if (!report) {
    delete judging[job.id];
    return;
  }
  void refreshCounts();
  const current = ++request;
  const questionVersion = ++questionListRequest;
  more.value = 'idle';
  const loaded = state.value.status === 'ready' ? state.value.jobs.length : 0;
  let page: Page;
  try { page = await fetchPage(0, Math.max(pageSize, loaded)); }
  catch {
    delete judging[job.id];
    if (current === request) void loadJobs(true);
    return;
  }
  if (current !== request) { delete judging[job.id]; return; }
  await placeJudgedRow(job.id, jobName(job), page, current, questionVersion);
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const canAnimate = (element: Element) => typeof element.animate === 'function';

let placing = false;
async function placeJudgedRow(id: string, name: string, page: Page, current: number, questionVersion: number) {
  const items = () => [...(list.value?.children ?? [])] as HTMLElement[];
  const old = items().find(item => item.dataset.id === id);
  const index = page.jobs.findIndex(job => job.id === id);
  const apply = async () => {
    delete judging[id];
    if (current !== request) return false;
    applyPage(page, questionVersion);
    await nextTick();
    if (index < 0) showToast('check', `Pipeline finished for ${name} · it moved outside the loaded Jobs in this view`);
    return true;
  };
  const row = () => items().find(item => item.dataset.id === id);
  const restoreFocus = Boolean(old?.contains(document.activeElement));
  const focusRow = () => {
    const placed = row();
    placed?.scrollIntoView?.({ block: 'nearest' });
    if (restoreFocus) placed?.querySelector<HTMLElement>('.job-title a')?.focus({ preventScroll: true });
  };
  if (!old || !list.value || placing || reducedMotion() || !canAnimate(old)) {
    if (await apply()) focusRow();
    return;
  }
  placing = true;
  const listElement = list.value;
  listElement.classList.add('judge-placing');
  const running: Animation[] = [];
  let gap: HTMLElement | null = null;
  try {
    const fade = old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 230, fill: 'forwards' });
    running.push(fade);
    await fade.finished;
    if (!old.isConnected) return;
    const from = old.getBoundingClientRect().height;
    old.classList.add('judge-closing');
    const timing: KeyframeAnimationOptions = { duration: 640, easing: 'ease-in-out', fill: 'forwards' };
    const moves: Promise<unknown>[] = [];
    if (index >= 0) {
      gap = old.cloneNode(true) as HTMLElement;
      gap.className = 'judge-gap';
      gap.style.visibility = 'hidden';
      gap.removeAttribute('data-id');
      const nextId = page.jobs.slice(index + 1).find(job => job.id !== id)?.id;
      listElement.insertBefore(gap, items().find(item => item.dataset.id === nextId) ?? null);
      const bounds = gap.getBoundingClientRect();
      const oldAbove = Boolean(old.compareDocumentPosition(gap) & Node.DOCUMENT_POSITION_FOLLOWING);
      const target = bounds.top + scrollY - (oldAbove ? from : 0) - Math.max(85, (innerHeight - bounds.height) / 2);
      const maxTop = document.documentElement.scrollHeight - innerHeight - from;
      const opening = gap.animate([{ height: '0px' }, { height: `${bounds.height}px` }], timing);
      running.push(opening);
      moves.push(opening.finished);
      window.scrollTo?.({ top: Math.max(0, Math.min(target, maxTop)), behavior: 'smooth' });
    }
    const closing = old.animate([{ height: `${from}px` }, { height: '0px' }], timing);
    running.push(closing);
    moves.push(closing.finished);
    await Promise.all(moves);
  } catch {} finally {
    gap?.remove();
    const applied = await apply();
    for (const animation of running) animation.cancel();
    old.classList.remove('judge-closing');
    listElement.classList.remove('judge-placing');
    placing = false;
    if (applied && index >= 0) {
      focusRow();
      row()?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: 'ease-out' });
    }
  }
}
</script>

<template>
  <AppLayout>
    <PageHeader :title="viewTitle">
      <template v-if="state.status === 'ready'">
        <strong>{{ state.inbox.unread }} unread</strong> of {{ state.inbox.total }} in Inbox · {{ state.inbox.stale }} stale · {{ state.inbox.notScored }} not scored
      </template>
      <template v-else>Jobs received through Intake</template>
    </PageHeader>

    <div class="jobs-filter" :data-view="view">
      <details class="jobs-filter-popup" @toggle="filterPopupToggled">
        <summary>Filters ({{ filterCount }})</summary>
        <div class="jobs-filter-options">
          <label class="filter-checkbox"><input v-model="settings.hideDealBreakers" class="hide-deal-breakers" type="checkbox" :disabled="state.status === 'loading'" @change="setSharedFilters"> Hide deal breakers</label>
          <label class="filter-checkbox"><input v-model="settings.incomplete" class="show-incomplete" type="checkbox" :disabled="state.status === 'loading'" @change="setFilter"> Show jobs with incomplete data</label>
          <p v-if="filterLoading" role="status">Loading Questions…</p>
          <template v-else v-for="prompt in filterQuestions" :key="prompt.id">
            <label v-for="question in prompt.questions.filter(question => question.kind === 'noul')" :key="question.id">
              <span>{{ question.displayName || question.instructions }}</span>
              <select :value="settings.questionFilters[`${prompt.id}:${question.id}`] ?? 'off'" :aria-label="`Filter ${question.displayName || question.instructions}`" @change="event => {
                const value = (event.target as HTMLSelectElement).value;
                const filters = { ...settings.questionFilters };
                if (value === 'off') delete filters[`${prompt.id}:${question.id}`];
                else filters[`${prompt.id}:${question.id}`] = value as 'yes' | 'no';
                settings.questionFilters = filters;
                setSharedFilters();
              }">
                <option value="off">Off</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            </label>
          </template>
        </div>
      </details>
      <label class="sort-control">Sort by <select v-model="settings.sort" class="jobs-sort" :disabled="state.status === 'loading'" @change="setFilter">
        <option v-for="(label, sort) in sorts" :key="sort" :value="sort">{{ label }}</option>
      </select></label>
    </div>
    <p v-if="starError" role="alert">{{ starError }}</p>
    <section class="panel" aria-labelledby="list-title">
      <h2 id="list-title" class="panel-title">
        {{ view }}<template v-if="state.status === 'ready'"> · {{ state.total }} · by {{ sorts[settings.sort].toLowerCase() }}<template v-if="view === 'inbox'"> · ({{ state.result.stale }}/{{ state.result.notScored }} stale/not scored)</template></template>
      </h2>
      <p v-if="state.status === 'loading'" class="panel-message" role="status">Loading Jobs…</p>
      <div v-else-if="state.status === 'error'" class="panel-message">
        <p role="alert"><strong>Couldn’t load Jobs.</strong> Make sure the Job Finder server is running, then try again.</p>
        <button class="retry" type="button" @click="loadJobs()">Try again</button>
      </div>
      <div v-else-if="!state.jobs.length" class="panel-message" role="status">
        <p v-if="settings.hideDealBreakers || !settings.incomplete || activeQuestionFilters.length"><strong>No Jobs match these filters.</strong><template v-if="activeQuestionFilters.length"> Turn off the active Question filters in Filters.</template><template v-if="settings.hideDealBreakers"> Turn off Hide deal breakers.</template><template v-if="!settings.incomplete"> Turn on Show jobs with incomplete data in the Filters popup.</template> <template v-if="view === 'starred'">Star a Job to add it here.</template><template v-else-if="view === 'started'">Apply to a Job to add it here.</template><template v-else-if="view === 'applied'">Mark a Job Applied from its detail page to add it here.</template><template v-else-if="view === 'archived'">Archive a Job to add it here.</template></p>
        <p v-else-if="view === 'unread'"><strong>Nothing unread.</strong> Every Inbox Job has been opened or marked Read.</p>
        <p v-else-if="view === 'starred'"><strong>No Starred Jobs yet.</strong> Star a Job to see it here.</p>
        <p v-else-if="view === 'started'"><strong>No Started Jobs yet.</strong> Apply to a Job to track an application in progress.</p>
        <p v-else-if="view === 'applied'"><strong>No Applied Jobs yet.</strong> Mark a Job Applied from its detail page once you apply.</p>
        <p v-else-if="view === 'archived'"><strong>No Archived Jobs yet.</strong> Archive a Job to see it here.</p>
        <p v-else><strong>No Jobs yet.</strong> Jobs will appear here after they’re submitted through Intake. Reload this page to check for new Jobs.</p>
      </div>
      <template v-else>
        <ol ref="list" class="job-list">
          <li v-for="job in state.jobs" :key="job.id" :data-id="job.id">
            <JobRow :job="job" :lines="lines(job)" :view="view" :judging="judging[job.id] ?? null"
              @star="act(() => setFlags(job, { starred: !job.starred }))"
              @read="act(() => setFlags(job, { read: !job.read }))"
              @posting="act(() => setFlags(job, { read: true }))"
              @archive="act(() => archive(job))"
              @restore="act(() => restore(job))"
              @judge="mode => judge(job, mode)">
              <span v-if="view === 'archived' && !job.archived" class="state-chip">Not archived</span>
            </JobRow>
          </li>
        </ol>
        <div v-if="state.hasMore" ref="sentinel" class="load-more">
          <span v-if="more === 'loading'" role="status"><span class="judge-loader" aria-hidden="true"></span> Loading more Jobs…</span>
          <template v-else-if="more === 'error'">
            <span role="alert">Couldn’t load more Jobs.</span>
            <button class="retry" type="button" @click="loadMore()">Try again</button>
          </template>
          <template v-else>
            <span>Showing {{ state.jobs.length }} of {{ state.total }}</span>
            <button class="act load-more-button" type="button" @click="loadMore()">Load more</button>
          </template>
        </div>
      </template>
    </section>
  </AppLayout>
</template>
