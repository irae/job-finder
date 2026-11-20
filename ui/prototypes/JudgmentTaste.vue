<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import AppLayout from '../AppLayout.vue';
import PageHeader from '../PageHeader.vue';
import './judgment-taste.css';

type Kind = 'noul' | 'score' | 'choice';
type Question = { id: number; kind: Kind; text: string; yes: string; no: string; deal: boolean; levels: string[]; threshold: number | null; options: { id: number; name: string; detail: string }[] };
type Prompt = { id: number; title: string; summary: string; created: string; edited: string; archived: boolean; template: string; questions: Question[] };
const kinds = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' };
let serial = 0;
function question(kind: Kind): Question {
  return { id: ++serial, kind, text: '', yes: '', no: '', deal: false, levels: ['', ''], threshold: null, options: [{ id: ++serial, name: '', detail: '' }] };
}
const screening = [
  { ...question('noul'), text: 'Does this Job require regular office attendance?', deal: true },
  { ...question('score'), text: 'How much of the work involves design systems?', levels: ['None mentioned', 'Occasional maintenance', 'A substantial part', 'The primary focus'], threshold: 0.5 },
  { ...question('choice'), text: 'Which team would own this work?', options: [{ id: ++serial, name: 'Product', detail: '' }, { id: ++serial, name: 'Platform', detail: 'Shared tooling and components' }] },
];
const first: Prompt = { id: ++serial, title: 'First-pass screen', summary: 'Check office attendance, design systems work, and team ownership.', created: '2026-11-16', edited: '2026-11-19', archived: false, template: '<Job>\n\n## Candidate background\n<Profile>\n\nUse only the evidence above.', questions: screening };
const library = ref<Prompt[]>([
  first,
  { ...first, id: ++serial, title: 'Job Page only', summary: 'An empty starting point for Job-only questions.', edited: first.created, template: '<Job>', questions: [] },
  { ...first, id: ++serial, title: 'Team ownership', summary: 'An earlier categorization experiment.', archived: true, template: '<Job>', questions: [{ ...screening[2]!, id: ++serial }] },
]);
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const drafts = reactive<Record<number, Prompt>>({ [first.id]: clone(first) });
const selected = ref(first.id);
const inbox = ref<number | null>(first.id);
const saved = computed(() => library.value.find(p => p.id === selected.value)!);
const draft = computed(() => drafts[selected.value]!);
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value));
const active = computed(() => library.value.filter(p => !p.archived));
const archived = computed(() => library.value.filter(p => p.archived));
const message = ref('');
const expandedQuestion = ref<number>();
const titleField = ref<HTMLInputElement>();
const templateField = ref<HTMLTextAreaElement>();
const editing = ref(false);
let caret: [number, number] | null = null;
const date = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const today = () => new Date().toISOString().slice(0, 10);

