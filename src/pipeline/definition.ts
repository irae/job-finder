import { parseDocument } from 'yaml';
import { descriptionCheckIssues, finalScoreIssues, isId, isObject, promptIssues, type Prompt, type PromptDraft } from '../judgment/prompt.ts';
import { usesPill } from '../judgment/pills.ts';

export const DEFAULT_PIPELINE_YAML = `steps:
  fetch-page:
    type: fetch-page

  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - step: fetch-page
        result: true

  intake-check:
    type: description-check
    source: intake
    input: prompt
    requires-one-of:
      - step: fetch-page
        result: false
      - step: page-check
        result: false

  scoring:
    type: prompt-array
    input: prompt-list
    requires-one-of:
      - step: intake-check
        result: true
      - step: page-check
        result: true

  final-score:
    type: final-score
    input: prompt
    requires:
      - scoring
`;

export type DependencyRef = { step: string; result?: boolean };

export type DescriptionCheckStep = {
  id: string;
  type: 'description-check';
  source: 'intake' | 'job-page';
  input: 'prompt';
  stopIfDealBreakers: boolean;
  requires: DependencyRef[];
  requiresOneOf: DependencyRef[];
};

export type FetchPageStep = {
  id: string;
  type: 'fetch-page';
  requires: DependencyRef[];
  requiresOneOf: DependencyRef[];
};

export type PromptStep = {
  id: string;
  type: 'prompt';
  input: 'prompt';
  stopIfDealBreakers: boolean;
  requires: DependencyRef[];
  requiresOneOf: DependencyRef[];
};

export type PromptArrayStep = {
  id: string;
  type: 'prompt-array';
  input: 'prompt-list';
  stopIfDealBreakers: boolean;
  requires: DependencyRef[];
  requiresOneOf: DependencyRef[];
};

export type FinalScoreStep = {
  id: string;
  type: 'final-score';
  input: 'prompt';
  requires: DependencyRef[];
  requiresOneOf: DependencyRef[];
};

export type PipelineStep = DescriptionCheckStep | FetchPageStep | PromptStep | PromptArrayStep | FinalScoreStep;
export type OrdinaryScoringStep = PromptStep | PromptArrayStep;

export type PipelineEdge = {
  from: string;
  to: string;
  mode: 'all' | 'any';
  result?: boolean;
};

export type NormalizedPipeline = {
  steps: PipelineStep[];
  byId: Record<string, PipelineStep>;
  order: string[];
  edges: PipelineEdge[];
  intakeCheckId: string;
  fetchPageId: string;
  pageCheckId: string;
  scoringStepIds: string[];
  finalScoreId: string;
};

export type PipelineBindings = {
  descriptionCheck: number | null;
  finalScore: number | null;
  steps: Record<string, number | number[] | null>;
};

export type MissingBinding =
  | { kind: 'description-check'; label: string; stepIds: string[] }
  | { kind: 'step'; stepId: string; input: 'prompt' | 'prompt-list'; label: string }
  | { kind: 'final-score'; stepId: string; label: string };

export type PromptRole =
  | { role: 'description-check' }
  | { role: 'final-score' }
  | { role: 'ordinary'; stepId: string };

export type ParseResult =
  | { ok: true; definition: NormalizedPipeline }
  | { ok: false; errors: string[] };

const STEP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const STEP_TYPES = new Set(['description-check', 'fetch-page', 'prompt', 'prompt-array', 'final-score']);
const FORBIDDEN_DECLARATIONS = new Set(['first', 'runs-if', 'result', 'output', 'items-type']);
const FORBIDDEN_PROMPT_KEYS = new Set(['prompt', 'promptId', 'prompt-id', 'prompts', 'promptIds', 'prompt-ids']);

function allowedKeysFor(type: string): Set<string> {
  const common = ['type', 'requires', 'requires-one-of'];
  switch (type) {
    case 'description-check': return new Set([...common, 'source', 'input', 'stop-if-deal-breakers']);
    case 'fetch-page': return new Set(common);
    case 'prompt':
    case 'prompt-array': return new Set([...common, 'input', 'stop-if-deal-breakers']);
    case 'final-score': return new Set([...common, 'input']);
    default: return new Set(common);
  }
}

