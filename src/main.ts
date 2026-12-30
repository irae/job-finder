import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

const { dataDir, port, giveUpAfterHours } = loadConfig();
const ui = new URL('../ui/dist/', import.meta.url);
const app = createApp(dataDir, { giveUpAfterHours, uiDir: existsSync(new URL('index.html', ui)) ? fileURLToPath(ui) : undefined });
const shutdown = () => void app.close().catch(error => {
  console.error('Could not close Job Finder:', error);
  process.exitCode = 1;
});
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
app.attachWebSocket(app.server);
app.server.listen(port, process.env.JOB_FINDER_HOST ?? '127.0.0.1', () => {
  const address = app.server.address();
  if (address && typeof address !== 'string') console.log(`Job Finder listening on ${address.address} port ${address.port}`);
});