function open(p: Prompt) {
  drafts[p.id] ??= clone(p);
  selected.value = p.id;
  expandedQuestion.value = undefined;
  editing.value = false;
  caret = null;
  message.value = '';
}
async function create() {
  const p = { id: ++serial, title: '', summary: '', created: today(), edited: today(), archived: false, template: '<Job>', questions: [] };
  library.value.push(p);
  open(p);
  await nextTick();
  titleField.value?.focus();
}
function save() {
  if (!draft.value.title.trim() || saved.value.archived) return;
  draft.value.title = draft.value.title.trim();
  draft.value.edited = today();
  Object.assign(saved.value, clone(draft.value));
  message.value = 'Prompt saved for this session.';
}
function archive() {
  if (dirty.value) return;
  saved.value.archived = !saved.value.archived;
  draft.value.archived = saved.value.archived;
  if (saved.value.archived && inbox.value === selected.value) {
    inbox.value = null;
    message.value = 'Prompt archived. Inbox filters stopped; no replacement selected.';
  } else {
    message.value = saved.value.archived ? 'Prompt archived.' : 'Prompt restored. Inbox selection unchanged.';
  }
}
function remember() {
  if (templateField.value) caret = [templateField.value.selectionStart, templateField.value.selectionEnd];
}
async function editTemplate(pill?: string) {
  remember();
  editing.value = true;
  await nextTick();
  const field = templateField.value;
  if (!field) return;
  const [start, end] = caret ?? [field.value.length, field.value.length];
  if (pill) {
    draft.value.template = field.value.slice(0, start) + pill + field.value.slice(end);
    await nextTick();
  }
  field.focus();
  field.setSelectionRange(pill ? start + pill.length : start, pill ? start + pill.length : end);
  remember();
}
const parts = computed(() => draft.value.template.split(/(<Job>|<Profile>)/));
const problems = computed(() => [
  ...(!draft.value.template.includes('<Job>') ? ['Insert the Job pill in the context template.'] : []),
  ...(!draft.value.questions.length ? ['Add at least one question.'] : []),
  ...draft.value.questions.flatMap((q, i) => {
    const names = q.options.map(o => o.name.trim().toLowerCase());
    return [
      ...(!q.text.trim() ? [`Question ${i + 1}: write instructions.`] : []),
      ...(q.kind === 'score' && q.levels.some(l => !l.trim()) ? [`Question ${i + 1}: describe every rating level.`] : []),
      ...(q.kind === 'choice' && (names.includes('') || new Set(names).size !== names.length) ? [`Question ${i + 1}: give every option a distinct name.`] : []),
    ];
  }),
]);
function add(kind: Kind) {
  const q = question(kind);
  draft.value.questions.push(q);
  toggleQuestion(q.id);
}
async function toggleQuestion(id: number) {
  expandedQuestion.value = expandedQuestion.value === id ? undefined : id;
  if (expandedQuestion.value === id) {
    await nextTick();
    document.getElementById(`jpt-question-${id}`)?.focus();
  }
}
function move(index: number, offset: number) {
  const rows = draft.value.questions;
  const row = rows[index];
  if (!row || !rows[index + offset]) return;
  rows.splice(index, 1);
  rows.splice(index + offset, 0, row);
  nextTick(() => document.getElementById(`jpt-row-${row.id}`)?.focus());
}
function remove(index: number) {
  draft.value.questions.splice(index, 1);
  expandedQuestion.value = undefined;
  nextTick(() => document.getElementById('jpt-add')?.focus());
}
function removeLevel(q: Question, index: number) {
  q.levels.splice(index, 1);
  if (q.levels.length < 2) q.threshold = null;
}
const jobs = [
  { title: 'Component engineer', page: 'Fable Transit · Component engineer\nThree days a week in the depot office. Maintain a component library alongside feature work. Report to Platform.\nLiteral text in the Job Page: <Profile>.', yes: 0.70, fit: 0.34 },
  { title: 'Design systems lead', page: 'Dotted Atlas · Design systems lead\nRemote. Lead design tokens and shared components. Report to Platform.', yes: 0.69, fit: 1 },
  { title: 'Frontend engineer (no Job Page)', page: '', yes: 0, fit: 0 },
  { title: 'UI engineer (evaluation failure)', page: 'Index Grove · UI engineer\nBuild internal tools.', yes: 0, fit: 0, fail: true },
];
const jobIndex = ref(0);
const withProfile = ref(true);
const hideDeal = ref(false);
const hideLow = ref(false);
const profile = 'Synthetic Profile: frontend engineer with component library and accessibility experience.';
function signature(p: Prompt) {
  return JSON.stringify([p.template, p.questions.map(q => {
    const criteria = q.kind === 'noul' ? [q.yes, q.no] : q.kind === 'score' ? q.levels : q.options.map(o => [o.name, o.detail]);
    return [q.id, q.kind, q.text, criteria];
  })]);
}
type Proof = { promptId: number; input: string; job: number; profile: boolean; state: string; outcome: string; status: 'done' | 'skipped' | 'failed'; answers: { id: number; text: string; kind: Kind; label: string; value: number | null }[] };
function simulate(p: Prompt, index: number, hasProfile: boolean): Proof {
  const job = jobs[index]!;
  const result: Proof = { promptId: p.id, input: signature(p), job: index, profile: hasProfile, state: '', outcome: '', status: 'done', answers: [] };
  if (!job.page || (!hasProfile && p.template.includes('<Profile>'))) {
    result.status = 'skipped';
    result.outcome = !job.page ? 'No cached Job Page.' : 'This template uses Profile, but no Profile was supplied.';
    return result;
  }
  result.state = p.template.replace(/<Job>|<Profile>/g, token => token === '<Job>' ? job.page : profile);
  if (job.fail) {
    result.status = 'failed';
    result.outcome = 'The simulated Judge returned no answers.';
    return result;
  }
  result.answers = p.questions.map(q => {
    const max = q.levels.length - 1;
    const raw = Math.round(job.fit * max);
    const label = q.kind === 'noul' ? `Yes ${job.yes.toFixed(2)} / No ${(1 - job.yes).toFixed(2)}`
      : q.kind === 'score' ? `${q.levels[raw]} · level ${raw + 1}/${max + 1}${max ? ` · normalized ${raw}/${max}` : ' · no range'}`
      : q.options.find(o => o.name.toLowerCase() === 'platform')?.name ?? q.options[0]!.name;
    return { id: q.id, text: q.text, kind: q.kind, label, value: q.kind === 'noul' ? job.yes : q.kind === 'score' && max ? raw / max : null };
  });
  return result;
}
const proof = ref<Proof>(simulate(first, 0, true));
const shown = computed(() => proof.value.promptId === selected.value ? proof.value : null);
const stale = computed(() => shown.value && (shown.value.input !== signature(draft.value) || shown.value.job !== jobIndex.value || (draft.value.template.includes('<Profile>') && shown.value.profile !== withProfile.value)));
function flag(answer: Proof['answers'][number]) {
  if (stale.value || saved.value.archived || answer.value === null) return '';
  const q = draft.value.questions.find(item => item.id === answer.id);
  if (q?.kind === 'noul' && q.deal && answer.value >= 0.70) return 'Deal breaker';
  if (q?.kind === 'score' && q.threshold !== null && answer.value < q.threshold) return 'Below threshold';
  return '';
}
const wouldHide = computed(() => shown.value?.answers.some(a => (hideDeal.value && flag(a) === 'Deal breaker') || (hideLow.value && flag(a) === 'Below threshold')));
</script>

