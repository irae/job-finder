<script setup lang="ts">
import { computed } from 'vue';
import { applyBlockerPill, eligibility, questionLabel, type judgmentLines } from './answers.ts';
import type { ApplyBlocker } from '../src/jobs/job.ts';
import AppIcon from './AppIcon.vue';
import { plural } from './format.ts';

type Line = ReturnType<typeof judgmentLines>[number];

const props = defineProps<{
  lines: Line[];
  state?: 'Unchecked' | 'Invalid' | null;
  finalScore: number | null;
  applyBlocker?: ApplyBlocker | null;
  applyBlockerReason?: string | null;
  name?: string;
  interactive?: boolean;
  judging?: 'missing' | 'stale' | null;
}>();
defineEmits<{ judge: [mode: 'missing'] }>();

const blocked = computed(() => props.lines.filter(line => line.dealBreaker));
const shown = computed(() => props.lines.filter(line => !line.dealBreaker && (line.notAsked
  || (line.result && !(line.result.kind === 'score' && line.result.normalized !== null)))));
const unjudged = computed(() => props.lines.filter(line => !line.result && !line.notAsked).length);
const notJudgedLabel = computed(() => unjudged.value === props.lines.length ? 'Not judged' : `${plural(unjudged.value, 'Question')} not judged`);
const pill = computed(() => eligibility(props.finalScore, blocked.value.length > 0));
const blockerPill = computed(() => applyBlockerPill(props.applyBlocker ?? null, props.applyBlockerReason ?? null));

const title = (line: Line, extra = '') => [line.question.instructions, extra, line.state === 'Stale' ? 'Stale: answered against an older version' : '']
  .filter(Boolean).join('\n');
const probability = (line: Line) => line.detail ? `${line.result!.kind === 'noul' ? (line.result!.yes ? 'yes' : 'no') : (line.result as { option: string }).option} · ${line.detail}` : '';
</script>

<template>
  <template v-if="state === 'Unchecked'">
    <span v-if="blockerPill" class="tag elig tone-negative" :title="blockerPill.why">{{ blockerPill.label }}</span>
    <span class="state-chip">Unchecked · no description yet</span>
  </template>
  <template v-else-if="state === 'Invalid'">
    <span v-if="blockerPill" class="tag elig tone-negative" :title="blockerPill.why">{{ blockerPill.label }}</span>
    <span class="state-chip">Invalid · its Job Page has no usable description</span>
  </template>
  <template v-else>
    <div v-if="blocked.length" class="deal-strip">
      <span v-for="line in blocked" :key="line.key" class="tag tag-db" :class="{ 'is-stale': line.state === 'Stale' }" :title="title(line)">
        <AppIcon name="x" /><span class="k">{{ questionLabel(line.question) }}</span><span>deal breaker</span>
      </span>
    </div>
    <div v-if="blockerPill || pill || shown.length || unjudged" class="tags">
      <span v-if="blockerPill" class="tag elig tone-negative" :title="blockerPill.why">{{ blockerPill.label }}</span>
      <span v-if="pill" class="tag elig" :class="`tone-${pill.tone}`" :title="pill.why">{{ pill.label }}</span>
      <template v-for="line in shown" :key="line.key">
        <span v-if="line.notAsked" class="tag tag-unasked" :class="{ 'is-stale': line.state === 'Stale' }" :title="title(line)">
          <span class="k">{{ questionLabel(line.question) }}</span> not asked in this version
        </span>
        <span v-else-if="line.result!.kind === 'noul'" class="tag" :class="[line.result!.yes ? 'tag-yes' : 'tag-no', { 'is-stale': line.state === 'Stale' }]" :title="title(line, probability(line))">
          <AppIcon :name="line.result!.yes ? 'check' : 'x'" /><span class="k">{{ questionLabel(line.question) }}</span>
        </span>
        <span v-else class="tag tag-choice" :class="{ 'is-stale': line.state === 'Stale' }" :title="title(line, line.result!.kind === 'choice' ? probability(line) : '')">
          <span class="k">{{ questionLabel(line.question) }}</span>
          <span class="v">{{ line.result!.kind === 'choice' ? line.result!.option : line.ratingLabel }}</span>
        </span>
      </template>
      <span v-if="unjudged && interactive && judging === 'missing'" class="tag tag-muted" role="status">
        <span class="judge-loader" aria-hidden="true"></span> Judging…
      </span>
      <button v-else-if="unjudged && interactive" type="button" class="tag tag-judge"
        :aria-label="`${notJudgedLabel}: Judge ${name ?? 'this Job'}`" title="Judge this Job" @click="$emit('judge', 'missing')">{{ notJudgedLabel }}</button>
      <span v-else-if="unjudged" class="tag tag-muted">{{ notJudgedLabel }}</span>
    </div>
  </template>
</template>
