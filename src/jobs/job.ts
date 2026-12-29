export const views = ['inbox', 'unread', 'starred', 'started', 'applied', 'archived'] as const;
export type View = typeof views[number];
export type AppliedState = 'apply-clicked' | 'agent-acknowledged' | 'user-confirmed' | 'agent-confirmed' | null;
export const applyBlockers = ['job-not-found', 'job-unavailable', 'job-closed', 'candidate-ineligible', 'other'] as const;
export type ApplyBlocker = typeof applyBlockers[number];
export const closesJob = (blocker: ApplyBlocker) => blocker === 'job-not-found' || blocker === 'job-unavailable' || blocker === 'job-closed';
export type Flags = { starred: boolean; read: boolean; archived: boolean; applied: AppliedState };

export const isStarted = (applied: AppliedState) => applied === 'apply-clicked' || applied === 'agent-acknowledged';
export const isConfirmedApplied = (applied: AppliedState) => applied === 'user-confirmed' || applied === 'agent-confirmed';

export interface Job {
  url: string;
  title: string | null;
  company: string | null;
}

export interface StoredJob extends Job, Flags {
  id: string;
  lastSeen: string;
  appliedAt: string | null;
  applyBlocker: ApplyBlocker | null;
  applyBlockerReason: string | null;
  applyBlockerAt: string | null;
  closed: boolean;
  closedReason: string | null;
  closedAt: string | null;
  postedAt: string | null;
  locations: string[];
  remote: boolean | null;
  hybrid: boolean | null;
  salary: { min: number | null; max: number | null; currency: string | null; period: string | null; estimated: boolean } | null;
}

export type PreviewJob = Pick<StoredJob, 'url' | 'title' | 'company' | 'locations' | 'remote' | 'hybrid' | 'salary' | 'postedAt'> & { id?: string };

export interface ListedJob extends StoredJob {
  state: 'Unchecked' | 'Invalid' | null;
  incomplete: boolean;
  stopped: boolean;
  finalScore: number | null;
  finalScoreStale: boolean;
  lastJudged: string | null;
}

export interface JobDetail extends ListedJob {
  description: string | null;
  minYearsExp: number | null;
  maxYearsExp: number | null;
}
