<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CandidateFile, CandidateFileUpload } from '../src/store/candidate-files.ts';

type Result = {
  name: string;
  message: string;
  error?: string;
  clash?: { savedAs: string; original: string };
};

const files = ref<CandidateFile[] | null>(null);
const results = ref<Result[]>([]);
const uploading = ref(false);
const failure = ref('');

const pad = (n: number) => String(n).padStart(2, '0');

function localTime(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function uploadedText(iso: string) {
  return new Intl.DateTimeFormat('en', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso));
}

function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const fileUrl = (name: string) => `/api/candidate/files/${encodeURIComponent(name)}`;

async function errorOf(response: Response, fallback: string) {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error ?? fallback;
}

async function load() {
  try {
    const response = await fetch('/api/candidate/files');
    if (!response.ok) throw new Error(await errorOf(response, 'Could not load the Candidate files'));
    files.value = (await response.json() as { files: CandidateFile[] }).files;
  } catch (error) {
    failure.value = (error as Error).message;
  }
}

async function uploadOne(file: File): Promise<Result> {
  const query = new URLSearchParams({ name: file.name, localTime: localTime() });
  try {
    const response = await fetch(`/api/candidate/files?${query}`, {
      method: 'POST', headers: { 'content-type': 'application/pdf' }, body: file,
    });
    if (!response.ok) return { name: file.name, message: await errorOf(response, 'Upload failed') };
    const { file: saved, clashesWith } = await response.json() as CandidateFileUpload;
    if (clashesWith) {
      return {
        name: file.name,
        message: `${clashesWith} already exists. Saved as ${saved.name}.`,
        clash: { savedAs: saved.name, original: clashesWith },
      };
    }
    return { name: file.name, message: saved.name === file.name ? 'Uploaded.' : `Uploaded as ${saved.name}.` };
  } catch {
    return { name: file.name, message: 'Upload failed' };
  }
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const chosen = [...input.files ?? []];
  if (!chosen.length) return;
  uploading.value = true;
  failure.value = '';
  results.value = results.value.filter(result => result.clash);
  try {
    for (const file of chosen) results.value.push(await uploadOne(file));
  } finally {
    input.value = '';
    uploading.value = false;
    await load();
  }
}

async function replace(result: Result) {
  const clash = result.clash!;
  result.error = '';
  try {
    const response = await fetch('/api/candidate/files/replace', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: clash.savedAs, original: clash.original }),
    });
    if (!response.ok) throw new Error(await errorOf(response, 'Could not replace the file'));
    result.message = `Replaced ${clash.original}.`;
    delete result.clash;
  } catch (error) {
    result.error = (error as Error).message;
  }
  await load();
}

function keepBoth(result: Result) {
  const clash = result.clash!;
  result.message = `Kept both ${clash.original} and ${clash.savedAs}.`;
  result.error = '';
  delete result.clash;
}

async function remove(name: string) {
  if (!window.confirm(`Delete ${name}? This cannot be undone.`)) return;
  failure.value = '';
  try {
    const response = await fetch(fileUrl(name), { method: 'DELETE' });
    if (!response.ok) throw new Error(await errorOf(response, 'Could not delete the file'));
  } catch (error) {
    failure.value = (error as Error).message;
    return;
  }
  await load();
}

onMounted(load);
</script>

<template>
  <section class="panel candidate-files" aria-labelledby="candidate-files-title">
    <h2 id="candidate-files-title" class="panel-title">candidate files</h2>
    <div class="profile-bar">
      <label class="act upload-button" :aria-disabled="uploading">
        {{ uploading ? 'Uploading…' : 'Upload PDFs' }}
        <input class="visually-hidden" type="file" multiple accept=".pdf,application/pdf" :disabled="uploading" @change="upload">
      </label>
      <span class="path">PDFs up to 10 MB · newest first</span>
    </div>
    <ul v-if="results.length" class="upload-results" aria-live="polite">
      <li v-for="(result, index) in results" :key="index">
        <span class="result-message">
          <strong>{{ result.name }}:</strong> {{ result.message }}
          <span v-if="result.error" class="upload-error">{{ result.error }}</span>
        </span>
        <template v-if="result.clash">
          <button type="button" class="act replace" @click="replace(result)">Replace</button>
          <button type="button" class="act keep-both" @click="keepBoth(result)">Keep both</button>
        </template>
      </li>
    </ul>
    <p v-if="failure" role="alert" class="upload-error">{{ failure }}</p>
    <p v-if="files && !files.length" class="panel-message">No Candidate files yet. Upload the PDFs the Browser Agent may attach to applications.</p>
    <table v-else-if="files" class="debug candidate-files-table">
      <thead><tr><th>Name</th><th>Size</th><th>Uploaded</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody>
        <tr v-for="file in files" :key="file.name">
          <td><a :href="fileUrl(file.name)" target="_blank" rel="noopener">{{ file.name }} <span class="visually-hidden">(opens in a new tab)</span></a></td>
          <td>{{ sizeText(file.size) }}</td>
          <td><time :datetime="file.uploadedAt">{{ uploadedText(file.uploadedAt) }}</time></td>
          <td><button type="button" class="act" @click="remove(file.name)">Delete</button></td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
