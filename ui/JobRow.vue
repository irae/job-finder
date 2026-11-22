<script setup lang="ts">
import { computed } from 'vue';
import type { ListedJob } from '../src/jobs/job.ts';
import { ratingGauges, type judgmentLines } from './answers.ts';
import AppIcon from './AppIcon.vue';
import { hostOf, jobName, salaryFact, shortDate, whereText } from './format.ts';
import JudgmentTags from './JudgmentTags.vue';
import RatingGauges from './RatingGauges.vue';

const props = defineProps<{
  job: ListedJob;
  lines: ReturnType<typeof judgmentLines>;
  view: string;
  static?: boolean;
  judging?: 'missing' | 'stale' | null;
}>();
defineEmits<{ star: []; read: []; archive: []; restore: []; posting: []; judge: [mode: 'missing' | 'stale'] }>();

const interactive = computed(() => !props.static);
const name = computed(() => jobName(props.job));
const salary = computed(() => props.job.salary ? salaryFact(props.job.salary) : '');
const gauges = computed(() => ratingGauges(props.lines));
const where = computed(() => whereText(props.job));
</script>

<template>
  <article class="job-row" :class="{ 'is-unread': !job.read }" :data-id="job.id">
    <span v-if="judging === 'stale' && interactive && job.finalScore !== null" class="score-judging" role="status">
      <span class="judge-loader" aria-hidden="true"></span> Refreshing…
    </span>
    <div v-else-if="job.finalScore === null" class="score none" title="No Final Score">
      <div class="score-num">–</div><div class="score-bar"></div>
    </div>
    <component :is="job.finalScoreStale && interactive ? 'button' : 'div'" v-else class="score"
      :class="{ 'is-stale': job.finalScoreStale, 'score-refresh': job.finalScoreStale && interactive }"
      :type="job.finalScoreStale && interactive ? 'button' : undefined"
      :aria-label="job.finalScoreStale && interactive ? `Refresh Stale score ${job.finalScore} for ${name}` : undefined"
      :title="job.finalScoreStale ? (interactive ? 'Refresh Stale answers' : 'Final Score, partly from Stale answers') : 'Final Score'"
      @click="job.finalScoreStale && interactive && $emit('judge', 'stale')">
      <span class="score-num num"><span class="visually-hidden">Final Score </span>{{ job.finalScore }}</span>
      <span class="score-bar"><span :style="{ width: `${job.finalScore}%` }"></span></span>
      <span v-if="job.finalScoreStale" class="score-label">stale</span>
    </component>

    <div class="job-body">
      <h3 class="job-title">
        <template v-if="!job.read"><span class="unread-dot" title="Unread"></span><span class="visually-hidden">Unread: </span></template>
        <template v-if="static">{{ name }}</template>
        <RouterLink v-else :to="`/${view}/${job.id}`" :class="{ missing: !job.title?.trim() }">{{ job.title?.trim() ? name : 'Title not given' }}</RouterLink>
      </h3>
      <div class="job-meta">
        <span v-if="job.company?.trim()">{{ job.company }}</span><span v-else class="missing">Company not given</span>
        <span v-if="where">{{ where }}</span>
        <span v-if="job.postedAt">Posted {{ shortDate(job.postedAt) }}</span>
        <span><a class="posting-link" :href="job.url" target="_blank" rel="noreferrer" @click="$emit('posting')">{{ hostOf(job.url) }} <AppIcon name="ext" /><span class="visually-hidden"> (opens in a new tab)</span></a></span>
      </div>
      <div class="salary-row"><small>Salary</small> <b v-if="salary">{{ salary }}</b><span v-else class="missing">Not recorded</span></div>
      <JudgmentTags :lines="lines" :state="job.state" :final-score="job.finalScore" :name="name"
        :interactive="interactive" :judging="judging" @judge="$emit('judge', 'missing')" />
      <slot />
    </div>

    <div class="job-rail">
      <div v-if="!static" class="job-actions">
        <button type="button" class="act star" :aria-pressed="job.starred" :disabled="job.state === 'Invalid'"
          :title="job.state === 'Invalid' ? 'An Invalid Job cannot be Starred' : undefined" :aria-label="`${job.starred ? 'Unstar' : 'Star'} ${name}`" @click="$emit('star')">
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
