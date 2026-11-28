import type { CandidateFiles } from '../store/candidate-files.ts';
import type { CandidateKind, CandidateStore } from '../store/candidate.ts';

export type CandidateEntry = {
  type: 'pdf' | 'markdown';
  kind?: CandidateKind;
  name: string;
  inUse?: boolean;
  date: string;
  modifiedAt: string;
  size: number;
  url: string;
  archived?: true;
};

export const candidateDocumentUrl = (id: number) => `/api/agent/candidate-documents/${id}`;

export function listCandidateEntries(documents: CandidateStore, files: CandidateFiles, { archived = false } = {}): CandidateEntry[] {
  const pdfs = files.list().map((file): CandidateEntry => ({
    type: 'pdf', name: file.name, date: file.uploadedAt, modifiedAt: file.uploadedAt, size: file.size,
    url: `/api/agent/candidate-files/download?path=${encodeURIComponent(file.name)}`,
  }));
  const markdown = (['profile', 'preferences'] as const).flatMap(kind => documents.list(kind))
    .filter(document => archived || !document.archivedDate)
    .map((document): CandidateEntry => ({
      type: 'markdown', kind: document.kind, name: document.title, inUse: document.inUse,
      date: document.createdDate, modifiedAt: document.savedDate, size: Buffer.byteLength(document.markdown),
      url: candidateDocumentUrl(document.id), ...(document.archivedDate ? { archived: true as const } : {}),
    }));
  return [...pdfs, ...markdown];
}
