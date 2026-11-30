import type { DatabaseSync } from 'node:sqlite';
import { encodeJobId } from '../jobs/job-id.ts';

type AnswerInput = { question: string; answer: string; field: string | null };
type StoredAnswer = {
  id: number;
  jobId: string;
  jobUrl: string;
  host: string | null;
  company: string | null;
  title: string | null;
  question: string;
  answer: string;
  field: string | null;
  capturedAt: string;
};

export class ApplyAnswersStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  save(jobUrl: string, host: string | null, company: string | null, title: string | null, answers: AnswerInput[]) {
    const capturedAt = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      const insert = this.db.prepare('INSERT INTO apply_answers (job_url, host, company, title, question, answer, field, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      let id = 0;
      for (const item of answers) {
        const result = insert.run(jobUrl, host, company, title, item.question, item.answer, item.field, capturedAt);
        if (id === 0) id = Number(result.lastInsertRowid);
      }
      this.db.exec('COMMIT');
      return { id, saved: answers.length, capturedAt };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  list(limit: number, skip: number): { answers: StoredAnswer[]; total: number; hasMore: boolean } {
    const total = (this.db.prepare('SELECT count(*) AS total FROM apply_answers').get() as { total: number }).total;
    const rows = this.db.prepare(`SELECT id, job_url AS jobUrl, host, company, title, question, answer, field, captured_at AS capturedAt
      FROM apply_answers ORDER BY captured_at DESC, id DESC LIMIT ? OFFSET ?`).all(limit, skip) as Omit<StoredAnswer, 'jobId'>[];
    const answers = rows.map(row => ({ ...row, jobId: encodeJobId(row.jobUrl) }));
    return { answers, total, hasMore: skip + answers.length < total };
  }
}
