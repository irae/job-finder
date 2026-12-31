<script setup lang="ts">
import { computed } from 'vue';
import type { ListedJob } from '../src/jobs/job.ts';
import { ratingGauges, type judgmentLines } from './answers.ts';
import AppIcon from './AppIcon.vue';
import { fmtDate, hostOf, jobName, salaryFact, shortDate, whereText } from './format.ts';
import JudgmentTags from './JudgmentTags.vue';
import RatingGauges from './RatingGauges.vue';

const props = defineProps<{
  job: ListedJob;
  lines: ReturnType<typeof judgmentLines>;
  view: string;
  static?: boolean;
  link?: boolean;
  judging?: 'missing' | 'stale' | null;
}>();
defineEmits<{ star: []; read: []; archive: []; restore: []; posting: []; judge: [mode: 'missing' | 'stale'] }>();

const interactive = computed(() => !props.static);
const name = computed(() => jobName(props.job));
const salary = computed(() => props.job.salary ? salaryFact(props.job.salary) : '');
const gauges = computed(() => ratingGauges(props.lines));
const where = computed(() => whereText(props.job));
const hasStale = computed(() => props.job.finalScoreStale || props.lines.some(line => line.state === 'Stale'));
const updatedAt = computed(() => {
  const at = props.job.descriptionUpdatedAt;
  return at && !props.job.read && Date.now() - Date.parse(at) < 7 * 86_400_000 ? at : null;
});
const canRefresh = computed(() => hasStale.value && interactive.value);
</script>

<template>
  <article class="job-row" :class="{ 'is-unread': !job.read }" :data-id="job.id">
    <span v-if="judging === 'stale' && interactive" class="score-judging" role="status">
      <span class="judge-loader" aria-hidden="true"></span> Pipeline…
    </span>
    <component :is="canRefresh ? 'button' : 'div'" v-else class="score"
      :class="{ none: job.finalScore === null, 'is-stale': hasStale, 'score-refresh': canRefresh }"
      :type="canRefresh ? 'button' : undefined"
      :aria-label="canRefresh ? `Run Pipeline to refresh Stale ${job.finalScoreStale && job.finalScore !== null ? `score ${job.finalScore}` : 'answers'} for ${name}` : undefined"
      :title="canRefresh ? 'Run Pipeline to refresh Stale answers' : hasStale ? 'Stale answers' : job.finalScore === null ? 'No Final Score' : 'Final Score'"
      @click="canRefresh && $emit('judge', 'stale')">
      <span class="score-num num"><span v-if="job.finalScore !== null" class="visually-hidden">Final Score </span>{{ job.finalScore ?? '–' }}</span>
      <span class="score-bar"><span v-if="job.finalScore !== null" :style="{ width: `${job.finalScore}%` }"></span></span>
      <span v-if="hasStale" class="score-label">stale</span>
    </component>

    <div class="job-body">
      <h3 class="job-title">
        <template v-if="!job.read"><span class="unread-dot" title="Unread"></span><span class="visually-hidden">Unread: </span></template>
        <RouterLink v-if="!static || (link && job.id)" :to="`/${view}/${job.id}`" :class="{ missing: !job.title?.trim() }">{{ job.title?.trim() ? name : 'Title not given' }}</RouterLink>
        <template v-else>{{ name }}</template>
      </h3>
      <div class="job-meta">
        <span v-if="job.company?.trim()">{{ job.company }}</span><span v-else class="missing">Company not given</span>
        <span v-if="where">{{ where }}</span>
        <span v-if="job.postedAt">Posted {{ shortDate(job.postedAt) }}</span>
        <span><a class="posting-link" :href="job.url" target="_blank" rel="noreferrer" @click="$emit('posting')">{{ hostOf(job.url) }} <AppIcon name="ext" /><span class="visually-hidden"> (opens in a new tab)</span></a></span>
      </div>
      <div class="salary-row"><small>Salary</small> <b v-if="salary">{{ salary }}</b><span v-else class="missing">Not recorded</span></div>
      <div v-if="job.closed || updatedAt" class="tags">
        <span v-if="job.closed" class="tag closed-tag tone-neutral" :title="`Close reason: ${job.closedReason}`">Closed</span>
        <span v-if="updatedAt" class="tag updated-tag tone-neutral-blue" :title="`Description updated ${fmtDate(updatedAt)}`">Updated <time :datetime="updatedAt">{{ shortDate(updatedAt) }}</time></span>
      </div>
      <JudgmentTags :lines="lines" :state="job.state" :closed="job.closed" :final-score="job.finalScore" :apply-blocker="job.applyBlocker" :apply-blocker-reason="job.applyBlockerReason" :name="name"
        :interactive="interactive" :judging="judging" @judge="$emit('judge', 'missing')" />
      <slot />
    </div>

    <div class="job-rail">
      <div v-if="!static" class="job-actions">
        <button type="button" class="act star" :aria-pressed="job.starred" :disabled="job.state === 'Invalid' && !job.closed"
          :title="job.state === 'Invalid' && !job.closed ? 'An Invalid Job cannot be Starred' : undefined" :aria-label="`${job.starred ? 'Unstar' : 'Star'} ${name}`" @click="$emit('star')">
          <AppIcon name="star" :fill="job.starred" /><span>{{ job.starred ? 'Starred' : 'Star' }}</span>
        </button>
        <button type="button" class="act read-toggle" :aria-label="`${job.read ? 'Mark unread' : 'Mark read'}: ${name}`" @click="$emit('read')">
          <AppIcon :name="job.read ? 'unread' : 'read'" /><span>{{ job.read ? 'Mark unread' : 'Mark read' }}</span>
        </button>
        <button v-if="job.archived" type="button" class="act" :aria-label="`Restore ${name}`" @click="$emit('restore')">
          <AppIcon name="restore" /><span>Restore</span>
        </button>
        <button v-else type="button" class="act" :aria-label="`Archive ${name}`" @click="$emit('archive')">
          <AppIcon name="archive" /><span>Archive</span>
        </button>
      </div>
      <RatingGauges :gauges="gauges" :max="4" :overflow="static ? 'in Detailed' : 'on Job detail'" />
    </div>
  </article>
</template>
