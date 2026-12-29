<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import { env } from './env.ts';

const props = defineProps<{ requestId: number }>();
const emit = defineEmits<{ dismiss: [] }>();

const instanceUrl = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';

type PromptTab = 'no-skill' | 'skill';

const tabOrder: readonly PromptTab[] = ['no-skill', 'skill'];

const loading = ref(false);
const error = ref('');
const pairingToken = ref<string | null>(null);
const expiresAt = ref<string | null>(null);
const expired = ref(false);
const activeTab = ref<PromptTab>('no-skill');
const tabRefs = ref<Partial<Record<PromptTab, HTMLButtonElement | null>>>({});
const copied = ref<PromptTab | null>(null);
const copyError = ref('');

function selectTab(tab: PromptTab, moveFocus = false) {
  activeTab.value = tab;
  if (moveFocus) tabRefs.value[tab]?.focus();
}

function onTabKeydown(event: KeyboardEvent) {
  const current = tabOrder.indexOf(activeTab.value);
  let next: number | null = null;
  if (event.key === 'ArrowRight') next = (current + 1) % tabOrder.length;
  else if (event.key === 'ArrowLeft') next = (current - 1 + tabOrder.length) % tabOrder.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = tabOrder.length - 1;
  if (next === null) return;
  event.preventDefault();
  selectTab(tabOrder[next]!, true);
}

let mintCounter = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let copyTimer: ReturnType<typeof setTimeout> | undefined;

function clearExpiryTimer() {
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
}

function clearCopyTimer() {
  clearTimeout(copyTimer);
  copyTimer = undefined;
}

function scheduleExpiry(iso: string) {
  clearExpiryTimer();
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) {
    expired.value = true;
    return;
  }
  expired.value = false;
  expiryTimer = setTimeout(() => {
    expiryTimer = undefined;
    expired.value = true;
  }, ms);
}

async function mintToken() {
  const current = ++mintCounter;
  loading.value = true;
  error.value = '';
  copyError.value = '';
  copied.value = null;
  clearCopyTimer();
  clearExpiryTimer();
  try {
    const response = await fetch('/api/agent/pairing-token', { method: 'POST' });
    if (current !== mintCounter) return;
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      throw new Error(body?.error ?? 'Could not create pairing token');
    }
    const body = await response.json() as { pairingToken: string; expiresAt: string };
    if (current !== mintCounter) return;
    pairingToken.value = body.pairingToken;
    expiresAt.value = body.expiresAt;
    scheduleExpiry(body.expiresAt);
  } catch (err) {
    if (current !== mintCounter) return;
    error.value = err instanceof Error ? err.message : 'Could not create pairing token';
  } finally {
    if (current === mintCounter) loading.value = false;
  }
}

const skillPrompt = computed(() => {
  if (!pairingToken.value) return '';
  const token = pairingToken.value;
  const devNotice = env.production
    ? ''
    : '\n\nYou are testing a development instance—treat it as a remote production service reachable only through the APIs listed, and do not probe anything locally.';
  return `Install or refresh the Job Finder Browser Agent skill hosted by this Job Finder instance, then pair and connect:

1. Find a skills directory loaded by your harness and create \`job-finder-apply\` inside it.
2. GET ${instanceUrl}/api/agent/skill for the manifest; download every listed file from ${instanceUrl}/api/agent/skill/files/<path>, preserving its relative path under that directory.
3. Run \`node scripts/cli.ts update --url ${instanceUrl}\` once to record the private \`<stateDir>/skill-update.json\` update state, then read the installed \`SKILL.md\`.
4. Pair and connect to Job Finder:

- Job Finder URL: ${instanceUrl}
- One-time pairing token (valid 5 minutes, single-use): ${token}${devNotice}

Boundaries:
Use only your current working directory (where \`./candidate-notes.md\` lives), \`<stateDir>\` (\`JOB_FINDER_APPLY_DIR\` if set; otherwise \`$XDG_DATA_HOME/job-finder-apply\` or \`~/.local/share/job-finder-apply\` on Linux, \`~/Library/Application Support/job-finder-apply\` on macOS, or \`%LOCALAPPDATA%\\job-finder-apply\` on Windows), the installed \`job-finder-apply\` skill CLI, the Job Finder API endpoints at ${instanceUrl}, and the job application sites you open in the browser. Do not inspect the Job Finder process, its source code, its data directory or database, or other local ports and services.

Follow the installed \`SKILL.md\`:
1. Pair with \`node scripts/cli.ts pair ${token} --url ${instanceUrl}\` to exchange the one-time token for a 12-hour Bearer token.
2. Sync Candidate documents and files with \`node scripts/cli.ts sync\`.
3. Check pending Jobs with \`node scripts/cli.ts pending\` and connect (\`watch\`, \`wait\`, or the Pi extension) to handle pending and incoming Apply requests.
4. Open each posting in a visible browser before filling. If it is gone (404), applications are closed, or I am ineligible (location, work authorization, etc.), report it with \`node scripts/cli.ts blocker <jobId> <value> [--reason "…"]\` (job-not-found, job-unavailable, job-closed, candidate-ineligible, or other with a reason) and skip the rest of that Job. Otherwise fill forms and stop before Submit for my review. After I say review is done, capture every non-sensitive field across all steps and frames; after submission, use that single capture for \`answers save\` before posting the proof fields.`;
});

