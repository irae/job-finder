<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import AppLayout from './AppLayout.vue';
import CandidateFilesTab from './CandidateFilesTab.vue';
import { loadSetting, saveSetting } from './local-settings.ts';
import PageHeader from './PageHeader.vue';
import { refreshCounts, refreshStatus, showToast } from './triage.ts';

import type { CandidateDocument, CandidateKind } from '../src/store/candidate.ts';

type Draft = { id: number | null; title: string; markdown: string; lastSavedDate: string | null };
type DocumentTab = { documents: CandidateDocument[]; shownId: number | null; draft: Draft | null; failure: string; loaded: boolean; busy: boolean; showArchived: boolean };

const kinds = {
  profile: { label: 'Profile', plural: 'Profiles', token: '<Profile>' },
  preferences: { label: 'Candidate Preferences', plural: 'Candidate Preferences', token: '<CandidatePreferences>' },
} as const;
type Tab = CandidateKind | 'files';
const storedTab = loadSetting<unknown>('candidate-tab', 'profile');
const tab = ref<Tab>(storedTab === 'preferences' || storedTab === 'files' ? storedTab : 'profile');
const filesOpened = ref(tab.value === 'files');

function openTab(next: Tab) {
  tab.value = next;
  if (next === 'files') filesOpened.value = true;
  saveSetting('candidate-tab', next);
}
const tabs = reactive<Record<CandidateKind, DocumentTab>>({
  profile: { documents: [], shownId: null, draft: null, failure: '', loaded: false, busy: false, showArchived: false },
  preferences: { documents: [], shownId: null, draft: null, failure: '', loaded: false, busy: false, showArchived: false },
});
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false });

const current = computed(() => tab.value === 'files' ? null : { kind: tab.value, ...kinds[tab.value], state: tabs[tab.value] });
const listed = computed(() => current.value?.state.documents.filter(document => current.value!.state.showArchived || !document.archivedDate) ?? []);
const anyArchived = computed(() => current.value?.state.documents.some(document => document.archivedDate) ?? false);
const shown = computed(() => listed.value.find(document => document.id === current.value!.state.shownId)
  ?? listed.value.find(document => document.inUse) ?? listed.value[0] ?? null);
const hasDraft = () => Object.values(tabs).some(state => state.draft);

async function request<T>(url: string, fallback: string, init?: RequestInit) {
  const response = await fetch(url, init);
  if (response.ok) return await response.json() as T;
  const body = init ? await response.json().catch(() => ({})) as { error?: string } : {};
  throw new Error(body.error ?? fallback);
}

