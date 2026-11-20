export interface Job {
  url: string;
  title: string | null;
  company: string | null;
}

export interface ListedJob extends Job {
  lastSeen: string;
  postedAt: string | null;
}
