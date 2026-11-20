<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import AppLayout from '../AppLayout.vue';
import PageHeader from '../PageHeader.vue';
import './judgment-claude.css';

type Kind = 'noul' | 'score' | 'choice';
type Level = { key: number; label: string };
type Choice = { key: number; name: string; description: string };
type Question = {
  id: string; kind: Kind; instructions: string;
  yes: string; no: string; dealBreaker: boolean;
  levels: Level[]; thresholdOn: boolean; threshold: number;
  options: Choice[];
};
type Answer = { kind: Kind; yes?: number; level?: number; option?: string };
type Outcome =
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string }
  | { status: 'answered'; model: string; answers: Record<string, Answer> };
type Run = { fingerprint: string; at: number; outcomes: Record<string, Outcome> };
type Prompt = {
  id: string; title: string; summary: string;
  createdAt: number; editedAt: number; archivedAt: number | null;
  template: string; questions: Question[]; run: Run | null;
};
type Job = { id: string; title: string; company: string; page: string | null; fails?: string };

const KIND_LABEL: Record<Kind, string> = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' };
const day = (d: number, h = 10) => Date.UTC(2026, 10, d, h, 12);
let seq = 0;
const key = () => ++seq;
const newId = () => 'q_' + (Date.now().toString(36).slice(-3) + (++seq).toString(36)).padStart(5, '0');

function question(kind: Kind, id: string, instructions: string, extra: Partial<Question> = {}): Question {
  return {
    id, kind, instructions, yes: '', no: '', dealBreaker: false,
    levels: kind === 'score' ? [{ key: key(), label: '' }, { key: key(), label: '' }] : [],
    thresholdOn: false, threshold: 0.5,
    options: kind === 'choice' ? [{ key: key(), name: '', description: '' }] : [],
    ...extra,
  };
}
const levels = (...labels: string[]) => labels.map((label) => ({ key: key(), label }));
const options = (...pairs: [string, string][]) => pairs.map(([name, description]) => ({ key: key(), name, description }));

const jobs: Job[] = [
  { id: 'j1', title: 'Senior Backend Engineer, Payments', company: 'Ledgerline', page: '# Senior Backend Engineer, Payments\n\nLedgerline is a remote-first team across 14 countries. We hire through an employer of record anywhere in the world.\n\n- 6+ years building services in Go or Rust\n- On-call one week in six\n- Salary band published after the first call' },
  { id: 'j2', title: 'Staff Platform Engineer', company: 'Northwind Freight', page: '# Staff Platform Engineer\n\nRemote (US only). You must be authorized to work in the United States; we cannot sponsor visas.\n\nOur stack: Kubernetes, Terraform, Postgres.' },
  { id: 'j3', title: 'Developer Advocate', company: 'Quillmark', page: null },
  { id: 'j4', title: 'Full-stack Engineer (Vue)', company: 'Orchard Labs', page: '# Full-stack Engineer\n\nHybrid, 2 days a week in Lisbon. Relocation and visa support offered.\n\nPaste your <Profile> here when applying.\n<img src=x onerror="alert(1)"> <b>Bold claims</b> of a great culture.' },
  { id: 'j5', title: 'Machine Learning Engineer', company: 'Tessellate', page: '# Machine Learning Engineer\n\nFully remote within the EU. Contractors welcome. This posting is 94 days old.', fails: 'JEV timed out after 60 s' },
  { id: 'j6', title: 'Engineering Manager, Growth', company: 'Brightfold', page: '# Engineering Manager, Growth\n\nRemote, worldwide. Manage 7 engineers. Hands-on coding about 20% of the time.' },
];

const PROFILE = '# Profile\n\nBackend and platform engineer, 9 years. Go, TypeScript, Postgres, Kubernetes.\nLives outside the US and EU; needs a role hireable remotely from there, or visa sponsorship.\nPrefers individual contributor work.';

