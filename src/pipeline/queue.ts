export interface PipelineQueue {
  enqueue(jobId: string): void;
  consume(): string | undefined;
}

export function inProcessPipelineQueue(): PipelineQueue {
  const ids = new Set<string>();
  return {
    enqueue: id => { ids.add(id); },
    consume: () => {
      const id = ids.values().next().value;
      if (id !== undefined) ids.delete(id);
      return id;
    },
  };
}
