import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { answerSortFacts, captureInputIdentities, inputDigest, loadCandidate, prepareInput, readinessIssues, uniquePromptDigest } from '../../../src/judgment/inputs.ts';
import type { PromptDraft } from '../../../src/judgment/prompt.ts';

const question = { id: 1, kind: 'noul' as const, instructions: 'Can this Job be remote?', yes: 'Yes', no: 'No',
  criteria: [], threshold: 0.5, dealBreaker: false };
const prompt = (context: string): PromptDraft => ({ id: 1, title: 'Fit', summary: '', context, enabled: true, archived: false,
  questions: [question] });
const job = { description: { state: null, text: 'Remote role. <Profile> stays literal.' }, intake: null } as const;
const candidate = { profile: 'Profile <Job> text', preferences: 'Preferences <Profile> text' };
const wireQuestions = { 1: { type: 'noul', instructions: 'Can this Job be remote?', criteria: { true: 'Yes', false: 'No' } } };

it('keeps the payload and digests of Prompts saved before the shared preparation', () => {
  const jobOnly = prompt('Job:\n<Job>');
  const jobOnlyInput = prepareInput(jobOnly, job, candidate);
  expect(jobOnlyInput).toEqual({ state: 'Job:\nRemote role. <Profile> stays literal.', questions: wireQuestions });
  expect(inputDigest(jobOnly, jobOnlyInput as never)).toBe('a3b06fe1afbd853ee415d14d95f4ae5f87f41e02caadbe6f3dacdd06435b0604');
  expect(uniquePromptDigest(jobOnly, candidate)).toBe('3be938874768a763f289f591460dec0193b3000ddb6016372368eeee07025f02');

  const withProfile = prompt('<Job>\n\nCandidate:\n<Profile>');
  const withProfileInput = prepareInput(withProfile, job, candidate);
  expect(withProfileInput).toEqual({ state: 'Remote role. <Profile> stays literal.\n\nCandidate:\nProfile <Job> text', questions: wireQuestions });
  expect(inputDigest(withProfile, withProfileInput as never)).toBe('c6bf4f939b090bbdcb85e6f90772f4af495c8df8e9c8231017c865379e79f013');
  expect(uniquePromptDigest(withProfile, candidate)).toBe('1c2f0be32f77d06ec47fd821a053eec78304897617a01a869001445d09f74810');
});

it('expands Job Metadata from the Intake submission in the same single pass', () => {
  const withMetadata = prompt('<Job>\n\n<JobMetadata>\n\n<Profile>');
  const submitted = { ...job, intake: { title: 'Engineer <Job>', remote: false, description: 'Intake text' } };
  expect(prepareInput(withMetadata, submitted, candidate)).toEqual({
    state: [
      'Remote role. <Profile> stays literal.', '', 'Job title: Engineer <Job>', 'Work arrangement: Not remote', '', 'Profile <Job> text',
    ].join('\n'),
    questions: wireQuestions,
  });
  expect(prepareInput(prompt('<Job> <JobMetadata>'), job, candidate)).toMatchObject({ state: 'Remote role. <Profile> stays literal. missing' });

  const changed = prepareInput(withMetadata, { ...submitted, intake: { remote: true } }, candidate);
  expect(inputDigest(withMetadata, changed as never)).not.toBe(inputDigest(withMetadata, prepareInput(withMetadata, submitted, candidate) as never));
  const jobOnly = prompt('Job:\n<Job>');
  expect(inputDigest(jobOnly, prepareInput(jobOnly, submitted, candidate) as never)).toBe('a3b06fe1afbd853ee415d14d95f4ae5f87f41e02caadbe6f3dacdd06435b0604');
  expect(readinessIssues(prompt('<Job> <JobMetadata>'), { profile: '', preferences: '' })).toEqual([]);
});

it('identifies the JEV-facing Prompt and includes only a used Profile', () => {
  const both = prompt('<Job> <Profile>');
  const original = uniquePromptDigest(both, { profile: 'Profile A', preferences: '' });
  expect(uniquePromptDigest(both, { profile: 'Profile B', preferences: '' })).not.toBe(original);
  expect(uniquePromptDigest(prompt('About <Job> <Profile>'), { profile: 'Profile A', preferences: '' })).not.toBe(original);
  expect(uniquePromptDigest({ ...both, questions: [{ ...question, instructions: 'Can this Job sponsor a visa?' }] }, { profile: 'Profile A', preferences: '' })).not.toBe(original);
  expect(uniquePromptDigest({ ...both, questions: [{ ...question, threshold: 0.8, dealBreaker: true }] }, { profile: 'Profile A', preferences: '' })).toBe(original);
  const jobOnly = prompt('<Job>');
  expect(uniquePromptDigest(jobOnly, { profile: 'Profile A', preferences: '' })).toBe(uniquePromptDigest(jobOnly, { profile: 'Profile B', preferences: '' }));
});

