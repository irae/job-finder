<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';

const props = defineProps<{ requestId: number }>();
const emit = defineEmits<{ dismiss: [] }>();

const instanceUrl = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';

const loading = ref(false);
const error = ref('');
const pairingToken = ref<string | null>(null);
const expiresAt = ref<string | null>(null);
const expired = ref(false);
const copied = ref<'skill' | 'no-skill' | null>(null);
const copyError = ref('');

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
  return `Install or refresh the Job Finder Browser Agent skill from \`skills/job-finder-apply\` in this repository, then pair and connect to Job Finder:

- Job Finder URL: ${instanceUrl}
- One-time pairing token (valid 5 minutes, single-use): ${token}

Follow \`skills/job-finder-apply/SKILL.md\`:
1. Pair with \`node scripts/cli.ts pair ${token} --url ${instanceUrl}\` to exchange the one-time token for a 12-hour Bearer token.
2. Sync Candidate documents and files with \`node scripts/cli.ts sync\`.
3. Check pending Jobs with \`node scripts/cli.ts pending\` and connect (\`watch\`, \`wait\`, or the Pi extension) to handle pending and incoming Apply requests.
4. Fill each application form in a visible browser and always stop before the final Submit button for my review.`;
});

const noSkillPrompt = computed(() => {
  if (!pairingToken.value) return '';
  const token = pairingToken.value;
  return `Connect to Job Finder as a Browser Agent without installing the skill, using these REST endpoints:

- Job Finder URL: ${instanceUrl}
- One-time pairing token (valid 5 minutes, single-use): ${token}

1. Pair once to get a 12-hour Bearer token:
   POST ${instanceUrl}/api/agent/pair
   Content-Type: application/json
   {"pairingToken":"${token}","name":"Browser Agent"}
   Send \`Authorization: Bearer <token>\` on every request below.

2. Fetch pending Jobs and Candidate metadata:
   GET ${instanceUrl}/api/agent/pending
   (Pass \`?includeAcknowledged=1\` to also recover already-acknowledged Started Jobs.)

3. Acknowledge a Job before filling its form:
   POST ${instanceUrl}/api/agent/jobs/<jobId>/ack

4. Fetch Candidate documents and files:
   GET ${instanceUrl}/api/agent/candidate-files
   Download Markdown documents (\`/api/agent/candidate-documents/<docId>\`) for my Profile and Candidate Preferences. Download PDFs (\`/api/agent/candidate-files/download?path=<name>\`) only for file upload inputs—never read or parse PDF contents.

5. Reuse and save form answers:
   Read prior answers: GET ${instanceUrl}/api/agent/answers?limit=50&skip=0
   Save captured answers after review (excluding passwords, hidden inputs, and CSRF tokens):
   POST ${instanceUrl}/api/agent/jobs/<jobId>/answers
   Content-Type: application/json
   {"host":"<form-host>","answers":[{"question":"...","answer":"...","field":"..."}]}

6. Open each Job URL in a visible browser, fill the application form, and stop before the final Submit button for my review.

7. After I confirm submission, record the Apply Proof to mark the Job Applied:
   POST ${instanceUrl}/api/jobs/<jobId>/apply-proof
   Content-Type: application/json
   {"submittedAt":"<ISO-8601>","url":"<jobUrl>","fields":{},"notes":"Submitted after user review"}`;
});

async function copyPrompt(kind: 'skill' | 'no-skill') {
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
      <div class="apply-prompt-card" data-prompt="skill">
        <div class="apply-prompt-head">
          <div>
            <h3>Install or refresh the Browser Agent skill</h3>
            <p>Full automation with persistent browser logins and real-time Apply events.</p>
          </div>
          <button class="btn copy-prompt" type="button" :disabled="loading || expired" @click="copyPrompt('skill')">
            {{ copied === 'skill' ? 'Copied' : 'Copy prompt' }}
          </button>
        </div>
        <pre><code>{{ skillPrompt }}</code></pre>
      </div>
      <div class="apply-prompt-card" data-prompt="no-skill">
        <div class="apply-prompt-head">
          <div>
            <h3>Run without installing the skill</h3>
            <p>One-off agent run directly against Job Finder’s REST endpoints.</p>
          </div>
          <button class="btn copy-prompt" type="button" :disabled="loading || expired" @click="copyPrompt('no-skill')">
            {{ copied === 'no-skill' ? 'Copied' : 'Copy prompt' }}
          </button>
        </div>
        <pre><code>{{ noSkillPrompt }}</code></pre>
      </div>
    </div>
  </section>
</template>