const noSkillPrompt = computed(() => {
  if (!pairingToken.value) return '';
  const token = pairingToken.value;
  const devNotice = env.production
    ? ''
    : '\n\nYou are testing a development instance—treat it as a remote production service reachable only through the APIs listed, and do not probe anything locally.';
  return `Connect to Job Finder as a Browser Agent without installing the skill, using these REST endpoints:

- Job Finder URL: ${instanceUrl}
- One-time pairing token (valid 5 minutes, single-use): ${token}${devNotice}

If you later install the skill, get it from this instance at \`GET ${instanceUrl}/api/agent/skill\` and its listed file URLs.

Boundaries:
Use only your current working directory (where \`./candidate-notes.md\` lives), \`<stateDir>\`, the Job Finder API endpoints below, and the job application sites you open in the browser. Do not inspect the Job Finder process, its source code, its data directory or database, or other local ports and services.

Shared state directory (\`<stateDir>\`):
Resolve \`<stateDir>\` as \`JOB_FINDER_APPLY_DIR\` if set; otherwise \`$XDG_DATA_HOME/job-finder-apply\` (or \`~/.local/share/job-finder-apply\`) on Linux, \`~/Library/Application Support/job-finder-apply\` on macOS, or \`%LOCALAPPDATA%\\job-finder-apply\` on Windows. Create directories with \`0o700\` and files with \`0o600\` on POSIX so installing the skill later reuses this state:
- \`<stateDir>/config.json\`: \`{"url":"${instanceUrl}"}\`
- \`<stateDir>/token.json\`: \`{"token":"<bearerToken>","expiresAt":"<ISO-8601>","url":"${instanceUrl}","name":"Browser Agent"}\`
- \`<stateDir>/candidate/\`: mirror \`GET /api/agent/candidate-files\` into \`profiles/<name>.md\`, \`preferences/<name>.md\`, \`files/<name>.pdf\`, and \`manifest.json\` (\`{"syncedAt":"<ISO-8601>","files":[{...entry,"path":"<localPath>"}]}\`)
- \`<stateDir>/browser-profile/\`: fixed persistent browser profile (with restore-last-tabs enabled)
- \`<stateDir>/tabs.json\` and \`<stateDir>/tabs/<jobId>.md\`: open tabs, status, filled fields, input names/IDs, and cross-frame paths
- \`<stateDir>/sites/<host>.md\`: per-ATS field mappings and navigation notes
- \`<stateDir>/user-instructions.md\`: durable user instructions and phrasing preferences (also read \`./candidate-notes.md\` if present)

1. Pair once to get a 12-hour Bearer token and save \`config.json\` and \`token.json\` under \`<stateDir>\`:
   POST ${instanceUrl}/api/agent/pair
   Content-Type: application/json
   {"pairingToken":"${token}","name":"Browser Agent"}
   Send \`Authorization: Bearer <token>\` on every request below.

2. Fetch pending Jobs and Candidate metadata:
   GET ${instanceUrl}/api/agent/pending
   (Pass \`?includeAcknowledged=1\` to also recover already-acknowledged Started Jobs.)

3. Acknowledge a Job before filling its form:
   POST ${instanceUrl}/api/agent/jobs/<jobId>/ack

4. Sync Candidate documents and files into \`<stateDir>/candidate/\`:
   GET ${instanceUrl}/api/agent/candidate-files
   Download Markdown documents (\`/api/agent/candidate-documents/<docId>\`) into \`profiles/\` or \`preferences/\`, and read only the in-use Profile and Candidate Preferences. Download PDFs (\`/api/agent/candidate-files/download?path=<name>\`) into \`files/\` only for file upload inputs—never read or parse PDF contents.

5. Reuse prior answers: GET ${instanceUrl}/api/agent/answers?limit=50&skip=0.

6. Open each Job in a visible browser using \`<stateDir>/browser-profile/\`; track tabs and filled fields in \`<stateDir>/tabs.json\` and \`<stateDir>/tabs/<jobId>.md\`. If the posting is gone (404), applications are closed, or I am ineligible (location, work authorization, etc.), post the blocker to ${instanceUrl}/api/agent/jobs/<jobId>/blocker with job-not-found, job-unavailable, job-closed, candidate-ineligible, or other (with a reason), then skip the rest of that Job. Otherwise stop before Submit for my review.

7. Once I say review is done, capture every non-sensitive field present across all steps and frames, including blank values. Exclude passwords, hidden inputs, and CSRF tokens. After I confirm submission, send that same capture as answers first, then as Apply Proof \`fields\` (each field name mapped to its submitted value):
   POST ${instanceUrl}/api/agent/jobs/<jobId>/answers with \`host\` (the form's host) and \`answers\`, a list of \`question\`, \`answer\` and optional \`field\` (input name or id)
   POST ${instanceUrl}/api/jobs/<jobId>/apply-proof with \`submittedAt\`, \`url\` and \`fields\``;
});

