import vue from '@vitejs/plugin-vue';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite';
import { localWatchIgnores } from '../scripts/watch-ignores.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

const { dataDir, port, maxClosedFetches } = loadConfig();

export default defineConfig(({ mode }) => ({
  publicDir: fileURLToPath(new URL('../public/', import.meta.url)),
  plugins: [vue(), {
    name: 'job-finder-http',
    configureServer(server) {
      const app = createApp(dataDir, { maxClosedFetches, logJudgmentAction: console.info });
      if (server.httpServer) app.attachWebSocket(server.httpServer);
      server.httpServer?.once('close', app.close);
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/')) app.handler(req, res);
        else next();
      });
    },
  }],
  server: {
    host: loadEnv(mode, fileURLToPath(new URL('../', import.meta.url)), 'JOB_FINDER_').JOB_FINDER_HOST || '127.0.0.1',
    port,
    strictPort: true,
    fs: {
      allow: [searchForWorkspaceRoot(import.meta.dirname), dirname(fileURLToPath(import.meta.resolve('@fontsource/jetbrains-mono/package.json')))],
    },
    watch: { ignored: [localWatchIgnores] },
  },
}));
