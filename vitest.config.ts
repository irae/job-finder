import { configDefaults, defineConfig } from 'vitest/config';
import { localWatchIgnores } from './scripts/watch-ignores.ts';

export default defineConfig({
  server: { watch: { ignored: [localWatchIgnores] } },
  test: { exclude: [...configDefaults.exclude, '**/{.tracker,private-sources,artifacts}/**'] },
});
