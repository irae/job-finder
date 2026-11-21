<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { onMounted, ref } from 'vue';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';

type ProfileState = { files: string[]; selected: string | null; content: string | null };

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

function select(event: Event) {
  const path = (event.target as HTMLSelectElement).value;
  return load({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) })
    .then(() => { if (failure.value && profile.value) (event.target as HTMLSelectElement).value = profile.value.selected ?? ''; });
}

onMounted(() => load());
</script>

<template>
  <AppLayout>
    <PageHeader title="Profile">Switching Profile makes Judgments from Prompts that use &lt;Profile&gt; Stale.</PageHeader>
    <p v-if="failure" role="alert">{{ failure }}</p>
    <template v-if="profile">
      <p v-if="!profile.selected" class="summary">No Profile files found. Add a Markdown file to the profile folder in the data directory.</p>
      <template v-else>
        <p class="summary">
          <label>Profile file
            <select :value="profile.selected" @change="select">
              <option v-for="file in profile.files" :key="file" :value="file">{{ file }}</option>
            </select>
          </label>
        </p>
        <p class="summary profile-path">{{ profile.selected }}</p>
        <div class="description-text profile-content" v-html="markdown.render(profile.content ?? '')"></div>
      </template>
    </template>
  </AppLayout>
</template>