const activePrompt = computed(() => activeTab.value === 'skill' ? skillPrompt.value : noSkillPrompt.value);

async function copyPrompt(kind: PromptTab) {
  const text = kind === 'skill' ? skillPrompt.value : noSkillPrompt.value;
  if (!text || expired.value || loading.value) return;
  copyError.value = '';
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable');
    await navigator.clipboard.writeText(text);
    copied.value = kind;
    clearCopyTimer();
    copyTimer = setTimeout(() => {
      copyTimer = undefined;
      if (copied.value === kind) copied.value = null;
    }, 2000);
  } catch {
    copyError.value = 'Could not copy to clipboard. Copy the prompt text directly.';
  }
}

onMounted(() => { void mintToken(); });
watch(() => props.requestId, () => { void mintToken(); });
onUnmounted(() => {
  mintCounter++;
  clearExpiryTimer();
  clearCopyTimer();
});
</script>

<template>
  <section class="panel apply-panel" aria-labelledby="apply-panel-title">
    <h2 id="apply-panel-title" class="panel-title">connect browser agent</h2>
    <div class="apply-panel-head">
      <p class="apply-panel-meta">
        <template v-if="loading">Generating one-time pairing token…</template>
        <span v-else-if="expired" class="apply-token-expired" role="status">Pairing token expired. Refresh to generate a new 5-minute token.</span>
        <template v-else-if="pairingToken">No Browser Agent is connected. Paste one of these prompts into an agent—both include a single-use 5-minute pairing token.</template>
        <template v-else>No Browser Agent is connected.</template>
      </p>
      <div class="apply-panel-controls">
        <button class="act refresh-token" type="button" :disabled="loading" @click="mintToken">
          <AppIcon name="refresh" /><span>Refresh token</span>
        </button>
        <button class="act dismiss-panel" type="button" @click="emit('dismiss')">
          <AppIcon name="x" /><span>Dismiss</span>
        </button>
      </div>
    </div>
    <p v-if="error" class="apply-panel-error" role="alert">{{ error }}</p>
    <p v-if="copyError" class="apply-panel-error" role="alert">{{ copyError }}</p>
    <div v-if="pairingToken" class="apply-prompts" :class="{ 'is-expired': expired }">
      <div class="apply-prompt-tabs">
        <div class="seg" role="tablist" aria-label="Browser Agent prompt">
          <button
            id="apply-tab-no-skill"
            :ref="el => { tabRefs['no-skill'] = el as HTMLButtonElement | null; }"
            type="button"
            role="tab"
            data-prompt-tab="no-skill"
            aria-controls="apply-prompt-panel"
            :aria-selected="activeTab === 'no-skill'"
            :tabindex="activeTab === 'no-skill' ? 0 : -1"
            @click="selectTab('no-skill')"
            @keydown="onTabKeydown"
          >Don't install skill</button>
          <button
            id="apply-tab-skill"
            :ref="el => { tabRefs['skill'] = el as HTMLButtonElement | null; }"
            type="button"
            role="tab"
            data-prompt-tab="skill"
            aria-controls="apply-prompt-panel"
            :aria-selected="activeTab === 'skill'"
            :tabindex="activeTab === 'skill' ? 0 : -1"
            @click="selectTab('skill')"
            @keydown="onTabKeydown"
          >Install skill</button>
        </div>
      </div>
      <div
        id="apply-prompt-panel"
        class="apply-prompt-card"
        role="tabpanel"
        :aria-labelledby="`apply-tab-${activeTab}`"
        :data-prompt="activeTab"
      >
        <div class="apply-prompt-head">
          <div>
            <h3>{{ activeTab === 'no-skill' ? 'Run without installing the skill' : 'Install or refresh the Browser Agent skill' }}</h3>
            <p>{{ activeTab === 'no-skill' ? 'One-off agent run directly against Job Finder’s REST endpoints.' : 'Full automation with persistent browser logins and real-time Apply events.' }}</p>
          </div>
          <button class="btn copy-prompt" type="button" :disabled="loading || expired" @click="copyPrompt(activeTab)">
            {{ copied === activeTab ? 'Copied' : 'Copy prompt' }}
          </button>
        </div>
        <pre><code>{{ activePrompt }}</code></pre>
      </div>
    </div>
  </section>
</template>
