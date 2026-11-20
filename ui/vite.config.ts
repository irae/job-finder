import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { localWatchIgnores } from '../scripts/watch-ignores.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

const { dataDir, port } = loadConfig();

export default defineConfig({
  plugins: [vue(), {
    name: 'job-finder-http',
    configureServer(server) {
      const app = createApp(dataDir);
      server.httpServer?.once('close', app.close);
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/')) app.handler(req, res);
        else next();
      });
    },
  }],
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    watch: { ignored: [localWatchIgnores] },
  },
});
