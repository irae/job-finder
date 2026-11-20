import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { loadConfig } from '../src/config.ts';

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '/api/': `http://127.0.0.1:${loadConfig().port}`,
    },
  },
});
