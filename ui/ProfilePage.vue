<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { onMounted, ref } from 'vue';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { refreshCounts, refreshStatus, showToast } from './triage.ts';

import type { ProfileState } from '../src/store/profile.ts';

const profile = ref<ProfileState | null>(null);
const failure = ref('');
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false });

async function request(init?: RequestInit) {
  const response = await fetch(init ? '/api/profile/selected' : '/api/profile', init);
  if (response.ok) return await response.json() as ProfileState;
  const body = init ? await response.json().catch(() => ({})) as { error?: string } : {};
  throw new Error(body.error ?? 'Could not load the Profile');
}

async function load(init?: RequestInit) {
  failure.value = '';
  try { profile.value = await request(init); }
  catch (error) { failure.value = (error as Error).message; }
}

async function select(event: Event) {
  const input = event.target as HTMLSelectElement;
  const path = input.value;
  await load({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
  if (failure.value) {
    input.value = profile.value?.selected ?? '';
    return;
  }
  showToast('user', `Profile switched to ${path}. Judgments from Prompts using <Profile> are now Stale.`);
  void refreshStatus();
  void refreshCounts();
}

onMounted(() => load());
</script>

<template>
  <AppLayout>
    <PageHeader title="Profile">Switching the Profile makes Judgments from Prompts that use &lt;Profile&gt; Stale.</PageHeader>
    <p v-if="failure" role="alert">{{ failure }}</p>
    <template v-if="profile">
      <p v-if="!profile.selected" class="summary">No Profile files found. Add a Markdown file to the profile folder in the data directory.</p>
      <template v-else>
        <section class="panel" aria-labelledby="selected-profile-title">
          <h2 id="selected-profile-title" class="panel-title">selected profile</h2>
          <div class="profile-bar">
            <label>Profile file
              <select class="input-sm" :value="profile.selected" @change="select">
                <option v-for="file in profile.files" :key="file" :value="file">{{ file }}</option>
              </select>
            </label>
            <span class="path">data/profile/{{ profile.selected }} · newest first</span>
          </div>
        </section>
        <section class="panel profile-content" aria-labelledby="profile-content-title">
          <h2 id="profile-content-title" class="panel-title">content</h2>
          <div class="description-text" v-html="markdown.render(profile.content ?? '')"></div>
        </section>
      </template>
    </template>
  </AppLayout>
</template>