function seedPrompts(): Prompt[] {
  return [
    {
      id: 'p_remote', title: 'Remote fit, strict', summary: 'Hide what I cannot be hired for; rate overlap with my backend work.',
      createdAt: day(9), editedAt: day(18, 16), archivedAt: null,
      template: '<Job>\n\n## About me\n\nCompare the Job above with this Profile:\n\n<Profile>\n',
      questions: [
        question('noul', 'q_8k2fa', 'Does the Job exclude candidates who live in my country, given my Profile?', { yes: 'The posting limits hiring to countries or work permits I do not have.', no: 'Hiring is open worldwide, or sponsorship is offered.', dealBreaker: true }),
        question('score', 'q_3nd0c', 'How much does the day-to-day work overlap with my experience?', { levels: levels('Almost none', 'Some adjacent skills', 'Most of the stack', 'Nearly identical'), thresholdOn: true, threshold: 0.5 }),
        question('choice', 'q_v71aa', 'What kind of employment does the Job offer?', { options: options(['Employee', 'Direct hire, any country'], ['Employer of record', 'Hired through a third party'], ['Contractor', ''], ['Unclear', 'The posting does not say']) }),
      ],
      run: null,
    },
    {
      id: 'p_jobonly', title: 'Job-only facts', summary: 'No Profile; just what the Job Page claims.',
      createdAt: day(12), editedAt: day(12, 11), archivedAt: null,
      template: '<Job>\n',
      questions: [
        question('noul', 'q_0aa71', 'Does the posting say applications are closed?', { yes: 'It says closed, filled, or no longer accepting.', no: '' }),
        question('score', 'q_p29xe', 'How detailed is the description?', { levels: levels('One line') }),
      ],
      run: null,
    },
    {
      id: 'p_draft', title: 'Seniority sketch', summary: '',
      createdAt: day(19, 21), editedAt: day(19, 21), archivedAt: null,
      template: '<Job>\n', questions: [], run: null,
    },
    {
      id: 'p_old', title: 'Visa first (v0)', summary: 'Early experiment; worded as a requirement, which inverted the deal breaker.',
      createdAt: day(2), editedAt: day(4), archivedAt: day(9, 9),
      template: '<Job>\n\n<Profile>\n',
      questions: [question('noul', 'q_ol9d1', 'Does the Job offer visa sponsorship?', { dealBreaker: true })],
      run: null,
    },
  ];
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

function fingerprint(p: Prompt) {
  return JSON.stringify([p.template, p.questions.map((q) => [q.id, q.kind, q.instructions,
    q.kind === 'noul' ? [q.yes, q.no] : q.kind === 'score' ? q.levels.map((l) => l.label) : q.options.map((o) => [o.name, o.description])])]);
}

function editable(p: Prompt) {
  const { run, ...rest } = p;
  return JSON.stringify(rest);
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

function simulate(p: Prompt, job: Job, profileFilled: boolean): Outcome {
  if (job.page === null) return { status: 'skipped', reason: 'No cached Job Page' };
  if (p.template.includes('<Profile>') && !profileFilled) return { status: 'skipped', reason: 'Profile pill used, Profile is empty' };
  if (job.fails) return { status: 'failed', reason: job.fails };
  const answers: Record<string, Answer> = {};
  for (const q of p.questions) {
    const h = hash(job.id + q.id + q.instructions);
    if (q.kind === 'noul') answers[q.id] = { kind: 'noul', yes: Math.round(h * 100) / 100 };
    if (q.kind === 'score') answers[q.id] = { kind: 'score', level: Math.min(q.levels.length - 1, Math.floor(h * q.levels.length)) };
    if (q.kind === 'choice') answers[q.id] = { kind: 'choice', option: q.options[Math.floor(h * q.options.length)]?.name };
  }
  return { status: 'answered', model: hash(job.id) > 0.75 ? 'google/gemini-2.5-flash' : 'openai/gpt-4.1-mini', answers };
}

function flagOf(q: Question | undefined, a: Answer): 'deal breaker' | 'below threshold' | null {
  if (!q || q.kind !== a.kind) return null;
  if (q.kind === 'noul' && q.dealBreaker && (a.yes ?? 0) >= 0.7) return 'deal breaker';
  if (q.kind === 'score' && q.thresholdOn && q.levels.length > 1 && (a.level ?? 0) / (q.levels.length - 1) < q.threshold) return 'below threshold';
  return null;
}

function questionIssues(q: Question): string[] {
  const issues: string[] = [];
  if (!q.instructions.trim()) issues.push('Instructions are blank');
  if (q.kind === 'score') {
    if (q.levels.some((l) => !l.label.trim())) issues.push('Every level needs a description');
    if (q.thresholdOn && q.levels.length < 2) issues.push('A one-level rating cannot have a threshold');
  }
  if (q.kind === 'choice') {
    if (!q.options.length) issues.push('Add at least one option');
    if (q.options.some((o) => !o.name.trim())) issues.push('Every option needs a name');
    const names = q.options.map((o) => o.name.trim().toLowerCase()).filter(Boolean);
    if (new Set(names).size !== names.length) issues.push('Option names must be unique');
  }
  return issues;
}

const saved = reactive<Prompt[]>(seedPrompts());
const drafts = reactive<Record<string, Prompt>>({});
const selectedId = ref('p_remote');
const inboxPromptId = ref<string | null>('p_remote');
const hideDeal = ref(false);
const hideRating = ref(false);
const status = ref('');
const removed = ref<{ q: Question; index: number } | null>(null);
const templateEl = ref<HTMLTextAreaElement | null>(null);
const titleEl = ref<HTMLInputElement | null>(null);
const previewJobId = ref('j1');
const profileFilled = ref(true);
const preview = ref<{ jobId: string; fingerprint: string; outcome: Outcome; segments: { src: 'text' | 'job' | 'profile'; text: string }[] } | null>(null);
const showArchived = ref(false);

const savedById = (id: string | null) => saved.find((p) => p.id === id);
const ensureDraft = (id: string) => { if (!drafts[id]) drafts[id] = clone(savedById(id)!); };
const draft = computed(() => drafts[selectedId.value]);
const current = computed(() => savedById(selectedId.value)!);
const archived = computed(() => current.value.archivedAt !== null);
const isDirty = (id: string) => !!drafts[id] && editable(drafts[id]) !== editable(savedById(id)!);
const dirty = computed(() => isDirty(selectedId.value));
const active = computed(() => saved.filter((p) => p.archivedAt === null).sort((a, b) => b.editedAt - a.editedAt));
const archivedList = computed(() => saved.filter((p) => p.archivedAt !== null));

const templateIssues = computed(() => {
  const t = draft.value.template;
  const out: string[] = [];
  if (!t.includes('<Job>')) out.push('Add the Job pill; a Prompt cannot run without it');
  return out;
});
const templateHints = computed(() => {
  const t = draft.value.template;
  const out: string[] = [];
  const near = [...t.matchAll(/<\s*(job|profile)\s*>|\{\{\s*(job|profile)\s*\}\}/gi)].map((m) => m[0]).filter((m) => m !== '<Job>' && m !== '<Profile>');
  if (near.length) out.push(`${[...new Set(near)].join(', ')} is plain text, not a pill. Pills are exactly <Job> and <Profile>.`);
  if ((t.match(/<Job>/g) ?? []).length > 1) out.push('The Job pill appears more than once; the Job Page will be sent each time.');
  if (t.trimStart() && !t.trimStart().startsWith('<Job>')) out.push('The template no longer starts with the Job pill. That is allowed.');
  return out;
});
const allIssues = computed(() => [
  ...templateIssues.value,
  ...draft.value.questions.flatMap((q, i) => questionIssues(q).map((m) => `Question ${i + 1}: ${m}`)),
]);
const runnable = computed(() => allIssues.value.length === 0 && draft.value.questions.length > 0);
const sendsChanged = computed(() => fingerprint(draft.value) !== fingerprint(current.value));
const runIsCurrent = (p: Prompt) => !!p.run && p.run.fingerprint === fingerprint(p);

const segments = computed(() => draft.value.template.split(/(<Job>|<Profile>)/));
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const fmt = (t: number) => dateFmt.format(t);

function select(id: string) {
  ensureDraft(id);
  selectedId.value = id;
  preview.value = null;
  removed.value = null;
  status.value = '';
}

function createPrompt() {
  const now = Date.now();
  const p: Prompt = { id: 'p_' + now.toString(36), title: 'Untitled Prompt', summary: '', createdAt: now, editedAt: now, archivedAt: null, template: '<Job>\n', questions: [], run: null };
  saved.push(p);
  select(p.id);
  nextTick(() => { titleEl.value?.focus(); titleEl.value?.select(); });
}

function save() {
  if (archived.value) return;
  if (!draft.value.title.trim()) { status.value = 'A Prompt needs a title before it can be saved.'; titleEl.value?.focus(); return; }
  if (!dirty.value) { status.value = 'Nothing to save.'; return; }
  const i = saved.findIndex((p) => p.id === selectedId.value);
  const next = { ...clone(draft.value), editedAt: Date.now(), run: saved[i].run };
  saved[i] = next;
  drafts[selectedId.value] = clone(next);
  status.value = 'Saved.';
  if (next.run && !runIsCurrent(next)) status.value = 'Saved. Earlier answers no longer match what would be sent; the Inbox ignores them until the next run.';
}

function discard() {
  drafts[selectedId.value] = clone(current.value);
  status.value = 'Changes discarded.';
}

function archive() {
  current.value.archivedAt = Date.now();
  drafts[selectedId.value] = clone(current.value);
  status.value = inboxPromptId.value === current.value.id
    ? 'Archived. It was the Inbox Prompt, so Inbox filters stopped applying. Choose another Prompt for the Inbox.'
    : 'Archived. It stays readable here and is excluded from runs.';
}

function restore() {
  current.value.archivedAt = null;
  drafts[selectedId.value] = clone(current.value);
  status.value = 'Restored.';
}

function insertPill(token: '<Job>' | '<Profile>') {
  const el = templateEl.value;
  const t = draft.value.template;
  const start = el?.selectionStart ?? t.length;
  const end = el?.selectionEnd ?? t.length;
  draft.value.template = t.slice(0, start) + token + t.slice(end);
  nextTick(() => { el?.focus(); el?.setSelectionRange(start + token.length, start + token.length); });
}

function templateKeydown(e: KeyboardEvent) {
  const el = e.target as HTMLTextAreaElement;
  if (e.altKey && (e.key === 'j' || e.key === 'J')) { e.preventDefault(); insertPill('<Job>'); return; }
  if (e.altKey && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); insertPill('<Profile>'); return; }
  if (el.selectionStart !== el.selectionEnd) return;
  const pos = el.selectionStart;
  const t = draft.value.template;
  for (const token of ['<Job>', '<Profile>']) {
    if (e.key === 'Backspace' && t.slice(0, pos).endsWith(token)) {
      e.preventDefault();
      draft.value.template = t.slice(0, pos - token.length) + t.slice(pos);
      nextTick(() => el.setSelectionRange(pos - token.length, pos - token.length));
      return;
    }
    if (e.key === 'Delete' && t.slice(pos).startsWith(token)) {
      e.preventDefault();
      draft.value.template = t.slice(0, pos) + t.slice(pos + token.length);
      nextTick(() => el.setSelectionRange(pos, pos));
      return;
    }
  }
}

function removeLevel(q: Question, i: number) {
  q.levels.splice(i, 1);
  if (q.levels.length < 2) q.thresholdOn = false;
}

function addQuestion(kind: Kind) {
  const q = question(kind, newId(), '');
  draft.value.questions.push(q);
  nextTick(() => document.getElementById(`jpc-instr-${q.id}`)?.focus());
}

function changeKind(q: Question, kind: Kind) {
  const oldId = q.id;
  Object.assign(q, question(kind, newId(), q.instructions));
  status.value = `Type changed; ${oldId} became ${q.id}, since earlier answers cannot answer a different type.`;
}

function move(i: number, dir: -1 | 1) {
  const qs = draft.value.questions;
  const j = i + dir;
  if (j < 0 || j >= qs.length) return;
  [qs[i], qs[j]] = [qs[j], qs[i]];
  const id = qs[j].id;
  nextTick(() => document.getElementById(`jpc-move-${id}-${dir}`)?.focus());
}

function removeQuestion(i: number) {
  const [q] = draft.value.questions.splice(i, 1);
  removed.value = { q, index: i };
  nextTick(() => document.getElementById('jpc-undo')?.focus());
}

function undoRemove() {
  if (!removed.value) return;
  draft.value.questions.splice(removed.value.index, 0, removed.value.q);
  removed.value = null;
}

function rowKeydown(e: KeyboardEvent, i: number) {
  if (!e.altKey || archived.value) return;
  if (e.key === 'ArrowUp') { e.preventDefault(); move(i, -1); }
  if (e.key === 'ArrowDown') { e.preventDefault(); move(i, 1); }
}

function tryOne() {
  const job = jobs.find((j) => j.id === previewJobId.value)!;
  const p = draft.value;
  const segs = job.page === null ? [] : p.template.split(/(<Job>|<Profile>)/).filter(Boolean).map((s) =>
    s === '<Job>' ? { src: 'job' as const, text: job.page! }
      : s === '<Profile>' ? { src: 'profile' as const, text: profileFilled.value ? PROFILE : '' }
        : { src: 'text' as const, text: s });
  preview.value = { jobId: job.id, fingerprint: fingerprint(p), outcome: simulate(p, job, profileFilled.value), segments: segs };
}

function runAll() {
  const p = current.value;
  const outcomes: Record<string, Outcome> = {};
  for (const job of jobs) outcomes[job.id] = simulate(p, job, true);
  p.run = { fingerprint: fingerprint(p), at: Date.now(), outcomes };
  if (drafts[p.id]) drafts[p.id].run = p.run;
  status.value = `Ran on ${jobs.length} Jobs.`;
}

function describe(q: Question | undefined, a: Answer) {
  if (!q) return 'question no longer in this Prompt';
  if (a.kind === 'noul') return `yes ${a.yes!.toFixed(2)} · no ${(1 - a.yes!).toFixed(2)}`;
  if (a.kind === 'score') {
    const n = q.levels.length;
    return `level ${a.level! + 1} of ${n} · “${q.levels[a.level!]?.label}”` + (n > 1 ? ` · ${(a.level! / (n - 1)).toFixed(2)}` : '');
  }
  return `“${a.option}”`;
}

const inboxPrompt = computed(() => savedById(inboxPromptId.value));
const inboxRows = computed(() => jobs.map((job) => {
  const p = inboxPrompt.value;
  if (!p) return { job, note: 'no Inbox Prompt', hidden: false };
  if (p.archivedAt !== null) return { job, note: 'Inbox Prompt archived', hidden: false };
  const o = p.run?.outcomes[job.id];
  if (!o) return { job, note: 'no result', hidden: false };
  if (!runIsCurrent(p)) return { job, note: 'stale result', hidden: false };
  if (o.status !== 'answered') return { job, note: o.status === 'skipped' ? 'skipped' : 'failed', hidden: false };
  const flags = Object.entries(o.answers).map(([id, a]) => flagOf(p.questions.find((q) => q.id === id), a));
  const deal = flags.includes('deal breaker');
  const low = flags.includes('below threshold');
  const hidden = (hideDeal.value && deal) || (hideRating.value && low);
  const note = [deal && 'deal breaker', low && 'below threshold'].filter(Boolean).join(' + ') || 'no flags';
  return { job, note, hidden };
}));
const hiddenCount = computed(() => inboxRows.value.filter((r) => r.hidden).length);

function rootKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
}