function parseDeps(stepId: string, field: 'requires' | 'requires-one-of', raw: unknown, errors: string[]): DependencyRef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push(`Step "${stepId}": "${field}" must be an array of step references.`);
    return [];
  }
  if (!raw.length) {
    errors.push(`Step "${stepId}": "${field}" must not be empty.`);
    return [];
  }
  const refs: DependencyRef[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    let ref: DependencyRef | null = null;
    if (typeof entry === 'string') {
      if (!entry.trim()) errors.push(`Step "${stepId}": "${field}[${index}]" must be a non-empty step ID.`);
      else ref = { step: entry };
    } else if (isObject(entry)) {
      const keys = Object.keys(entry);
      const unknown = keys.filter(key => key !== 'step' && key !== 'result');
      if (unknown.length) {
        errors.push(`Step "${stepId}": "${field}[${index}]" has unsupported key(s): ${unknown.join(', ')}.`);
        continue;
      }
      if (typeof entry.step !== 'string' || !entry.step.trim()) {
        errors.push(`Step "${stepId}": "${field}[${index}].step" must be a step ID string.`);
        continue;
      }
      if (!('result' in entry)) {
        errors.push(`Step "${stepId}": "${field}[${index}]" condition must include a boolean "result" (or use a plain step ID string).`);
        continue;
      }
      if (typeof entry.result !== 'boolean') {
        errors.push(`Step "${stepId}": "${field}[${index}].result" must be a boolean (true or false).`);
        continue;
      }
      ref = { step: entry.step, result: entry.result };
    } else {
      errors.push(`Step "${stepId}": "${field}[${index}]" must be a step ID string or { step, result } condition.`);
    }
    if (ref) {
      const key = `${ref.step}:${ref.result === undefined ? '*' : String(ref.result)}`;
      if (seen.has(key)) errors.push(`Step "${stepId}": duplicate entry for "${ref.step}" in "${field}".`);
      else {
        seen.add(key);
        refs.push(ref);
      }
    }
  }
  return refs;
}

function outputKind(step: PipelineStep): 'boolean' | 'none' {
  return step.type === 'description-check' || step.type === 'fetch-page' ? 'boolean' : 'none';
}

function sameCondition(a: DependencyRef, b: DependencyRef) {
  return a.step === b.step && a.result === b.result;
}

function topologicalSort(steps: PipelineStep[], byId: Record<string, PipelineStep>): { order: string[]; cycle: string[] | null } {
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const priority = new Map(steps.map((step, index) => [step.id, index]));
  for (const step of steps) {
    inDegree.set(step.id, 0);
    dependents.set(step.id, []);
  }
  for (const step of steps) {
    const parents = new Set([...step.requires, ...step.requiresOneOf].map(ref => ref.step));
    for (const parent of parents) {
      if (!byId[parent]) continue;
      dependents.get(parent)!.push(step.id);
      inDegree.set(step.id, (inDegree.get(step.id) ?? 0) + 1);
    }
  }
  const ready = steps.filter(step => inDegree.get(step.id) === 0).map(step => step.id);
  const order: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => (priority.get(a) ?? 0) - (priority.get(b) ?? 0));
    const current = ready.shift()!;
    order.push(current);
    for (const next of dependents.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) ready.push(next);
    }
  }
  if (order.length !== steps.length) {
    const inCycle = steps.filter(step => !order.includes(step.id)).map(step => step.id);
    return { order, cycle: inCycle };
  }
  return { order, cycle: null };
}

type SimOutcome = { status: 'finished'; result?: boolean } | { status: 'skipped' };

