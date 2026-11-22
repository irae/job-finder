import type { RunStore } from '../store/runs.ts';
import { json } from './http.ts';

export const getRuns = (runs: RunStore) => json(() => runs.list(), 'Could not read Runs');