ensureDraft('p_remote');
runAll();
status.value = '';
</script>

<template>
  <AppLayout>
    <PageHeader title="Judgment">Prompt library and editor · prototype claude</PageHeader>
    <div class="jpc-root" @keydown="rootKeydown">
      <aside class="jpc-side">
        <section class="panel jpc-lib" aria-labelledby="jpc-lib-title">
          <h2 id="jpc-lib-title" class="panel-title">prompts</h2>
          <button type="button" class="jpc-btn jpc-new" @click="createPrompt">+ New Prompt</button>
          <ul class="jpc-list">
            <li v-for="p in active" :key="p.id">
              <button type="button" class="jpc-item" :aria-current="p.id === selectedId ? 'true' : undefined" @click="select(p.id)">
                <span class="jpc-item-title">{{ p.title || 'Untitled' }}<span v-if="isDirty(p.id)" class="jpc-dot" title="Unsaved changes"> ●<span class="visually-hidden">unsaved changes</span></span></span>
                <span v-if="p.summary" class="jpc-item-sum">{{ p.summary }}</span>
                <span class="jpc-item-meta">
                  <span>edited {{ fmt(p.editedAt) }}</span>
                  <span v-if="p.id === inboxPromptId" class="jpc-tag jpc-tag-inbox">inbox</span>
                  <span v-if="!p.questions.length" class="jpc-tag">draft</span>
                </span>
              </button>
            </li>
          </ul>
          <button type="button" class="jpc-link jpc-archived-toggle" :aria-expanded="showArchived" @click="showArchived = !showArchived">
            {{ showArchived ? '▾' : '▸' }} archived ({{ archivedList.length }})
          </button>
          <ul v-if="showArchived" class="jpc-list jpc-list-archived">
            <li v-for="p in archivedList" :key="p.id">
              <button type="button" class="jpc-item" :aria-current="p.id === selectedId ? 'true' : undefined" @click="select(p.id)">
                <span class="jpc-item-title">{{ p.title }}</span>
                <span class="jpc-item-meta"><span>archived {{ fmt(p.archivedAt!) }}</span><span v-if="p.id === inboxPromptId" class="jpc-tag jpc-tag-warn">inbox</span></span>
              </button>
            </li>
          </ul>
        </section>

        <section class="panel jpc-inbox" aria-labelledby="jpc-inbox-title">
          <h2 id="jpc-inbox-title" class="panel-title">inbox filters · simulated</h2>
          <label class="jpc-field">
            <span class="jpc-label">Prompt the Inbox uses</span>
            <select v-model="inboxPromptId" class="jpc-input">
              <option :value="null">None (no filters)</option>
              <option v-for="p in active" :key="p.id" :value="p.id">{{ p.title }}</option>
              <option v-if="inboxPrompt && inboxPrompt.archivedAt !== null" :value="inboxPrompt.id" disabled>{{ inboxPrompt.title }} (archived)</option>
            </select>
          </label>
          <p v-if="inboxPrompt && inboxPrompt.archivedAt !== null" class="jpc-warn" role="status">
            “{{ inboxPrompt.title }}” is archived, so its filters stopped applying. No other Prompt was picked for you.
          </p>
          <p v-else-if="inboxPrompt && !runIsCurrent(inboxPrompt)" class="jpc-note">Its answers are stale or missing; every Job stays visible until it runs again.</p>
          <label class="jpc-check"><input v-model="hideDeal" type="checkbox" class="jpc-checkbox"> Hide Jobs with any deal breaker</label>
          <label class="jpc-check"><input v-model="hideRating" type="checkbox" class="jpc-checkbox"> Hide Jobs with any rating below threshold</label>
          <p class="jpc-inbox-count" aria-live="polite"><strong>{{ jobs.length - hiddenCount }}</strong> of {{ jobs.length }} Jobs visible</p>
          <ul class="jpc-inbox-rows">
            <li v-for="r in inboxRows" :key="r.job.id" class="jpc-inbox-row" :class="{ 'jpc-is-hidden': r.hidden }">
              <span class="jpc-inbox-job">{{ r.job.company }}</span>
              <span class="jpc-inbox-note">{{ r.hidden ? 'hidden: ' : '' }}{{ r.note }}</span>
            </li>
          </ul>
        </section>
      </aside>

      <div class="jpc-editor">
        <section class="panel jpc-meta" aria-labelledby="jpc-meta-title">
          <h2 id="jpc-meta-title" class="panel-title">{{ archived ? 'prompt · archived, read-only' : 'prompt' }}</h2>
          <div class="jpc-meta-grid">
            <label class="jpc-field jpc-field-title">
              <span class="jpc-label">Title</span>
              <input ref="titleEl" v-model="draft.title" class="jpc-input jpc-title-input" :disabled="archived" :aria-invalid="!draft.title.trim()" required>
            </label>
            <label class="jpc-field">
              <span class="jpc-label">Summary <span class="jpc-quiet">optional, never sent to JEV</span></span>
              <input v-model="draft.summary" class="jpc-input" :disabled="archived" placeholder="What are you trying to evaluate?">
            </label>
          </div>
          <p class="jpc-stamps">
            created {{ fmt(current.createdAt) }} · edited {{ fmt(current.editedAt) }}<template v-if="current.archivedAt"> · archived {{ fmt(current.archivedAt) }}</template> · <code class="jpc-code">{{ current.id }}</code>
          </p>
          <div class="jpc-actions">
            <template v-if="!archived">
              <button type="button" class="jpc-btn jpc-btn-primary" :disabled="!dirty" @click="save">Save <kbd class="jpc-kbd">Ctrl S</kbd></button>
              <button type="button" class="jpc-btn" :disabled="!dirty" @click="discard">Discard</button>
              <button v-if="inboxPromptId !== current.id" type="button" class="jpc-btn" @click="inboxPromptId = current.id">Use for Inbox</button>
              <span v-else class="jpc-tag jpc-tag-inbox">the Inbox uses this Prompt</span>
              <button type="button" class="jpc-btn jpc-btn-quiet" :disabled="dirty" :title="dirty ? 'Save or discard first' : undefined" @click="archive">Archive</button>
            </template>
            <button v-else type="button" class="jpc-btn jpc-btn-primary" @click="restore">Restore</button>
          </div>
          <div class="jpc-readiness" :class="runnable ? 'jpc-ok' : 'jpc-not'" role="status">
            <template v-if="archived">Archived Prompts are excluded from new runs and from Inbox selection.</template>
            <template v-else-if="runnable">Runnable · {{ draft.questions.length }} question{{ draft.questions.length === 1 ? '' : 's' }}</template>
            <template v-else>
              <span>Draft, not runnable yet. Saving is fine.</span>
              <ul class="jpc-issues">
                <li v-if="!draft.questions.length">Add at least one question</li>
                <li v-for="m in allIssues" :key="m">{{ m }}</li>
              </ul>
            </template>
          </div>
          <p v-if="!archived && dirty && current.run" class="jpc-note">
            <template v-if="sendsChanged">These edits change what is sent to JEV. After saving, the {{ Object.keys(current.run.outcomes).length }} stored results stay readable but stop counting for the Inbox.</template>
            <template v-else>Only titles or filter rules changed. Stored answers stay current and are re-read with the new rules.</template>
          </p>
          <p v-if="status" class="jpc-status" role="status">{{ status }}</p>
        </section>

        <fieldset class="jpc-fieldset" :disabled="archived">
          <legend class="visually-hidden">Prompt definition</legend>
          <section class="panel jpc-tpl-panel" aria-labelledby="jpc-tpl-title">
            <h2 id="jpc-tpl-title" class="panel-title">context template · markdown</h2>
            <div class="jpc-toolbar" role="toolbar" aria-label="Insert pill">
              <button type="button" class="jpc-pill-btn jpc-pill-job" @click="insertPill('<Job>')">+ Job <kbd class="jpc-kbd">Alt J</kbd></button>
              <button type="button" class="jpc-pill-btn jpc-pill-profile" @click="insertPill('<Profile>')">+ Profile <kbd class="jpc-kbd">Alt P</kbd></button>
              <span class="jpc-quiet jpc-toolbar-hint">Pills are saved as literal <code class="jpc-code">&lt;Job&gt;</code> and <code class="jpc-code">&lt;Profile&gt;</code>. Backspace removes a whole pill.</span>
            </div>
            <div class="jpc-tpl">
              <div class="jpc-tpl-back" aria-hidden="true"><template v-for="(s, i) in segments" :key="i"><span v-if="s === '<Job>'" class="jpc-pill jpc-pill-job">{{ s }}</span><span v-else-if="s === '<Profile>'" class="jpc-pill jpc-pill-profile">{{ s }}</span><template v-else>{{ s }}</template></template>{{ '\n' }}</div>
              <textarea ref="templateEl" v-model="draft.template" class="jpc-tpl-input" spellcheck="false" aria-label="Context template" aria-describedby="jpc-tpl-help" @keydown="templateKeydown" />
            </div>
            <ul id="jpc-tpl-help" class="jpc-tpl-help">
              <li v-for="m in templateIssues" :key="m" class="jpc-err">{{ m }}</li>
              <li v-for="m in templateHints" :key="m" class="jpc-hint">{{ m }}</li>
              <li v-if="draft.template.includes('<Profile>')" class="jpc-quiet">Profile pill used: Jobs are skipped while the Profile is empty.</li>
              <li v-else class="jpc-quiet">No Profile pill: questions are answered from the Job Page alone.</li>
            </ul>
          </section>

          <section class="panel jpc-qs-panel" aria-labelledby="jpc-qs-title">
            <h2 id="jpc-qs-title" class="panel-title">questions · {{ draft.questions.length }} · answered independently, one request per Job</h2>
            <p v-if="!draft.questions.length" class="jpc-empty">No questions yet. A draft can be saved like this; it just cannot run.</p>
            <ol class="jpc-qs">
              <li v-for="(q, i) in draft.questions" :key="q.id" class="jpc-q" :class="`jpc-q-${q.kind}`" @keydown="rowKeydown($event, i)">
                <div class="jpc-q-head">
                  <span class="jpc-q-num" aria-hidden="true">{{ i + 1 }}</span>
                  <label class="jpc-q-kind">
                    <span class="visually-hidden">Type of question {{ i + 1 }}</span>
                    <select class="jpc-input jpc-select-kind" :value="q.kind" @change="changeKind(q, ($event.target as HTMLSelectElement).value as Kind)">
                      <option v-for="(label, k) in KIND_LABEL" :key="k" :value="k">{{ label }}</option>
                    </select>
                  </label>
                  <code class="jpc-code jpc-q-id" :title="'Stable question ID'">{{ q.id }}</code>
                  <span v-if="questionIssues(q).length" class="jpc-tag jpc-tag-warn">{{ questionIssues(q).length }} to fix</span>
                  <span class="jpc-q-tools">
                    <button :id="`jpc-move-${q.id}--1`" type="button" class="jpc-icon" :disabled="i === 0" :aria-label="`Move question ${i + 1} up`" title="Move up (Alt ↑)" @click="move(i, -1)">↑</button>
                    <button :id="`jpc-move-${q.id}-1`" type="button" class="jpc-icon" :disabled="i === draft.questions.length - 1" :aria-label="`Move question ${i + 1} down`" title="Move down (Alt ↓)" @click="move(i, 1)">↓</button>
                    <button type="button" class="jpc-icon jpc-icon-remove" :aria-label="`Remove question ${i + 1}`" title="Remove" @click="removeQuestion(i)">×</button>
                  </span>
                </div>

                <label class="jpc-field">
                  <span class="jpc-label">Instructions</span>
                  <textarea :id="`jpc-instr-${q.id}`" v-model="q.instructions" class="jpc-input jpc-instr" rows="2" :aria-invalid="!q.instructions.trim()" placeholder="Ask one thing about the Job" />
                </label>

                <template v-if="q.kind === 'noul'">
                  <div class="jpc-two">
                    <label class="jpc-field"><span class="jpc-label">Yes means <span class="jpc-quiet">optional</span></span><input v-model="q.yes" class="jpc-input"></label>
                    <label class="jpc-field"><span class="jpc-label">No means <span class="jpc-quiet">optional</span></span><input v-model="q.no" class="jpc-input"></label>
                  </div>
                  <label class="jpc-check jpc-deal"><input v-model="q.dealBreaker" type="checkbox" class="jpc-checkbox"> Deal breaker</label>
                  <p v-if="q.dealBreaker" class="jpc-rule jpc-rule-deal">
                    <strong>Yes means deal breaker.</strong> Flags a Job when the yes probability is 0.70 or higher (recommended starting point). Word the question as the unwanted condition, not as a requirement.
                  </p>
                </template>

                <template v-if="q.kind === 'score'">
                  <p class="jpc-label">Levels, least to most acceptable <span class="jpc-quiet">{{ q.levels.length }} of 10</span></p>
                  <ol class="jpc-levels">
                    <li v-for="(l, li) in q.levels" :key="l.key" class="jpc-level">
                      <span class="jpc-level-idx" aria-hidden="true">{{ li }}</span>
                      <input v-model="l.label" class="jpc-input" :aria-label="`Level ${li + 1} description`" :aria-invalid="!l.label.trim()">
                      <span v-if="q.thresholdOn && q.levels.length > 1" class="jpc-level-norm" :class="{ 'jpc-flagged': li / (q.levels.length - 1) < q.threshold }">{{ (li / (q.levels.length - 1)).toFixed(2) }}<span class="jpc-level-flag">{{ li / (q.levels.length - 1) < q.threshold ? ' flag' : ' pass' }}</span></span>
                      <button type="button" class="jpc-icon" :disabled="q.levels.length <= 1" :aria-label="`Remove level ${li + 1}`" @click="removeLevel(q, li)">×</button>
                    </li>
                  </ol>
                  <button type="button" class="jpc-link" :disabled="q.levels.length >= 10" @click="q.levels.push({ key: key(), label: '' })">+ level</button>
                  <label class="jpc-check"><input v-model="q.thresholdOn" type="checkbox" class="jpc-checkbox" :disabled="q.levels.length < 2"> Acceptable threshold<span v-if="q.levels.length < 2" class="jpc-quiet"> · a one-level rating has no range</span></label>
                  <div v-if="q.thresholdOn" class="jpc-rule jpc-rule-score">
                    <input v-model.number="q.threshold" type="range" min="0" max="1" step="0.05" class="jpc-range" :aria-label="`Threshold for question ${i + 1}`" :aria-valuetext="q.threshold.toFixed(2)">
                    <output class="jpc-range-out">{{ q.threshold.toFixed(2) }}</output>
                    <span>Score ÷ {{ q.levels.length - 1 }} (last level). Flags strictly below {{ q.threshold.toFixed(2) }}; equal passes.</span>
                  </div>
                </template>

                <template v-if="q.kind === 'choice'">
                  <p class="jpc-label">Options <span class="jpc-quiet">{{ q.options.length }} of 255 · informational, never filters</span></p>
                  <ul class="jpc-options">
                    <li v-for="(o, oi) in q.options" :key="o.key" class="jpc-option">
                      <input v-model="o.name" class="jpc-input" :aria-label="`Option ${oi + 1} name`" placeholder="name" :aria-invalid="!o.name.trim() || q.options.filter((x) => x.name.trim().toLowerCase() === o.name.trim().toLowerCase()).length > 1">
                      <input v-model="o.description" class="jpc-input" :aria-label="`Option ${oi + 1} description`" placeholder="description (optional)">
                      <button type="button" class="jpc-icon" :disabled="q.options.length <= 1" :aria-label="`Remove option ${oi + 1}`" @click="q.options.splice(oi, 1)">×</button>
                    </li>
                  </ul>
                  <button type="button" class="jpc-link" :disabled="q.options.length >= 255" @click="q.options.push({ key: key(), name: '', description: '' })">+ option</button>
                </template>

                <ul v-if="questionIssues(q).length" class="jpc-q-issues">
                  <li v-for="m in questionIssues(q)" :key="m">{{ m }}</li>
                </ul>
              </li>
            </ol>
            <p v-if="removed" class="jpc-undo-bar" role="status">
              Removed {{ removed.q.id }}. <button id="jpc-undo" type="button" class="jpc-link" @click="undoRemove">Undo</button>
            </p>
            <div class="jpc-add">
              <span class="jpc-quiet">Add</span>
              <button type="button" class="jpc-btn" @click="addQuestion('noul')">+ Yes / No</button>
              <button type="button" class="jpc-btn" @click="addQuestion('score')">+ Rating</button>
              <button type="button" class="jpc-btn" @click="addQuestion('choice')">+ Single choice</button>
              <span class="jpc-quiet jpc-add-hint">Alt ↑ / ↓ inside a row moves it</span>
            </div>
          </section>
        </fieldset>

        <section class="panel jpc-try" aria-labelledby="jpc-try-title">
          <h2 id="jpc-try-title" class="panel-title">try on one job · simulated, changes nothing</h2>
          <div class="jpc-try-controls">
            <label class="jpc-field">
              <span class="jpc-label">Synthetic Job</span>
              <select v-model="previewJobId" class="jpc-input">
                <option v-for="j in jobs" :key="j.id" :value="j.id">{{ j.company }} · {{ j.title }}{{ j.page === null ? ' (no Job Page)' : '' }}</option>
              </select>
            </label>
            <label class="jpc-check"><input v-model="profileFilled" type="checkbox" class="jpc-checkbox"> Profile has content</label>
            <button type="button" class="jpc-btn jpc-btn-primary" :disabled="!runnable || archived" @click="tryOne">Try this draft</button>
          </div>
          <p v-if="!runnable && !archived" class="jpc-quiet jpc-try-why">Fix the readiness list above to try it. Unsaved edits are fine.</p>
          <div v-if="preview" class="jpc-try-out">
            <p v-if="preview.fingerprint !== fingerprint(draft)" class="jpc-warn" role="status">The draft changed since this try; run it again to see answers for what you have now.</p>
            <div class="jpc-try-grid">
              <div>
                <h3 class="jpc-h3">state sent to JEV <span class="jpc-quiet">· placeholders expanded once, shown as plain text</span></h3>
                <pre v-if="preview.segments.length" class="jpc-state"><span v-for="(s, i) in preview.segments" :key="i" :class="`jpc-src-${s.src}`">{{ s.text || (s.src === 'profile' ? '(empty Profile)' : '') }}</span></pre>
                <p v-else class="jpc-empty">Nothing to expand: this Job has no cached Job Page.</p>
                <p class="jpc-legend"><span class="jpc-src-job">Job Page</span> <span class="jpc-src-profile">Profile</span> <span class="jpc-src-text">your text</span></p>
              </div>
              <div>
                <h3 class="jpc-h3">answers</h3>
                <p v-if="preview.outcome.status === 'skipped'" class="jpc-outcome jpc-outcome-skip"><strong>Skipped</strong> · {{ preview.outcome.reason }}. Nothing was sent; this is not a “no”.</p>
                <p v-else-if="preview.outcome.status === 'failed'" class="jpc-outcome jpc-outcome-fail"><strong>Evaluation failed</strong> · {{ preview.outcome.reason }}. No answers; filters ignore this Job.</p>
                <template v-else>
                  <p class="jpc-quiet">responded: <code class="jpc-code">{{ preview.outcome.model }}</code></p>
                  <ol class="jpc-answers">
                    <li v-for="q in draft.questions" :key="q.id" class="jpc-answer">
                      <template v-if="preview.outcome.answers[q.id]">
                        <span class="jpc-answer-q">{{ q.instructions }}</span>
                        <span v-if="q.kind === 'noul'" class="jpc-bar" aria-hidden="true"><span class="jpc-bar-fill" :style="{ width: preview.outcome.answers[q.id].yes! * 100 + '%' }" /><span class="jpc-bar-mark" /></span>
                        <span class="jpc-answer-a">{{ describe(q, preview.outcome.answers[q.id]) }}</span>
                        <span v-if="flagOf(q, preview.outcome.answers[q.id])" class="jpc-tag jpc-tag-flag">{{ flagOf(q, preview.outcome.answers[q.id]) }}</span>
                        <span v-else-if="q.kind === 'choice'" class="jpc-tag">informational</span>
                        <span v-else class="jpc-tag">no flag</span>
                      </template>
                      <span v-else class="jpc-quiet">{{ q.id }} was added after this try</span>
                    </li>
                  </ol>
                </template>
              </div>
            </div>
          </div>
        </section>

        <section class="panel jpc-run" aria-labelledby="jpc-run-title">
          <h2 id="jpc-run-title" class="panel-title">run on all jobs · simulated</h2>
          <div class="jpc-run-head">
            <button type="button" class="jpc-btn" :disabled="archived || dirty || !runnable" @click="runAll">Run saved Prompt on {{ jobs.length }} Jobs</button>
            <span class="jpc-quiet">{{ archived ? 'Archived Prompts cannot run.' : dirty ? 'Save first; runs use the saved Prompt only.' : !runnable ? 'Not runnable yet.' : 'One JEV request per Job, using cached Job Pages.' }}</span>
          </div>
          <template v-if="current.run">
            <p class="jpc-quiet">
              last run {{ fmt(current.run.at) }} ·
              <strong v-if="runIsCurrent(current)" class="jpc-ok-text">matches the saved Prompt</strong>
              <strong v-else class="jpc-warn-text">stale: the template or questions changed since</strong>
            </p>
            <table class="jpc-table">
              <thead><tr><th class="jpc-th">Job</th><th class="jpc-th">Outcome</th><th class="jpc-th">Flags</th></tr></thead>
              <tbody>
                <tr v-for="j in jobs" :key="j.id" class="jpc-tr">
                  <td class="jpc-td">{{ j.company }}<span class="jpc-quiet jpc-td-sub">{{ j.title }}</span></td>
                  <td class="jpc-td">
                    <template v-for="o in [current.run.outcomes[j.id]]" :key="j.id">
                      <span v-if="o.status === 'skipped'" class="jpc-outcome-skip">skipped · {{ o.reason }}</span>
                      <span v-else-if="o.status === 'failed'" class="jpc-outcome-fail">failed · {{ o.reason }}</span>
                      <span v-else>answered · {{ o.model }}</span>
                    </template>
                  </td>
                  <td class="jpc-td">
                    <template v-for="o in [current.run.outcomes[j.id]]" :key="j.id">
                      <span v-if="o.status === 'answered'" class="jpc-flags">
                        <template v-for="(a, id) in o.answers" :key="id"><span v-if="flagOf(current.questions.find((q) => q.id === id), a)" class="jpc-tag jpc-tag-flag">{{ flagOf(current.questions.find((q) => q.id === id), a) }}</span></template>
                        <span v-if="!Object.entries(o.answers).some(([id, a]) => flagOf(current.questions.find((q) => q.id === id), a))" class="jpc-quiet">none</span>
                      </span>
                      <span v-else class="jpc-quiet">none; stays visible</span>
                    </template>
                  </td>
                </tr>
              </tbody>
            </table>
          </template>
          <p v-else class="jpc-empty">Not run yet.</p>
        </section>

        <details class="jpc-notes">
          <summary class="jpc-notes-sum">open questions this prototype raised</summary>
          <ul class="jpc-notes-list">
            <li>Is 0.70 a fixed rule or a per-question setting? Here it is fixed and only explained.</li>
            <li>When the archived Inbox Prompt is restored, should its filters resume? Here they do, since the selection was kept.</li>
            <li>Changing a question's type mints a new ID here. The spec only says IDs are stable.</li>
            <li>Typing <code class="jpc-code">&lt;Job&gt;</code> by hand makes a real pill. Should the literal be escapable in your own text?</li>
            <li>Job Page text can contain <code class="jpc-code">&lt;Profile&gt;</code>; it stays literal because expansion runs once (see Orchard Labs).</li>
            <li>Rule-only edits keep answers current, so the Inbox changes without a run. A Run's results also outlive edits: they stay readable but stop counting.</li>
          </ul>
        </details>
      </div>
    </div>
  </AppLayout>
</template>