function simulateGraph(
  order: string[],
  byId: Record<string, PipelineStep>,
  fixed: Record<string, SimOutcome>,
): Record<string, SimOutcome> {
  const outcomes: Record<string, SimOutcome> = {};
  const matches = (ref: DependencyRef) => {
    const dep = outcomes[ref.step];
    if (!dep || dep.status !== 'finished') return false;
    return ref.result === undefined ? true : dep.result === ref.result;
  };
  for (const id of order) {
    if (Object.hasOwn(fixed, id)) {
      outcomes[id] = fixed[id]!;
      continue;
    }
    const step = byId[id]!;
    const allOk = step.requires.every(matches);
    const anyOk = step.requiresOneOf.length === 0 || step.requiresOneOf.some(matches);
    outcomes[id] = allOk && anyOk ? { status: 'finished' } : { status: 'skipped' };
  }
  return outcomes;
}

export function parsePipelineYaml(yaml: string, allowStoredLegacyGraph = false): ParseResult {
  if (typeof yaml !== 'string' || !yaml.trim()) {
    return { ok: false, errors: ['Pipeline YAML must not be empty.'] };
  }
  let doc;
  try { doc = parseDocument(yaml, { uniqueKeys: true }); }
  catch (error) { return { ok: false, errors: [`YAML syntax error: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`] }; }
  if (doc.errors.length) {
    return { ok: false, errors: doc.errors.map(error => `YAML syntax error: ${error.message.split('\n')[0]}`) };
  }
  let root: unknown;
  try { root = doc.toJSON(); }
  catch (error) { return { ok: false, errors: [`YAML syntax error: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`] }; }
  if (!isObject(root)) {
    return { ok: false, errors: ['Pipeline YAML must be a mapping with a top-level "steps" key.'] };
  }
  const errors: string[] = [];
  for (const key of Object.keys(root)) {
    if (key !== 'steps') errors.push(`Unsupported top-level key "${key}". Only "steps" is allowed.`);
  }
  if (!('steps' in root) || !isObject(root.steps)) {
    errors.push('Top-level "steps" must be a mapping of named step IDs to step definitions.');
    return { ok: false, errors };
  }
  const entries = Object.entries(root.steps);
  if (!entries.length) {
    errors.push('Pipeline "steps" must define at least the required Description Check, Fetch, scoring, and Final Score steps.');
    return { ok: false, errors };
  }

  const steps: PipelineStep[] = [];
  const byId: Record<string, PipelineStep> = Object.create(null) as Record<string, PipelineStep>;

  for (const [id, rawStep] of entries) {
    if (!STEP_ID_PATTERN.test(id)) {
      errors.push(`Invalid step ID "${id}". Use letters, numbers, hyphens, or underscores starting with a letter or number.`);
      continue;
    }
    if (!isObject(rawStep)) {
      errors.push(`Step "${id}" must be a mapping.`);
      continue;
    }
    const type = rawStep.type;
    if (typeof type !== 'string' || !STEP_TYPES.has(type)) {
      errors.push(`Step "${id}" has invalid type ${JSON.stringify(type)}. Expected one of: description-check, fetch-page, prompt, prompt-array, final-score.`);
      continue;
    }
    const allowed = allowedKeysFor(type);
    for (const key of Object.keys(rawStep)) {
      if (FORBIDDEN_PROMPT_KEYS.has(key)) {
        errors.push(`Step "${id}": do not put Prompt IDs in YAML ("${key}"). Bind Prompts with the Pipeline pickers.`);
      } else if (FORBIDDEN_DECLARATIONS.has(key)) {
        errors.push(`Step "${id}": "${key}" is not supported; use "requires", "requires-one-of", and step types instead.`);
      } else if (!allowed.has(key)) {
        errors.push(`Step "${id}": unsupported key "${key}" for type "${type}".`);
      }
    }

    const requires = parseDeps(id, 'requires', rawStep.requires, errors);
    const requiresOneOf = parseDeps(id, 'requires-one-of', rawStep['requires-one-of'], errors);

    if (type === 'description-check') {
      const source = rawStep.source;
      if (source !== 'intake' && source !== 'job-page') {
        errors.push(`Step "${id}": "description-check" requires source: "intake" or "job-page".`);
      }
      if (rawStep.input !== 'prompt') {
        errors.push(`Step "${id}": "description-check" requires input: prompt.`);
      }
      const stopFlag = rawStep['stop-if-deal-breakers'];
      if (stopFlag !== undefined && typeof stopFlag !== 'boolean') {
        errors.push(`Step "${id}": "stop-if-deal-breakers" must be true or false.`);
      }
      const step: DescriptionCheckStep = {
        id, type, source: source === 'job-page' ? 'job-page' : 'intake', input: 'prompt', stopIfDealBreakers: stopFlag === true, requires, requiresOneOf,
      };
      steps.push(step);
      byId[id] = step;
    } else if (type === 'fetch-page') {
      const step: FetchPageStep = { id, type, requires, requiresOneOf };
      steps.push(step);
      byId[id] = step;
    } else if (type === 'prompt') {
      if (rawStep.input !== 'prompt') {
        errors.push(`Step "${id}": "prompt" step requires input: prompt.`);
      }
      const stopFlag = rawStep['stop-if-deal-breakers'];
      if (stopFlag !== undefined && typeof stopFlag !== 'boolean') {
        errors.push(`Step "${id}": "stop-if-deal-breakers" must be true or false.`);
      }
      const step: PromptStep = {
        id, type, input: 'prompt', stopIfDealBreakers: stopFlag === true, requires, requiresOneOf,
      };
      steps.push(step);
      byId[id] = step;
    } else if (type === 'prompt-array') {
      if (rawStep.input !== 'prompt-list') {
        errors.push(`Step "${id}": "prompt-array" step requires input: prompt-list.`);
      }
      const stopFlag = rawStep['stop-if-deal-breakers'];
      if (stopFlag !== undefined && typeof stopFlag !== 'boolean') {
        errors.push(`Step "${id}": "stop-if-deal-breakers" must be true or false.`);
      }
      const step: PromptArrayStep = {
        id, type, input: 'prompt-list', stopIfDealBreakers: stopFlag === true, requires, requiresOneOf,
      };
      steps.push(step);
      byId[id] = step;
    } else if (type === 'final-score') {
      if (rawStep.input !== 'prompt') {
        errors.push(`Step "${id}": "final-score" step requires input: prompt.`);
      }
      const step: FinalScoreStep = { id, type, input: 'prompt', requires, requiresOneOf };
      steps.push(step);
      byId[id] = step;
    }
  }

  for (const step of steps) {
    for (const [field, refs] of [['requires', step.requires], ['requires-one-of', step.requiresOneOf]] as const) {
      for (const ref of refs) {
        if (ref.step === step.id) {
          errors.push(`Step "${step.id}" cannot depend on itself.`);
          continue;
        }
        const target = byId[ref.step];
        if (!target) {
          errors.push(`Step "${step.id}" references unknown step "${ref.step}" in "${field}".`);
          continue;
        }
        if (ref.result !== undefined && outputKind(target) !== 'boolean') {
          errors.push(`Step "${step.id}" cannot check "result" on "${ref.step}" (type "${target.type}" has no boolean result).`);
        }
      }
    }
  }

  const { order, cycle } = topologicalSort(steps, byId);
  if (cycle) {
    errors.push(`Pipeline contains a dependency cycle involving: ${cycle.join(', ')}.`);
  }

  if (errors.length) return { ok: false, errors };

  const intakeChecks = steps.filter((s): s is DescriptionCheckStep => s.type === 'description-check' && s.source === 'intake');
  const pageChecks = steps.filter((s): s is DescriptionCheckStep => s.type === 'description-check' && s.source === 'job-page');
  const fetchSteps = steps.filter((s): s is FetchPageStep => s.type === 'fetch-page');
  const scoringSteps = steps.filter((s): s is OrdinaryScoringStep => s.type === 'prompt' || s.type === 'prompt-array');
  const finalScores = steps.filter((s): s is FinalScoreStep => s.type === 'final-score');

  if (intakeChecks.length !== 1) errors.push('Pipeline must define exactly one "description-check" step with source: intake.');
  if (fetchSteps.length !== 1) errors.push('Pipeline must define exactly one "fetch-page" step.');
  if (pageChecks.length !== 1) errors.push('Pipeline must define exactly one "description-check" step with source: job-page.');
  if (!scoringSteps.length) errors.push('Pipeline must define at least one ordinary scoring step ("prompt" or "prompt-array").');
  if (finalScores.length !== 1) errors.push('Pipeline must define exactly one "final-score" step.');

  if (errors.length) return { ok: false, errors };

  const intakeCheck = intakeChecks[0]!;
  const fetchPage = fetchSteps[0]!;
  const pageCheck = pageChecks[0]!;
  const finalScore = finalScores[0]!;

  const legacy = allowStoredLegacyGraph && !intakeCheck.requires.length && !intakeCheck.requiresOneOf.length
    && !fetchPage.requiresOneOf.length && fetchPage.requires.length === 1
    && sameCondition(fetchPage.requires[0]!, { step: intakeCheck.id, result: false });
  if (!legacy) {
    if (fetchPage.requires.length || fetchPage.requiresOneOf.length) {
      errors.push(`Fetch step "${fetchPage.id}" is the entry step and must not declare dependencies.`);
    }
    if (intakeCheck.requires.length || intakeCheck.requiresOneOf.length !== 2
      || ![fetchPage.id, pageCheck.id].every(id => intakeCheck.requiresOneOf.some(ref => sameCondition(ref, { step: id, result: false })))) {
      errors.push(`Intake Description Check "${intakeCheck.id}" must fall back with requires-one-of: { step: "${fetchPage.id}", result: false } or { step: "${pageCheck.id}", result: false }.`);
    }
  }
  if (pageCheck.requiresOneOf.length || pageCheck.requires.length !== 1 || !sameCondition(pageCheck.requires[0]!, { step: fetchPage.id, result: true })) {
    errors.push(`Job Page Description Check "${pageCheck.id}" must require only { step: "${fetchPage.id}", result: true }.`);
  }

  for (const step of steps) {
    if ([...step.requires, ...step.requiresOneOf].some(ref => ref.step === finalScore.id)) {
      errors.push(`Final Score step "${finalScore.id}" must be a terminal step; "${step.id}" cannot depend on it.`);
    }
  }

  if (errors.length) return { ok: false, errors };

  const finished = (result: boolean): SimOutcome => ({ status: 'finished', result });
  const skipped: SimOutcome = { status: 'skipped' };
  const pagePassFixed = {
    [intakeCheck.id]: legacy ? finished(false) : skipped,
    [fetchPage.id]: finished(true),
    [pageCheck.id]: finished(true),
  };
  const bothFailedFixed = {
    [intakeCheck.id]: finished(false),
    [fetchPage.id]: finished(true),
    [pageCheck.id]: finished(false),
  };
  const fetchFailedFixed = {
    [intakeCheck.id]: finished(false),
    [fetchPage.id]: finished(false),
    [pageCheck.id]: skipped,
  };
  const intakePassCases = legacy
    ? [{ [intakeCheck.id]: finished(true), [fetchPage.id]: skipped, [pageCheck.id]: skipped }]
    : [bothFailedFixed, fetchFailedFixed].map(fixed => ({ ...fixed, [intakeCheck.id]: finished(true) }));
  const passCases = [
    ...intakePassCases.map(fixed => ['when Intake Description Check passes', fixed] as const),
    ['when Job Page Description Check passes', pagePassFixed] as const,
  ];

  const gatedSteps = [...scoringSteps, finalScore];
  for (const [label, fixed] of [['when both Description Checks fail', bothFailedFixed], ['when Fetch Page fails', fetchFailedFixed]] as const) {
    const sim = simulateGraph(order, byId, fixed);
    for (const step of gatedSteps) {
      if (sim[step.id]?.status === 'finished') {
        errors.push(`Step "${step.id}" must be gated on a passed Description Check (it could run ${label}).`);
      }
    }
  }

  for (const [label, fixed] of passCases) {
    const sim = simulateGraph(order, byId, fixed);
    for (const step of gatedSteps) {
      if (sim[step.id]?.status !== 'finished') {
        errors.push(`Step "${step.id}" is not reachable ${label}.`);
      }
    }
  }

  if (!errors.length) {
    for (const scoring of scoringSteps) {
      for (const [, fixed] of passCases) {
        const sim = simulateGraph(order, byId, { ...fixed, [scoring.id]: { status: 'skipped' } });
        if (sim[finalScore.id]?.status === 'finished') {
          errors.push(`Final Score "${finalScore.id}" must wait for successful completion of every ordinary scoring step ("${scoring.id}" can be bypassed).`);
          break;
        }
      }
    }
  }

  if (errors.length) return { ok: false, errors };

  const edges: PipelineEdge[] = [];
  for (const step of steps) {
    for (const ref of step.requires) {
      edges.push({ from: ref.step, to: step.id, mode: 'all', ...(ref.result === undefined ? {} : { result: ref.result }) });
    }
    for (const ref of step.requiresOneOf) {
      edges.push({ from: ref.step, to: step.id, mode: 'any', ...(ref.result === undefined ? {} : { result: ref.result }) });
    }
  }

  return {
    ok: true,
    definition: {
      steps,
      byId,
      order,
      edges,
      intakeCheckId: intakeCheck.id,
      fetchPageId: fetchPage.id,
      pageCheckId: pageCheck.id,
      scoringStepIds: order.filter(id => byId[id]!.type === 'prompt' || byId[id]!.type === 'prompt-array'),
      finalScoreId: finalScore.id,
    },
  };
}

