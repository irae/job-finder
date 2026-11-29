<script setup lang="ts">
import type { PromptJudgment } from '../src/store/judgments.ts';
import { fmtUtcTimestamp } from './format.ts';
import JudgmentDebugTable from './JudgmentDebugTable.vue';

type SourceDebug = { result: 'passed' | 'failed' | null; migrated: boolean; judgment: PromptJudgment | null };
export type PipelineDebug = {
  description: 'intake' | 'page' | null;
  intake: SourceDebug;
  page: SourceDebug;
  jobPage: { status: number; fetchedAt: string } | null;
  finalScore: PromptJudgment | null;
};

const props = defineProps<{ debug: PipelineDebug; state: 'Unchecked' | 'Invalid' | null }>();
const resultText = ({ result, migrated }: SourceDebug) => `${result ?? 'not checked'}${migrated ? ' · migrated, not checked' : ''}`;
const sections = () => [
  { title: 'Intake description check', judgment: props.debug.intake.judgment },
  { title: 'Job Page check', judgment: props.debug.page.judgment },
  { title: 'Final Score Prompt', judgment: props.debug.finalScore },
].filter((section): section is { title: string; judgment: PromptJudgment } => section.judgment !== null);
</script>

<template>
  <div class="pipeline-debug">
    <dl>
      <dt>Description</dt>
      <dd>{{ debug.description === 'intake' ? 'Intake description' : debug.description === 'page' ? 'Job Page' : (state ?? 'Unchecked') }}</dd>
      <dt>Intake description</dt><dd>{{ resultText(debug.intake) }}</dd>
      <dt>Job Page</dt><dd>{{ resultText(debug.page) }}</dd>
      <dt>Job Page fetch</dt>
      <dd v-if="debug.jobPage">HTTP {{ debug.jobPage.status }} · fetched {{ fmtUtcTimestamp(debug.jobPage.fetchedAt) }}</dd>
      <dd v-else>No fetch recorded</dd>
    </dl>
    <section v-for="section in sections()" :key="section.title">
      <h3>{{ section.title }}</h3>
      <JudgmentDebugTable :judgments="[section.judgment]" />
    </section>
    <p v-if="!debug.intake.judgment && !debug.page.judgment" class="missing">No Description Check Judgments for the current Description Check Prompt and inputs.</p>
  </div>
</template>