it('includes Candidate Preferences in the Unique Prompt only when used', () => {
  const documents = (preferences: string) => ({ profile: 'Profile A', preferences });
  const withPreferences = prompt('<Job> <Profile> <CandidatePreferences>');
  const original = uniquePromptDigest(withPreferences, documents('Preferences A'));
  expect(uniquePromptDigest(withPreferences, documents('Preferences B'))).not.toBe(original);
  expect(uniquePromptDigest(withPreferences, documents('Preferences A'))).toBe(original);
  expect(uniquePromptDigest(withPreferences, { profile: 'Profile B', preferences: 'Preferences A' })).not.toBe(original);
  const preferencesOnly = prompt('<Job> <CandidatePreferences>');
  expect(uniquePromptDigest(preferencesOnly, { profile: 'Profile A', preferences: 'Preferences A' }))
    .toBe(uniquePromptDigest(preferencesOnly, { profile: 'Profile B', preferences: 'Preferences A' }));
  const withProfile = prompt('<Job>\n\nCandidate:\n<Profile>');
  expect(uniquePromptDigest(withProfile, { profile: 'Profile <Job> text', preferences: 'Preferences B' }))
    .toBe('1c2f0be32f77d06ec47fd821a053eec78304897617a01a869001445d09f74810');
});

it('reports Job Page state first, then Prompt issues, then missing Candidate documents the template uses', () => {
  const blank = { profile: ' \n', preferences: '' };
  expect(prepareInput(prompt('<Profile>'), { description: { state: 'Invalid', text: null }, intake: null }, blank))
    .toEqual({ status: 'Invalid', reason: 'The Job has no usable description.' });
  expect(prepareInput(prompt('<Profile>'), { description: { state: 'Unchecked', text: null }, intake: null }, blank))
    .toEqual({ status: 'Unchecked', reason: 'The Job has no checked description yet.' });
  expect(prepareInput(prompt('<Profile>'), job, blank)).toEqual({ status: 'Not judged', reason: 'Missing Profile content. Save a Profile on Candidate and put it in use.' });
  expect(prepareInput(prompt('<Job> <Profile>'), job, blank)).toEqual({ status: 'Not judged', reason: 'Missing Profile content. Save a Profile on Candidate and put it in use.' });
  expect(readinessIssues({ ...prompt('<Profile>'), questions: [] }, blank))
    .toEqual(['Add a question.', 'Missing Profile content. Save a Profile on Candidate and put it in use.']);
  expect(readinessIssues(prompt('<Job>'), blank)).toEqual([]);
});

it('loads only the Candidate documents some Prompt uses', async () => {
  let reads = 0;
  const load = { profile: async () => { reads++; return 'Profile A'; }, preferences: async () => { reads++; return 'Preferences A'; } };
  expect(await loadCandidate([prompt('<Job>')], load)).toEqual({ profile: '', preferences: '' });
  expect(reads).toBe(0);
  expect(await loadCandidate([prompt('<Job>'), prompt('<Job> <Profile>')], load)).toEqual({ profile: 'Profile A', preferences: '' });
  expect(reads).toBe(1);
  expect(await loadCandidate([prompt('<Job> <CandidatePreferences>')], load)).toEqual({ profile: '', preferences: 'Preferences A' });
  expect(reads).toBe(2);
});

it('excludes evidence settings from the saved answer identity and JEV input', () => {
  const q = { id: 1, kind: 'noul' as const, instructions: 'Can this Job be remote?', yes: 'Yes', no: 'No',
    dealBreaker: false, threshold: 0.5, criteria: [], excludeFromFinalScore: false };
  const original = { ...prompt('<Job>'), questions: [q] };
  const excluded = { ...original, questions: [{ ...q, excludeFromFinalScore: true }] };
  const candidate = { profile: '', preferences: '' };
  const input = prepareInput(original, job, candidate);
  expect(prepareInput(excluded, job, candidate)).toEqual(input);
  expect(uniquePromptDigest(excluded, candidate)).toBe(uniquePromptDigest(original, candidate));
  expect(inputDigest(excluded, input as never)).toBe(inputDigest(original, input as never));
  const finalPrompt = prompt('<Outlet>');
  expect(inputDigest(finalPrompt, { state: 'Included evidence', questions: {} })).not.toBe(
    inputDigest(finalPrompt, { state: '', questions: {} }),
  );
});