export function ordinaryPromptIssues(prompt: PromptDraft) {
  return [
    prompt.archived ? 'Restore the Prompt.' : '',
    !usesPill(prompt.context, '<Job>') ? 'Insert the Job pill.' : '',
    usesPill(prompt.context, '<Outlet>') ? 'Remove the Outlet pill to use in the Pipeline.' : '',
    ...promptIssues(prompt),
  ].filter(Boolean);
}

export function emptyBindings(definition: NormalizedPipeline): PipelineBindings {
  const steps: Record<string, number | number[] | null> = {};
  for (const id of definition.scoringStepIds) {
    steps[id] = definition.byId[id]!.type === 'prompt-array' ? [] : null;
  }
  return { descriptionCheck: null, finalScore: null, steps };
}

export function normalizeBindings(
  definition: NormalizedPipeline,
  raw: unknown,
): { ok: true; bindings: PipelineBindings } | { ok: false; errors: string[] } {
  if (!isObject(raw)) return { ok: false, errors: ['Expected "bindings" to be an object.'] };
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (key !== 'descriptionCheck' && key !== 'finalScore' && key !== 'steps') {
      errors.push(`Unsupported bindings key "${key}".`);
    }
  }
  const parseSingle = (value: unknown, label: string): number | null => {
    if (value === undefined || value === null) return null;
    if (!isId(value)) {
      errors.push(`${label} must be a saved Prompt ID or null.`);
      return null;
    }
    return value;
  };
  const descriptionCheck = parseSingle(raw.descriptionCheck, 'descriptionCheck');
  const finalScore = parseSingle(raw.finalScore, 'finalScore');
  const steps: Record<string, number | number[] | null> = {};
  const rawSteps = raw.steps;
  if (rawSteps !== undefined && !isObject(rawSteps)) {
    errors.push('bindings.steps must be an object mapping scoring step IDs to Prompt bindings.');
  } else if (isObject(rawSteps)) {
    for (const key of Object.keys(rawSteps)) {
      const step = definition.byId[key];
      if (!step || (step.type !== 'prompt' && step.type !== 'prompt-array')) {
        errors.push(`bindings.steps contains unknown or non-scoring step "${key}".`);
      }
    }
  }
  const sourceSteps = isObject(rawSteps) ? rawSteps : {};
  for (const id of definition.scoringStepIds) {
    const step = definition.byId[id] as OrdinaryScoringStep;
    const value = sourceSteps[id];
    if (step.type === 'prompt') {
      steps[id] = parseSingle(value, `Step "${id}" binding`);
    } else if (value === undefined || value === null) {
      steps[id] = [];
    } else if (!Array.isArray(value) || value.some(item => !isId(item))) {
      errors.push(`Step "${id}" binding must be an array of saved Prompt IDs.`);
      steps[id] = [];
    } else {
      steps[id] = [...value];
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, bindings: { descriptionCheck, finalScore, steps } };
}