const post = (body: object, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function load(kind: CandidateKind, show?: number) {
  const state = tabs[kind];
  try {
    const { documents } = await request<{ documents: CandidateDocument[] }>(`/api/candidate/documents?kind=${kind}`, `Could not load the ${kinds[kind].plural}`);
    state.documents = documents;
    state.shownId = show ?? state.shownId;
    state.loaded = true;
  } catch (error) { state.failure = (error as Error).message; }
}

function edit() {
  const document = shown.value;
  if (!current.value || !document) return;
  current.value.state.draft = { id: document.id, title: document.title, markdown: document.markdown, lastSavedDate: document.savedDate };
}

function create() {
  if (!current.value) return;
  const document = shown.value;
  current.value.state.draft = { id: null, title: document ? `Copy of ${document.title}` : '', markdown: document?.markdown ?? '', lastSavedDate: null };
}

function discard() {
  if (!current.value) return;
  current.value.state.draft = null;
  current.value.state.failure = '';
}

async function save() {
  if (!current.value?.state.draft) return;
  const { kind, state } = current.value;
  const draft = state.draft!;
  state.failure = '';
  state.busy = true;
  try {
    const saved = draft.id === null
      ? await request<CandidateDocument>('/api/candidate/documents', 'Could not save', post({ kind, title: draft.title, markdown: draft.markdown }))
      : await request<CandidateDocument>(`/api/candidate/documents/${draft.id}`, 'Could not save',
        post({ title: draft.title, markdown: draft.markdown, lastSavedDate: draft.lastSavedDate }, 'PUT'));
    state.draft = null;
    await load(kind, saved.id);
    showToast('user', `Saved ${saved.title}.`);
    void refreshStatus();
    void refreshCounts();
  } catch (error) { state.failure = (error as Error).message; }
  finally { state.busy = false; }
}

async function use() {
  const document = shown.value;
  if (!current.value || !document) return;
  const { kind, label, state } = current.value;
  state.failure = '';
  state.busy = true;
  try {
    await request<CandidateDocument>(`/api/candidate/documents/${document.id}/use`, 'Could not put it in use', post({}));
    await load(kind);
    showToast('user', `${document.title} is now the ${label} in use.`);
    void refreshStatus();
    void refreshCounts();
  } catch (error) { state.failure = (error as Error).message; }
  finally { state.busy = false; }
}

async function archive() {
  const document = shown.value;
  if (!current.value || !document) return;
  const { kind, state } = current.value;
  const action = document.archivedDate ? 'restore' : 'archive';
  state.failure = '';
  state.busy = true;
  try {
    await request<CandidateDocument>(`/api/candidate/documents/${document.id}/${action}`, `Could not ${action} it`, post({}));
    await load(kind);
    showToast('user', `${action === 'archive' ? 'Archived' : 'Restored'} ${document.title}.`);
  } catch (error) { state.failure = (error as Error).message; }
  finally { state.busy = false; }
}

function toggleArchived(event: Event) {
  if (!current.value) return;
  current.value.state.shownId = shown.value?.id ?? null;
  current.value.state.showArchived = (event.target as HTMLInputElement).checked;
}

function select(event: Event) {
  if (current.value) current.value.state.shownId = Number((event.target as HTMLSelectElement).value);
}

const unloading = (event: BeforeUnloadEvent) => {
  if (!hasDraft()) return;
  event.preventDefault();
  event.returnValue = '';
};
onBeforeRouteLeave(() => !hasDraft() || confirm('Leave the Candidate page? Your unsaved changes will be lost.'));
onMounted(() => {
  window.addEventListener('beforeunload', unloading);
  return Promise.all([load('profile'), load('preferences')]);
});
onUnmounted(() => window.removeEventListener('beforeunload', unloading));
</script>

<template>
  <AppLayout>
    <PageHeader title="Candidate">
      <template v-if="current">Saving or switching the in-use {{ current.label }} makes Judgments from Prompts that use {{ current.token }} Stale.</template>
      <template v-else>PDFs the Browser Agent can attach to applications.</template>
    </PageHeader>
    <div class="candidate-tabs">
      <div class="tabs" role="tablist" aria-label="Candidate">
        <button id="candidate-tab-profile" type="button" role="tab" aria-controls="candidate-panel"
          :aria-selected="tab === 'profile'" @click="openTab('profile')">Profile</button>
        <button id="candidate-tab-preferences" type="button" role="tab" aria-controls="candidate-panel"
          :aria-selected="tab === 'preferences'" @click="openTab('preferences')">Candidate Preferences</button>
        <button id="candidate-tab-files" type="button" role="tab" aria-controls="candidate-panel"
          :aria-selected="tab === 'files'" @click="openTab('files')">Candidate files</button>
      </div>
    </div>
    <div id="candidate-panel" role="tabpanel" :aria-labelledby="`candidate-tab-${tab}`">
      <template v-if="current">
        <p v-if="current.state.failure" role="alert">{{ current.state.failure }}</p>
        <template v-if="current.state.loaded">
          <div class="candidate-bar">
            <div class="candidate-picker">
              <select v-if="listed.length" class="input-sm" :aria-label="current.label" :value="shown?.id ?? ''"
                :disabled="!!current.state.draft" @change="select">
                <option v-for="document in listed" :key="document.id" :value="document.id">{{ document.title }}{{ document.inUse ? ' (in use)' : '' }}{{ document.archivedDate ? ' (archived)' : '' }}</option>
              </select>
              <p v-else class="summary">No {{ current.label }} yet.</p>
              <label v-if="anyArchived" class="candidate-show-archived">
                <input type="checkbox" :checked="current.state.showArchived" :disabled="!!current.state.draft" @change="toggleArchived"> Show archived
              </label>
            </div>
            <div class="candidate-actions">
              <button v-if="shown" type="button" class="btn" :disabled="!!current.state.draft" @click="edit">Edit</button>
              <button type="button" class="btn" :disabled="!!current.state.draft" @click="create">New</button>
              <button v-if="shown" type="button" class="btn" :disabled="!!current.state.draft || shown.inUse || !!shown.archivedDate || current.state.busy" @click="use">Use in Judgments</button>
              <button v-if="shown" type="button" class="btn" :disabled="!!current.state.draft || current.state.busy" @click="archive">{{ shown.archivedDate ? 'Restore' : 'Archive' }}</button>
            </div>
          </div>
          <section v-if="current.state.draft" class="panel candidate-editor" aria-labelledby="candidate-editor-title">
            <h2 id="candidate-editor-title" class="panel-title">{{ current.state.draft.id === null ? `new ${current.label}` : `edit ${current.label}` }}</h2>
            <div class="candidate-editor-head">
              <label>Title <input v-model="current.state.draft.title" class="input-sm" type="text" :disabled="current.state.busy"></label>
              <button type="button" class="btn-primary" :disabled="current.state.busy || !current.state.draft.title.trim() || !current.state.draft.markdown.trim()"
                @click="save">Save</button>
              <button type="button" class="btn" :disabled="current.state.busy" @click="discard">Discard changes</button>
            </div>
            <textarea v-model="current.state.draft.markdown" class="candidate-markdown" :aria-label="`${current.label} Markdown`" spellcheck="false" :disabled="current.state.busy"></textarea>
          </section>
          <section v-else-if="shown" class="panel candidate-document" aria-labelledby="candidate-document-title">
            <h2 id="candidate-document-title" class="panel-title">{{ shown.title }}</h2>
            <div class="description-text" v-html="markdown.render(shown.markdown)"></div>
          </section>
        </template>
      </template>
      <CandidateFilesTab v-if="filesOpened" v-show="!current" />
    </div>
  </AppLayout>
</template>
