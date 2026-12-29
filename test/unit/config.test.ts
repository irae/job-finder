import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'job-finder-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('JOB_FINDER_MAX_CLOSED_FETCHES', undefined);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

it('reads maxClosedFetches from the environment, then the config file, then defaults to 3', () => {
  expect(loadConfig().maxClosedFetches).toBe(3);
  mkdirSync(join(home, '.config', 'job-finder'), { recursive: true });
  writeFileSync(join(home, '.config', 'job-finder', 'config.json'), '{"maxClosedFetches":5}');
  expect(loadConfig().maxClosedFetches).toBe(5);
  vi.stubEnv('JOB_FINDER_MAX_CLOSED_FETCHES', '2');
  expect(loadConfig().maxClosedFetches).toBe(2);
});