export function missingPipelineBindings(definition: NormalizedPipeline, bindings: PipelineBindings): MissingBinding[] {
  const missing: MissingBinding[] = [];
  if (bindings.descriptionCheck === null) {
    missing.push({
      kind: 'description-check',
      label: 'Description Check Prompt',
      stepIds: [definition.intakeCheckId, definition.pageCheckId],
    });
  }
  for (const id of definition.scoringStepIds) {
    const step = definition.byId[id] as OrdinaryScoringStep;
    const bound = bindings.steps[id];
    if (step.type === 'prompt' ? bound === null || bound === undefined : !Array.isArray(bound) || bound.length === 0) {
      missing.push({ kind: 'step', stepId: id, input: step.input, label: id });
    }
  }
  if (bindings.finalScore === null) {
    missing.push({ kind: 'final-score', stepId: definition.finalScoreId, label: 'Final Score Prompt' });
  }
  return missing;
}

export function boundOrdinaryPromptIds(definition: NormalizedPipeline, bindings: PipelineBindings): number[] {
  const ids = new Set<number>();
  for (const id of definition.scoringStepIds) {
    const value = bindings.steps[id];
    if (typeof value === 'number') ids.add(value);
    else if (Array.isArray(value)) for (const promptId of value) ids.add(promptId);
  }
  return [...ids].sort((a, b) => a - b);
}