<template>
  <AppLayout>
    <PageHeader title="Judgment">Configure Prompts and try them on a sample Job. Prototype · changes reset on reload.</PageHeader>
    <div class="jpt-root">
      <nav class="jpt-jumps" aria-label="On this page"><a href="#jpt-library">Library</a><a href="#jpt-editor">Editor</a><a href="#jpt-proof">Try one Job</a></nav>
      <section id="jpt-library" class="panel jpt-library" aria-labelledby="jpt-library-title">
        <h2 id="jpt-library-title" class="panel-title">prompt library</h2>
        <button class="jpt-button jpt-new" type="button" @click="create">+ New Prompt</button>
        <ul class="jpt-list">
          <li v-for="p in active" :key="p.id">
            <button class="jpt-entry" type="button" :aria-current="selected === p.id ? 'true' : undefined" @click="open(p)">
              <strong>{{ p.title || 'Untitled Prompt' }}</strong>
              <span v-if="p.summary">{{ p.summary }}</span>
              <small>Edited {{ date.format(new Date(p.edited)) }}</small>
              <small v-if="inbox === p.id" class="jpt-tag">Inbox Prompt</small>
            </button>
          </li>
        </ul>
        <details v-if="archived.length" class="jpt-archives">
          <summary class="jpt-summary">Archived ({{ archived.length }})</summary>
          <ul class="jpt-list">
            <li v-for="p in archived" :key="p.id">
              <button class="jpt-entry" type="button" :aria-current="selected === p.id ? 'true' : undefined" @click="open(p)">
                <strong>{{ p.title }}</strong><span>{{ p.summary }}</span><small>Edited {{ date.format(new Date(p.edited)) }}</small>
              </button>
            </li>
          </ul>
        </details>
        <div class="jpt-inbox">
          <div>
            <label class="jpt-label" for="jpt-inbox-select">Inbox Prompt</label>
            <select id="jpt-inbox-select" v-model="inbox" class="jpt-input">
              <option :value="null">None</option>
              <option v-for="p in active.filter(p => p.title)" :key="p.id" :value="p.id">{{ p.title }}</option>
            </select>
          </div>
          <p class="jpt-note">{{ inbox === null ? 'Filters off. Choose a Prompt to use its matching results.' : 'Only matching Judgments from this Prompt can hide Jobs.' }}</p>
        </div>
      </section>

      <section id="jpt-editor" class="panel jpt-editor" aria-labelledby="jpt-editor-title">
        <h2 id="jpt-editor-title" class="panel-title">prompt editor</h2>
        <div class="jpt-dochead">
          <div class="jpt-bar">
            <span class="jpt-status">{{ saved.archived ? 'Archived · read only' : dirty ? 'Unsaved edits' : saved.title ? 'Saved' : 'New Prompt' }}</span>
            <div class="jpt-actions">
              <button v-if="dirty" class="jpt-button" type="button" @click="drafts[selected] = clone(saved); message = 'Edits discarded.'">Discard edits</button>
              <button class="jpt-button" type="button" :disabled="dirty || !saved.title" @click="archive">{{ saved.archived ? 'Restore' : 'Archive' }}</button>
              <button v-if="!saved.archived" class="jpt-button jpt-primary" type="button" :disabled="!dirty || !draft.title.trim()" @click="save">Save Prompt</button>
            </div>
          </div>
          <p v-if="message" class="jpt-message" role="status">{{ message }}</p>
          <label class="jpt-label">Title <input ref="titleField" v-model="draft.title" class="jpt-input jpt-name" :readonly="saved.archived" placeholder="Name this Prompt" required></label>
          <label class="jpt-label">Summary <span class="jpt-note">(optional)</span><textarea v-model="draft.summary" class="jpt-input jpt-summary-input" :readonly="saved.archived" rows="1" placeholder="What are you trying to evaluate?" /></label>
          <p class="jpt-note">Created {{ date.format(new Date(saved.created)) }} / Edited {{ date.format(new Date(saved.edited)) }}</p>
        </div>

        <div class="jpt-block">
          <div class="jpt-bar">
            <h3 class="jpt-heading">Context template</h3>
            <button v-if="!saved.archived" class="jpt-button" type="button" @click="editing ? (remember(), editing = false) : editTemplate()">{{ editing ? 'Show pills' : 'Edit Markdown' }}</button>
          </div>
          <div v-if="!saved.archived" class="jpt-inserts" aria-label="Insert template pills" role="group">
            <span class="jpt-note">Insert at cursor</span>
            <button class="jpt-pill" type="button" @click="editTemplate('<Job>')">+ Job</button>
            <button class="jpt-pill" type="button" @click="editTemplate('<Profile>')">+ Profile</button>
          </div>
          <textarea v-if="editing && !saved.archived" ref="templateField" v-model="draft.template" class="jpt-input jpt-source" aria-label="Context template Markdown" rows="6" @blur="remember" />
          <pre v-else class="jpt-source jpt-marked"><template v-for="(part, i) in parts" :key="i"><span v-if="part === '<Job>' || part === '<Profile>'" class="jpt-pill"><span aria-hidden="true">↳ </span>{{ part.slice(1, -1) }}</span><template v-else>{{ part }}</template></template><span v-if="!draft.template" class="jpt-note">Empty template</span></pre>
          <p class="jpt-note">Job uses the cached Job Page. Profile is optional. Pills save as literal placeholders.</p>
        </div>

        <div class="jpt-block">
          <div class="jpt-bar"><h3 class="jpt-heading">Questions <span class="jpt-count">{{ draft.questions.length }}</span></h3></div>
          <p v-if="!draft.questions.length" class="jpt-note">No questions yet. You can save this Prompt before adding any.</p>
          <ol v-else class="jpt-questions">
            <li v-for="(q, index) in draft.questions" :key="q.id" class="jpt-question">
              <button :id="`jpt-row-${q.id}`" class="jpt-question-toggle" type="button" :aria-expanded="expandedQuestion === q.id" :aria-controls="`jpt-form-${q.id}`" @click="toggleQuestion(q.id)">
                <span class="jpt-number">{{ String(index + 1).padStart(2, '0') }}</span>
                <span class="jpt-rowtext"><small class="jpt-kind">{{ kinds[q.kind] }}<template v-if="q.deal"> · Deal breaker</template><template v-if="q.threshold !== null"> · Min {{ q.threshold.toFixed(2) }}</template></small><strong>{{ q.text.trim() || 'Instructions needed' }}</strong></span>
                <span class="jpt-disclosure" aria-hidden="true">{{ expandedQuestion === q.id ? '−' : '+' }}</span>
              </button>
              <div v-show="expandedQuestion === q.id" :id="`jpt-form-${q.id}`" class="jpt-question-body">
                <fieldset class="jpt-fields" :disabled="saved.archived" :aria-label="`Question ${index + 1} settings`">
                  <label class="jpt-label">Instructions <textarea :id="`jpt-question-${q.id}`" v-model="q.text" class="jpt-input" rows="2" /></label>
                  <template v-if="q.kind === 'noul'">
                    <label class="jpt-label">Yes description (optional)<input v-model="q.yes" class="jpt-input"></label>
                    <label class="jpt-label">No description (optional)<input v-model="q.no" class="jpt-input"></label>
                    <label class="jpt-check"><input v-model="q.deal" class="jpt-checkinput" type="checkbox"> Deal breaker</label>
                    <p v-if="q.deal" class="jpt-note"><strong>Yes means deal breaker.</strong> Ask about the unwanted condition. This preview uses the recommended cutoff: Yes at 0.70 or higher.</p>
                  </template>
                  <template v-else-if="q.kind === 'score'">
                    <p class="jpt-note">Describe levels from least to most acceptable.</p>
                    <div v-for="(_, i) in q.levels" :key="i" class="jpt-criterion">
                      <label class="jpt-label">Level {{ i + 1 }}<input v-model="q.levels[i]" class="jpt-input"></label>
                      <button v-if="!saved.archived" class="jpt-button" type="button" :disabled="q.levels.length === 1" :aria-label="`Remove level ${i + 1}`" @click="removeLevel(q, i)">Remove</button>
                    </div>
                    <button v-if="!saved.archived" class="jpt-button jpt-fit" type="button" :disabled="q.levels.length >= 10" @click="q.levels.push('')">+ Level ({{ q.levels.length }}/10)</button>
                    <label class="jpt-check"><input class="jpt-checkinput" type="checkbox" :checked="q.threshold !== null" :disabled="q.levels.length < 2" @change="q.threshold = q.threshold === null ? 0.5 : null"> Acceptable threshold</label>
                    <p v-if="q.levels.length < 2" class="jpt-note">Add a second level to set a threshold.</p>
                    <template v-if="q.threshold !== null">
                      <label class="jpt-label">Minimum {{ q.threshold.toFixed(2) }} <input v-model.number="q.threshold" class="jpt-range" type="range" min="0" max="1" step="0.01"></label>
                      <p class="jpt-note">Divide the zero-based level index by the last index. Only values strictly below the minimum are flagged.</p>
                    </template>
                  </template>
                  <template v-else>
                    <p class="jpt-note">Informational only. For a category that rules out a Job, add a Yes / No question.</p>
                    <div v-for="(option, i) in q.options" :key="option.id" class="jpt-option">
                      <div class="jpt-criterion">
                        <label class="jpt-label">Option {{ i + 1 }} name<input v-model="option.name" class="jpt-input"></label>
                        <button v-if="!saved.archived" class="jpt-button" type="button" :disabled="q.options.length === 1" :aria-label="`Remove option ${i + 1}`" @click="q.options.splice(i, 1)">Remove</button>
                      </div>
                      <label class="jpt-label">Description (optional)<input v-model="option.detail" class="jpt-input"></label>
                    </div>
                    <button v-if="!saved.archived" class="jpt-button jpt-fit" type="button" :disabled="q.options.length >= 255" @click="q.options.push({ id: ++serial, name: '', detail: '' })">+ Option ({{ q.options.length }}/255)</button>
                  </template>
                </fieldset>
                <div v-if="!saved.archived" class="jpt-actions">
                  <button class="jpt-button" type="button" :disabled="index === 0" @click="move(index, -1)">Move up</button>
                  <button class="jpt-button" type="button" :disabled="index === draft.questions.length - 1" @click="move(index, 1)">Move down</button>
                  <button class="jpt-button jpt-remove" type="button" @click="remove(index)">Remove question</button>
                </div>
              </div>
            </li>
          </ol>
          <div v-if="!saved.archived" class="jpt-actions jpt-add" role="group" aria-label="Add a question">
            <button v-for="(label, kind) in kinds" :id="kind === 'noul' ? 'jpt-add' : undefined" :key="kind" class="jpt-button" type="button" @click="add(kind)">+ {{ label }}</button>
          </div>
        </div>
      </section>

      <section id="jpt-proof" class="panel jpt-proof" aria-labelledby="jpt-proof-title">
        <h2 id="jpt-proof-title" class="panel-title">try one job</h2>
        <div class="jpt-proof-top">
          <div>
            <label class="jpt-label" for="jpt-job-select">Synthetic Job</label>
            <select id="jpt-job-select" v-model="jobIndex" class="jpt-input"><option v-for="(job, i) in jobs" :key="job.title" :value="i">{{ job.title }}</option></select>
          </div>
          <label class="jpt-check"><input v-model="withProfile" class="jpt-checkinput" type="checkbox"> Supply synthetic Profile</label>
          <button class="jpt-button jpt-primary jpt-fit" type="button" :disabled="saved.archived || !!problems.length" @click="proof = simulate(draft, jobIndex, withProfile)">Try current edits</button>
          <p class="jpt-note">Simulated answers. Trying edits never changes the Inbox.</p>
          <p v-if="saved.archived" class="jpt-note">Restore this Prompt to try it again.</p>
          <ul v-else-if="problems.length" class="jpt-errors" aria-label="Before trying this Prompt"><li v-for="problem in problems" :key="problem">{{ problem }}</li></ul>
        </div>
        <div v-if="shown" class="jpt-proof-body" aria-live="polite">
          <div class="jpt-bar"><h3 class="jpt-heading">{{ shown.status === 'done' ? 'Judgment' : shown.status === 'skipped' ? 'Skipped' : 'Evaluation failed' }}</h3><span class="jpt-tag">{{ stale ? 'Stale' : 'Simulated' }}</span></div>
          <p class="jpt-note">{{ jobs[shown.job]?.title }}<template v-if="shown.status === 'done'"> / demo-judge</template></p>
          <p v-if="stale" class="jpt-message">Inputs changed. These answers do not trigger filters.</p>
          <p v-if="shown.outcome" class="jpt-outcome">{{ shown.outcome }}</p>
          <dl v-if="shown.answers.length" class="jpt-answers">
            <div v-for="(answer, i) in shown.answers" :key="answer.id" class="jpt-answer">
              <dt class="jpt-answer-title">{{ String(i + 1).padStart(2, '0') }} / {{ answer.text }}</dt>
              <dd class="jpt-answer-value">{{ answer.label }} <span v-if="flag(answer)" class="jpt-tag">{{ flag(answer) }}</span></dd>
            </div>
          </dl>
          <details v-if="shown.state" class="jpt-expanded"><summary class="jpt-summary">Inspect expanded state</summary><pre class="jpt-state">{{ shown.state }}</pre><p class="jpt-note">Placeholders expand only once. Literal tokens inside the Job Page stay as text.</p></details>
        </div>
        <p v-else class="jpt-empty jpt-note">Try this Prompt to see its expanded state and answers.</p>
        <div class="jpt-proof-body">
          <h3 class="jpt-heading">Inbox filter preview</h3>
          <label class="jpt-check"><input v-model="hideDeal" class="jpt-checkinput" type="checkbox"> Hide Jobs with any deal breaker</label>
          <label class="jpt-check"><input v-model="hideLow" class="jpt-checkinput" type="checkbox"> Hide Jobs with any rating below threshold</label>
          <p class="jpt-verdict" role="status">{{ inbox !== selected || saved.archived ? 'No effect: not the Inbox Prompt.' : !shown || stale || shown.status !== 'done' ? 'Would stay visible: no current answers.' : wouldHide ? 'Would hide this Job.' : 'Would keep this Job visible.' }}</p>
          <p class="jpt-note">Only a simulation. Changing filter rules can reuse answers; changing instructions, criteria, order, or context needs a new Judgment.</p>
        </div>
      </section>
    </div>
  </AppLayout>
</template>
