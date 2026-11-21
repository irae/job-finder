<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { ListedJob as BaseJob } from '../src/jobs/job.ts';
import type { Prompt } from '../src/judgment/prompt.ts';
import type { CompactJudgment } from '../src/store/judgments.ts';
import { judgmentLines, judgmentSummary } from './answers.ts';
import AppLayout from './AppLayout.vue';
import JudgmentLines from './JudgmentLines.vue';
import PageHeader from './PageHeader.vue';
import { archive, changes, restore, saveViewSettings, setFlags, settingsQuery, sorts, viewSettings } from './triage.ts';

type ListedJob = BaseJob & { judgments: CompactJudgment[] };
type JobsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; jobs: ListedJob[]; prompts: Prompt[] };

const state = ref<JobsState>({ status: 'loading' });
const route = useRoute();
const view = computed(() => route.meta.view as string);
const viewTitle = computed(() => view.value[0]!.toUpperCase() + view.value.slice(1));
const settings = ref(viewSettings(view.value));
const filterQuery = () => `view=${view.value}${settingsQuery(settings.value)}`;

function setFilter() {
  saveViewSettings(view.value, settings.value);
  void loadJobs();
}

function stateLabel(job: ListedJob) {
  const state = job.state === 'Invalid' ? 'Invalid · its Job Page has no usable description'
    : job.state === 'Not fetched' ? 'Not fetched · no Job Page yet' : job.incomplete ? 'Not judged' : '';
  return [state, view.value === 'archived' && !job.archived ? 'Not archived' : ''].filter(Boolean).join(' · ');
}
const starError = ref('');

async function act(action: () => Promise<void>) {
  starError.value = '';
  try { await action(); }
  catch (error) { starError.value = error instanceof Error ? error.message : 'Could not update Job'; }
}
const newestPosted = computed(() => state.value.status === 'ready'
  ? state.value.jobs.reduce<string | null>((newest, job) => job.postedAt && (!newest || job.postedAt > newest) ? job.postedAt : newest, null) : null);
const postedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

let request = 0;
async function loadJobs(silent = false) {
  const current = ++request;
  if (!silent || state.value.status !== 'ready') state.value = { status: 'loading' };
  try {
    const response = await fetch(`/api/jobs?${filterQuery()}`);
    if (!response.ok) throw new Error('Could not load Jobs');
    const { jobs, prompts = [] } = await response.json() as { jobs: ListedJob[]; prompts?: Prompt[] };
    if (!Array.isArray(jobs)) throw new Error('Expected a Jobs collection');
    if (current === request) state.value = { status: 'ready', jobs, prompts };
  } catch {
    if (current === request) state.value = { status: 'error' };
  }
}

onMounted(() => loadJobs());
watch(view, () => { settings.value = viewSettings(view.value); void loadJobs(); });
watch(changes, () => loadJobs(true));
onUnmounted(() => { request++; });

function lines(job: ListedJob) {
  if (state.value.status !== 'ready') return [];
  const byId = new Map(job.judgments.map(judgment => [judgment.promptId, judgment]));
  return judgmentLines(state.value.prompts.flatMap(prompt => {
    const judgment = byId.get(prompt.id);
    return judgment ? [{ ...judgment, prompt }] : [];
  }));
}
</script>

