// Keep recursive watchers out of local checkouts and private working files.
export const localWatchIgnores = /(?:^|[/\\])(?:\.tracker|private-sources|artifacts)(?:[/\\]|$)/;