it('expands Outlet from caller-supplied text, defaulting to empty, and accepts Prompts without Job', () => {
  const blank = { profile: '', preferences: '' };
  expect(prepareInput(prompt('Upstream:\n<Outlet>'), { ...job, outlet: '## Remote check' }, blank))
    .toMatchObject({ state: 'Upstream:\n## Remote check' });
  expect(prepareInput(prompt('Upstream:<Outlet>'), job, blank)).toMatchObject({ state: 'Upstream:' });
  expect(prepareInput(prompt('No pills'), job, blank)).toMatchObject({ state: 'No pills' });
});

it('captures only the Job evidence identities the template reads, matching SHA-256 of expanded evidence, and ignores Threshold and Deal breaker edits', () => {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const submitted = { ...job, intake: { title: 'Engineer', remote: true }, outlet: '## Fit\n\nResult: yes', outletRecipe: 'recipe-1' };
  const jobOnly = prompt('Job:\n<Job>');
  expect(captureInputIdentities(jobOnly, submitted, candidate)).toEqual({
    uniquePromptDigest: uniquePromptDigest(jobOnly, candidate),
    descriptionDigest: sha(job.description.text),
    jobMetadataDigest: null,
    outletDigest: null,
    outletRecipe: null,
  });

  const withMetadataAndProfile = prompt('<Job>\n<JobMetadata>\n<Profile>');
  const original = captureInputIdentities(withMetadataAndProfile, submitted, candidate);
  expect(original).toEqual({
    uniquePromptDigest: uniquePromptDigest(withMetadataAndProfile, candidate),
    descriptionDigest: sha(job.description.text),
    jobMetadataDigest: sha('Job title: Engineer\nWork arrangement: Remote'),
    outletDigest: null,
    outletRecipe: null,
  });
  const localRuleEdit = {
    ...withMetadataAndProfile,
    title: 'Renamed',
    questions: [{ ...question, threshold: 0.9, dealBreaker: true, excludeFromFinalScore: true, displayName: 'Remote' }],
  };
  expect(captureInputIdentities(localRuleEdit, submitted, candidate)).toEqual(original);

  const outletOnly = prompt('Weigh:\n<Outlet>');
  expect(captureInputIdentities(outletOnly, submitted, candidate)).toEqual({
    uniquePromptDigest: uniquePromptDigest(outletOnly, candidate),
    descriptionDigest: null,
    jobMetadataDigest: null,
    outletDigest: sha('## Fit\n\nResult: yes'),
    outletRecipe: 'recipe-1',
  });
});

it('extracts raw noul probabilities and Ratings normalized against the answer scale', () => {
  const mixed: PromptDraft = {
    ...prompt('<Job>'),
    questions: [
      { ...question, id: 1, threshold: 0.9, dealBreaker: true },
      { id: 2, kind: 'score', instructions: 'Fit?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
        criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'Mid', description: '' }, { id: 3, name: 'High', description: '' }, { id: 4, name: 'Top', description: '' }, { id: 5, name: 'Best', description: '' }] },
      { id: 3, kind: 'score', instructions: 'One level', yes: '', no: '', threshold: 0.5, dealBreaker: false,
        criteria: [{ id: 1, name: 'Only', description: '' }] },
      { id: 4, kind: 'choice', instructions: 'Track?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
        criteria: [{ id: 1, name: 'IC', description: '' }, { id: 2, name: 'Lead', description: '' }] },
    ],
  };
  expect(answerSortFacts(mixed, {
    status: 'Answered',
    model: 'jev-test',
    answers: {
      1: { type: 'noul', noul: 0.68 },
      2: { type: 'score', score: 3, legend: { 0: 'Low', 1: 'Mid', 2: 'High', 3: 'Top', 4: 'Best' }, probabilities: { 3: 1 }, confidence: 1 },
      3: { type: 'score', score: 0, legend: { 0: 'Only' }, probabilities: { 0: 1 }, confidence: 1 },
      4: { type: 'choice', choice: 'IC', probabilities: { IC: 1, Lead: 0 }, confidence: 1 },
    },
  })).toEqual({
    noulProbabilities: { 1: 0.68 },
    normalizedRatings: { 2: 0.75 },
  });

  const choiceOnly: PromptDraft = { ...prompt('<Job>'), questions: [mixed.questions[3]!] };
  expect(answerSortFacts(choiceOnly, {
    status: 'Answered',
    model: 'jev-test',
    answers: { 4: { type: 'choice', choice: 'IC', probabilities: { IC: 1, Lead: 0 }, confidence: 1 } },
  })).toEqual({ noulProbabilities: null, normalizedRatings: null });
});
