<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { onMounted, ref } from 'vue';
import AppIcon from './AppIcon.vue';
import AppLayout from './AppLayout.vue';
import CandidateFilesTab from './CandidateFilesTab.vue';
import PageHeader from './PageHeader.vue';
import { refreshCounts, refreshStatus, showToast } from './triage.ts';

import type { CandidateState, PreferencesState, ProfileState } from '../src/store/candidate.ts';

const tab = ref<'profile' | 'preferences' | 'files'>('profile');
const profile = ref<ProfileState | null>(null);
const preferences = ref<PreferencesState | null>(null);
const failure = ref('');
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false });

async function request<T>(url: string, fallback: string, init?: RequestInit) {
  const response = await fetch(url, init);
  if (response.ok) return await response.json() as T;
  const body = init ? await response.json().catch(() => ({})) as { error?: string } : {};
  throw new Error(body.error ?? fallback);
}

async function load(init?: RequestInit) {
  failure.value = '';
  try { profile.value = await request<ProfileState>(init ? '/api/profile/selected' : '/api/profile', 'Could not load the Profile', init); }
  catch (error) { failure.value = (error as Error).message; }
}

async function loadPreferences() {
  try { preferences.value = await request<PreferencesState>('/api/candidate/preferences', 'Could not load the Candidate Preferences'); }
  catch (error) { failure.value ||= (error as Error).message; }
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

async function selectPreferences(event: Event) {
  const input = event.target as HTMLSelectElement;
  failure.value = '';
  try {
    preferences.value = await request<PreferencesState>('/api/candidate/preferences/selected', 'Could not switch Candidate Preferences',
      { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: input.value || null }) });
  } catch (error) {
    failure.value = (error as Error).message;
    input.value = preferences.value?.selected ?? '';
    return;
  }
  showToast('user', 'Candidate Preferences switched. Judgments using the previous input may be Stale.');
  void refreshStatus();
  void refreshCounts();
}

async function refresh() {
  failure.value = '';
  try {
    const state = await request<CandidateState>('/api/candidate/refresh', 'Could not refresh the Candidate documents',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    profile.value = state.profile;
    preferences.value = state.preferences;
  }
  catch (error) {
    failure.value = (error as Error).message;
    return;
  }
  showToast('user', 'Reloaded the Profile and Candidate Preferences from disk.');
  void refreshStatus();
  void refreshCounts();
}

onMounted(() => Promise.all([load(), loadPreferences()]));
</script>

<template>
  <AppLayout>
    <PageHeader title="Candidate">
      <template v-if="tab === 'profile'">Switching the Profile makes Judgments from Prompts that use &lt;Profile&gt; Stale.</template>
      <template v-else-if="tab === 'preferences'">Read-only. Replace the file outside the app, then Refresh.</template>
      <template v-else>PDFs the Browser Agent can attach to applications.</template>
    </PageHeader>
    <div class="candidate-tabs">
      <div class="tabs" role="tablist" aria-label="Candidate documents">
        <button id="candidate-tab-profile" type="button" role="tab" aria-controls="candidate-panel"
          :aria-selected="tab === 'profile'" @click="tab = 'profile'">Profile</button>
        <button id="candidate-tab-preferences" type="button" role="tab" aria-controls="candidate-panel"
          :aria-selected="tab === 'preferences'" @click="tab = 'preferences'">Candidate Preferences</button>
        <button id="candidate-tab-files" type="button" role="tab" aria-controls="candidate-panel"
          :aria-selected="tab === 'files'" @click="tab = 'files'">Candidate files</button>
      </div>
      <button type="button" class="icon-button" title="Refresh" aria-label="Refresh" @click="refresh"><AppIcon name="refresh" /></button>
    </div>
    <p v-if="failure" role="alert">{{ failure }}</p>
    <div id="candidate-panel" role="tabpanel" :aria-labelledby="`candidate-tab-${tab}`">
      <template v-if="tab === 'profile' && profile">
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
      <template v-if="tab === 'preferences' && preferences">
        <section class="panel" aria-labelledby="preferences-title">
          <h2 id="preferences-title" class="panel-title">candidate preferences</h2>
          <div class="profile-bar">
            <label>Candidate Preferences file
              <select class="input-sm" :value="preferences.selected ?? ''" @change="selectPreferences">
                <option value="">Default (data/preferences.md)</option>
                <option v-if="preferences.selected && !preferences.files.includes(preferences.selected)" :value="preferences.selected" disabled>{{ preferences.selected }} (missing)</option>
                <option v-for="file in preferences.files" :key="file" :value="file">{{ file }}</option>
              </select>
            </label>
            <span class="path">{{ preferences.path }}</span>
          </div>
        </section>
        <p v-if="!preferences.content?.trim()" class="summary">
          {{ preferences.content === null ? 'No Candidate Preferences file.' : 'The Candidate Preferences file is blank.' }}
          Add your preferences as Markdown in {{ preferences.path }}, then Refresh.
        </p>
        <section v-else class="panel profile-content" aria-labelledby="preferences-content-title">
          <h2 id="preferences-content-title" class="panel-title">content</h2>
          <div class="description-text" v-html="markdown.render(preferences.content)"></div>
        </section>
      </template>
      <CandidateFilesTab v-if="tab === 'files'" />
    </div>
  </AppLayout>
</template>
