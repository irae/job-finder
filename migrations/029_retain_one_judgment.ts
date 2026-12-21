import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { SavedAnswer } from '../src/judgment/evaluate.ts';
import { answerSortFacts, captureInputIdentities, inputDigest, prepareInput, type CandidateDocuments, type JobEvidence } from '../src/judgment/inputs.ts';
import { answerDigest, outletRecipe, renderOutlet, type OutletSource } from '../src/judgment/outlet.ts';
import { pillsIn } from '../src/judgment/pills.ts';
import type { Prompt } from '../src/judgment/prompt.ts';
import { CandidateStore } from '../src/store/candidate.ts';
import { descriptionColumns, jobEvidence } from '../src/store/description.ts';
import { savedJudgment } from '../src/store/judgments.ts';
import { PipelineStore } from '../src/store/pipeline.ts';

type Row = { id: number; prompt_id: number; input_digest: string | null; outcome: string; definition: string; evaluated_at: string };

const mayCheckDescriptions = (definition: string) => {
  const { context, questions } = JSON.parse(definition) as Prompt;
  return questions.length === 1 && questions[0]!.kind === 'noul'
    && [...pillsIn(context)].every(pill => pill === '<Job>' || pill === '<JobMetadata>');
};

export function up(db: DatabaseSync) {
  const prompts = new Map((db.prepare('SELECT id, definition FROM prompts').all() as { id: number; definition: string }[])
    .map(row => [row.id, JSON.parse(row.definition) as Prompt]));
  const pipeline = new PipelineStore(db).read();
  const inUse = pipeline.inUsePromptIds.flatMap(id => {
    const prompt = prompts.get(id);
    return prompt && !prompt.archived ? [prompt] : [];
  });
  const candidates = new CandidateStore(db);
  const candidate: CandidateDocuments = {
    profile: candidates.inUse('profile')?.markdown ?? '', preferences: candidates.inUse('preferences')?.markdown ?? '',
  };
  const examples = new Set((JSON.parse(readFileSync(new URL('../samples/judgment/jobs.json', import.meta.url), 'utf8')) as { url: string }[])
    .map(job => job.url));

  const jobs = db.prepare(`SELECT jobs.rowid AS id, jobs.url, ${descriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    WHERE jobs.rowid > ? ORDER BY jobs.rowid LIMIT 500`);
  const answers = db.prepare(`SELECT id, prompt_id, input_digest, outcome, definition, evaluated_at FROM judgments
    WHERE url = ? AND json_extract(outcome, '$.status') = 'Answered' ORDER BY id DESC`);
  const shared = db.prepare('SELECT judgment_id FROM judgment_facts WHERE url = ? AND non_scoring_use = 1');
  const retain = db.prepare(`INSERT INTO judgment_facts (
      url, prompt_id, judgment_id, input_digest, unique_prompt_digest, description_digest, job_metadata_digest, outlet_digest,
      evaluated_at, noul_probabilities, normalized_ratings, non_scoring_use, answer_digest, outlet_recipe, last_judged_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (url, prompt_id) DO UPDATE SET
      judgment_id = excluded.judgment_id,
      input_digest = excluded.input_digest,
      unique_prompt_digest = excluded.unique_prompt_digest,
      description_digest = excluded.description_digest,
      job_metadata_digest = excluded.job_metadata_digest,
      outlet_digest = excluded.outlet_digest,
      evaluated_at = excluded.evaluated_at,
      noul_probabilities = excluded.noul_probabilities,
      normalized_ratings = excluded.normalized_ratings,
      non_scoring_use = excluded.non_scoring_use,
      answer_digest = excluded.answer_digest,
      outlet_recipe = excluded.outlet_recipe,
      last_judged_at = max(excluded.last_judged_at, coalesce(judgment_facts.last_judged_at, excluded.last_judged_at))`);
  db.exec('CREATE TEMP TABLE retention_prune (id INTEGER PRIMARY KEY)');
  const prune = db.prepare('INSERT INTO temp.retention_prune VALUES (?)');

  for (let last = 0; ;) {
    const batch = jobs.all(last) as ({ id: number; url: string } & Parameters<typeof jobEvidence>[0])[];
    if (!batch.length) break;
    for (const { id: _id, url, ...columns } of batch) {
      const job = jobEvidence(columns);
      const history = new Map<number, Row[]>();
      for (const row of answers.all(url) as Row[]) {
        if (row.prompt_id === pipeline.descriptionCheckPromptId && mayCheckDescriptions(row.definition)) continue;
        const rows = history.get(row.prompt_id);
        if (rows) rows.push(row);
        else history.set(row.prompt_id, [row]);
      }
      if (!history.size) continue;
      const marked = new Set((shared.all(url) as { judgment_id: number }[]).map(row => row.judgment_id));
      const example = examples.has(url);
      const winners = new Map<number, { row: Row; current: boolean }>();

      const keep = (promptId: number, rows: Row[], evidence: JobEvidence) => {
        const prompt = prompts.get(promptId);
        const input = prompt ? prepareInput(prompt, evidence, candidate) : null;
        const digest = input && !('status' in input) ? inputDigest(prompt!, input) : null;
        const exact = digest === null ? undefined : rows.find(row => row.input_digest === digest);
        const winner = exact ?? rows[0]!;
        winners.set(promptId, { row: winner, current: !!exact });
        const identities = exact ? captureInputIdentities(prompt!, evidence, candidate) : null;
        const { noulProbabilities, normalizedRatings } = answerSortFacts(JSON.parse(winner.definition) as Prompt, JSON.parse(winner.outcome) as SavedAnswer);
        retain.run(
          url, promptId, winner.id, winner.input_digest ?? '', identities?.uniquePromptDigest ?? null,
          identities?.descriptionDigest ?? null, identities?.jobMetadataDigest ?? null, identities?.outletDigest ?? null,
          winner.evaluated_at,
          noulProbabilities ? JSON.stringify(noulProbabilities) : null,
          normalizedRatings ? JSON.stringify(normalizedRatings) : null,
          example || marked.has(winner.id) || mayCheckDescriptions(winner.definition) ? 1 : 0,
          answerDigest(winner.outcome, winner.definition),
          identities?.outletRecipe ?? null,
          rows.reduce((latest, row) => row.evaluated_at > latest ? row.evaluated_at : latest, ''),
        );
        for (const row of rows) {
          if (row !== winner && !example && !marked.has(row.id) && !mayCheckDescriptions(row.definition)) prune.run(row.id);
        }
      };

      const readsOutlet = (promptId: number) => pillsIn(prompts.get(promptId)?.context ?? '').has('<Outlet>');
      for (const [promptId, rows] of history) if (!readsOutlet(promptId)) keep(promptId, rows, { ...job, outlet: '' });
      const upstream: OutletSource[] = inUse.map(prompt => {
        const won = winners.get(prompt.id);
        return job.description.state || !won
          ? { judgment: { prompt, state: job.description.state ?? 'Not judged', answer: null, evaluatedAt: null }, answerDigest: null }
          : { judgment: savedJudgment(prompt, won.row, won.current), answerDigest: answerDigest(won.row.outcome, won.row.definition) };
      });
      const outlet = { ...job, outlet: renderOutlet(upstream.map(source => source.judgment)), outletRecipe: outletRecipe(upstream) };
      for (const [promptId, rows] of history) if (readsOutlet(promptId)) keep(promptId, rows, outlet);
    }
    last = batch.at(-1)!.id;
  }
  db.exec('DELETE FROM judgments WHERE id IN (SELECT id FROM temp.retention_prune); DROP TABLE temp.retention_prune');
}
