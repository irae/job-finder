export interface Job {
  url: string;
  title: string | null;
  company: string | null;
}

export interface ListedJob extends Job {
  id: string;
  lastSeen: string;
  postedAt: string | null;
  starred: boolean;
  read: boolean;
  archived: boolean;
}

export interface JobDetail extends ListedJob {
  description: string | null;
  state: 'Not fetched' | 'Invalid' | null;
  locations: string[];
  remote: boolean | null;
  hybrid: boolean | null;
  salary: { min: number | null; max: number | null; currency: string | null; period: string | null; estimated: boolean } | null;
  minYearsExp: number | null;
  maxYearsExp: number | null;
}
