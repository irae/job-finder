import type { JobDescription } from '../store/description.ts';
import { renderJobMetadata, type IntakeSubmission } from './job-metadata.ts';

export type JobEvidence = { description: JobDescription; intake: IntakeSubmission | null; outlet?: string; outletRecipe?: string | null };
export type CandidateDocuments = { profile: string; preferences: string };
type FetchedJob = Omit<JobEvidence, 'description'> & { description: Extract<JobDescription, { state: null }> };

type JobPill = { token: string; label: string; scope: 'job'; expand: (job: FetchedJob) => string };
type CandidatePill = { token: string; label: string; scope: 'candidate'; document: keyof CandidateDocuments; missing: string };

export const PILLS = [
  { token: '<Job>', label: 'Job', scope: 'job', expand: job => job.description.text },
  { token: '<JobMetadata>', label: 'Job Metadata', scope: 'job', expand: job => renderJobMetadata(job.intake) },
  { token: '<Outlet>', label: 'Outlet', scope: 'job', expand: job => job.outlet ?? '' },
  { token: '<Profile>', label: 'Profile', scope: 'candidate', document: 'profile',
    missing: 'Missing Profile content. Save a Profile on Candidate and put it in use.' },
  { token: '<CandidatePreferences>', label: 'Candidate Preferences', scope: 'candidate', document: 'preferences',
    missing: 'Missing Candidate Preferences content. Save Candidate Preferences on Candidate and put them in use.' },
] as const satisfies readonly (JobPill | CandidatePill)[];

export type Pill = (typeof PILLS)[number];
export type PillToken = Pill['token'];

const pattern = () => new RegExp(PILLS.map(pill => pill.token).join('|'), 'g');

export const isPill = (part: string): part is PillToken => PILLS.some(pill => pill.token === part);

export const contextParts = (context: string) => context.split(new RegExp(`(${pattern().source})`));

export const pillsIn = (context: string) => new Set(context.match(pattern()) as PillToken[] | null);

export const usesPill = (context: string, token: PillToken) => pillsIn(context).has(token);