<template>
  <AppLayout>
    <PageHeader :title="viewTitle">
      <template v-if="state.status === 'ready'">
        {{ state.jobs.length }} {{ state.jobs.length === 1 ? 'Job' : 'Jobs' }}<template v-if="newestPosted">
          · newest posted <time :datetime="newestPosted">{{ postedDate.format(new Date(newestPosted)) }}</time>
        </template>
      </template>
      <template v-else>Jobs received through Intake</template>
    </PageHeader>

      <div class="jobs-filter">
        <label><input v-model="settings.hideDealBreakers" class="hide-deal-breakers" type="checkbox" :disabled="state.status === 'loading'" @change="setFilter"> Hide deal breakers</label>
        <label><input v-model="settings.incomplete" class="show-incomplete" type="checkbox" :disabled="state.status === 'loading'" @change="setFilter"> Show jobs with incomplete data</label>
        <label>Sort by <select v-model="settings.sort" class="jobs-sort" :disabled="state.status === 'loading'" @change="setFilter">
          <option v-for="(label, sort) in sorts" :key="sort" :value="sort">{{ label }}</option>
        </select></label>
      </div>
      <p v-if="starError" role="alert">{{ starError }}</p>
      <section class="panel" aria-labelledby="list-title">
        <h2 id="list-title" class="panel-title">
          all jobs<template v-if="state.status === 'ready' && state.jobs.length"> · {{ state.jobs.length }} · by {{ sorts[settings.sort].toLowerCase() }}</template>
        </h2>
        <p v-if="state.status === 'loading'" class="panel-message" role="status">Loading Jobs…</p>
        <div v-else-if="state.status === 'error'" class="panel-message">
          <p role="alert"><strong>Couldn’t load Jobs.</strong> Make sure the Job Finder server is running, then try again.</p>
          <button class="retry" type="button" @click="loadJobs()">Try again</button>
        </div>
        <div v-else-if="!state.jobs.length" class="panel-message" role="status">
          <p v-if="settings.hideDealBreakers || !settings.incomplete"><strong>No Jobs match these filters.</strong> Turn on Show jobs with incomplete data, or turn off Hide deal breakers, to see more Jobs. <template v-if="view === 'starred'">Star a Job to add it here.</template><template v-else-if="view === 'archived'">Archive a Job to add it here.</template></p>
          <p v-else-if="view === 'starred'"><strong>No Starred Jobs yet.</strong> Star a Job to see it here.</p>
          <p v-else-if="view === 'archived'"><strong>No Archived Jobs yet.</strong> Archive a Job to see it here.</p>
          <p v-else><strong>No Jobs yet.</strong> Jobs will appear here after they’re submitted through Intake. Reload this page to check for new Jobs.</p>
        </div>
        <table v-else class="jobs-table" role="table" aria-labelledby="list-title">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Title and posting link</th>
              <th role="columnheader" scope="col" class="company-heading">Company</th>
              <th role="columnheader" scope="col" class="posted-heading" :aria-sort="settings.sort === 'posted' ? 'descending' : undefined">Date posted</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            <tr v-for="job in state.jobs" :key="job.url" role="row" :class="{ 'is-unread': !job.read }">
              <td class="job-title" role="cell">
                <button class="star-toggle" type="button" :aria-pressed="job.starred"
                  :aria-label="`${job.starred ? 'Unstar' : 'Star'} ${job.title?.trim() || job.url}`" @click="act(() => setFlags(job, { starred: !job.starred }))">{{ job.starred ? '★' : '☆' }}</button>
                <span v-if="job.finalScore !== null" class="final-score" :class="{ 'is-stale': job.finalScoreStale }" :title="job.finalScoreStale ? 'Final Score, partly from Stale answers' : 'Final Score'">{{ job.finalScore }}</span>
                <RouterLink class="detail-link" :to="`/${view}/${job.id}`" :class="{ missing: !job.title?.trim() }">{{ job.title?.trim() || 'Title not given' }}</RouterLink>
                <a class="posting-link posting-url" :href="job.url" target="_blank" rel="noreferrer" @click="act(() => setFlags(job, { read: true }))">
                  {{ job.url }}<span class="visually-hidden"> (opens in a new tab)</span>
                </a>
                <span v-if="stateLabel(job)" class="job-state">{{ stateLabel(job) }}</span>
                <span class="row-actions">
                  <button class="read-toggle" type="button" @click="act(() => setFlags(job, { read: !job.read }))">{{ job.read ? 'Mark unread' : 'Mark read' }}</button>
                  <button v-if="job.archived" type="button" :aria-label="`Restore ${job.title?.trim() || job.url}`" @click="act(() => restore(job))">Restore</button>
                  <button v-else type="button" :aria-label="`Archive ${job.title?.trim() || job.url}`" @click="act(() => archive(job))">Archive</button>
                </span>
                <JudgmentLines v-if="view === 'starred'" :lines="lines(job)" />
                <span v-else-if="judgmentSummary(job.judgments)" class="judgment-summary">{{ judgmentSummary(job.judgments) }}</span>
              </td>
              <td class="company" role="cell">
                <span :class="{ missing: !job.company?.trim() }">{{ job.company?.trim() || 'Company not given' }}</span>
              </td>
              <td class="posted" role="cell">
                <span class="posted-label" aria-hidden="true">Date posted </span>
                <time v-if="job.postedAt" :datetime="job.postedAt">{{ postedDate.format(new Date(job.postedAt)) }}</time>
                <span v-else class="missing">Not provided</span>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
  </AppLayout>
</template>
