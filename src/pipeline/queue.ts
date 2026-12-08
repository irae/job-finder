export interface PipelineQueue {
  enqueue(jobId: string): void;
  consume(): Promise<string | undefined>;
  depth(): number;
}

export function inProcessPipelineQueue(): PipelineQueue {
  const ids = new Set<string>();
  return {
    enqueue: id => { ids.add(id); },
    depth: () => ids.size,
    consume: async () => {
      const id = ids.values().next().value;
      if (id !== undefined) ids.delete(id);
      return id;
    },
  };
}