export function boundPromptRole(definition: NormalizedPipeline, bindings: PipelineBindings, promptId: number): PromptRole | null {
  if (bindings.descriptionCheck === promptId) return { role: 'description-check' };
  if (bindings.finalScore === promptId) return { role: 'final-score' };
  for (const id of definition.scoringStepIds) {
    const value = bindings.steps[id];
    if (value === promptId || (Array.isArray(value) && value.includes(promptId))) return { role: 'ordinary', stepId: id };
  }
  return null;
}

export function validatePipelineBindings(
  definition: NormalizedPipeline,
  bindings: PipelineBindings,
  prompts: Prompt[],
): string[] {
  const errors: string[] = [];
  const byPromptId = new Map(prompts.map(prompt => [prompt.id, prompt]));
  const used = new Map<number, string>();

  const claim = (id: number, owner: string, label: string): Prompt | null => {
    const prompt = byPromptId.get(id);
    if (!prompt) {
      errors.push(`${label}: Prompt #${id} not found. Save it on Judgment first.`);
      return null;
    }
    const existing = used.get(id);
    if (existing) {
      errors.push(`Prompt "${prompt.title}" is already bound to ${existing} and cannot also be bound to ${owner}.`);
      return null;
    }
    used.set(id, owner);
    return prompt;
  };

  if (bindings.descriptionCheck !== null) {
    const prompt = claim(bindings.descriptionCheck, 'Description Check', 'Description Check Prompt');
    if (prompt) {
      const issues = descriptionCheckIssues(prompt);
      if (issues.length) errors.push(`This Prompt cannot be the Description Check Prompt: ${issues.join(' ')}`);
    }
  }

  if (bindings.finalScore !== null) {
    const prompt = claim(bindings.finalScore, 'Final Score', 'Final Score Prompt');
    if (prompt) {
      const issues = finalScoreIssues(prompt);
      if (issues.length) errors.push(`This Prompt cannot be the Final Score Prompt: ${issues.join(' ')}`);
    }
  }

  for (const stepId of definition.scoringStepIds) {
    const step = definition.byId[stepId] as OrdinaryScoringStep;
    const raw = bindings.steps[stepId];
    const list = step.type === 'prompt' ? (typeof raw === 'number' ? [raw] : []) : (Array.isArray(raw) ? raw : []);
    for (const id of list) {
      const prompt = claim(id, `step "${stepId}"`, `Step "${stepId}"`);
      if (prompt) {
        const issues = ordinaryPromptIssues(prompt);
        if (issues.length) errors.push(`Prompt "${prompt.title}" cannot be bound to step "${stepId}": ${issues.join(' ')}`);
      }
    }
  }

  return errors;
}
