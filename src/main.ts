import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

const { dataDir, port, profilePath } = loadConfig();
const app = createApp(dataDir, { profilePath });
app.server.listen(port, '127.0.0.1', () => {
  const address = app.server.address();
  if (address && typeof address !== 'string') console.log(`Intake listening at http://127.0.0.1:${address.port}/api/intake`);
});
