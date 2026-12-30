import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'job-finder-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('JOB_FINDER_GIVE_UP_AFTER_HOURS', undefined);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

it('reads giveUpAfterHours from the environment, then the config file, then defaults to 48', () => {
  expect(loadConfig().giveUpAfterHours).toBe(48);
  mkdirSync(join(home, '.config', 'job-finder'), { recursive: true });
  writeFileSync(join(home, '.config', 'job-finder', 'config.json'), '{"giveUpAfterHours":72}');
  expect(loadConfig().giveUpAfterHours).toBe(72);
  vi.stubEnv('JOB_FINDER_GIVE_UP_AFTER_HOURS', '24');
  expect(loadConfig().giveUpAfterHours).toBe(24);
});
