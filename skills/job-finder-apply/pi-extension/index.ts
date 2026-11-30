type CommandContext = { ui: { notify(message: string, level?: string): void } };
type ExtensionAPI = {
  on(event: 'session_start' | 'session_shutdown', handler: (...args: any[]) => unknown): unknown;
  registerCommand(name: string, command: { description: string; handler: (args: string, ctx: CommandContext) => unknown }): unknown;
  sendMessage(message: { customType: string; content: string; display: boolean; details: unknown }, options: { triggerTurn: true; deliverAs: 'followUp' }): unknown;
  exec(command: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }>;
};
import { readConfig, readStoredToken, resolveStateDir, toAgentWsUrl } from '../scripts/state.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type ApplyMessage = { type: 'apply'; [key: string]: unknown };

export default function register(pi: ExtensionAPI, stateDir = resolveStateDir()) {
  let socket: WebSocket | undefined;
  const cliPath = fileURLToPath(new URL('../scripts/cli.ts', import.meta.url));

  const disconnect = () => {
    const current = socket;
    socket = undefined;
    if (current && current.readyState !== WebSocket.CLOSED) current.close();
  };

  const connect = () => {
    if (socket && socket.readyState !== WebSocket.CLOSED) return;
    const config = readConfig(stateDir);
    if (!config.url) throw new Error('Job Finder URL is missing; run /apply-pair <token> [url].');
    const token = readStoredToken(resolve(stateDir, 'token.json'), config.url);
    if (!token || Date.parse(token.expiresAt) <= Date.now()) throw new Error('No valid saved Browser Agent token; run /apply-pair <token> [url].');
    const ws = new WebSocket(toAgentWsUrl(config.url));
    socket = ws;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token: token.token, ...(token.name ? { name: token.name } : {}) })), { once: true });
    ws.addEventListener('message', event => {
      let payload: ApplyMessage;
      try { payload = JSON.parse(String(event.data)) as ApplyMessage; } catch { return; }
      if (payload.type !== 'apply') return;
      const job = payload.job as { id?: string; title?: string } | undefined;
      pi.sendMessage({
        customType: 'job-finder-apply',
        content: `Apply request received${job?.title ? `: ${job.title}` : job?.id ? `: ${job.id}` : ''}`,
        display: true,
        details: payload,
      }, { triggerTurn: true, deliverAs: 'followUp' });
    });
    ws.addEventListener('close', () => { if (socket === ws) socket = undefined; });
    ws.addEventListener('error', () => { if (socket === ws) socket = undefined; });
  };

  const cli = async (args: string[], ctx: CommandContext) => {
    const result = await pi.exec(process.execPath, [cliPath, ...args]);
    const output = result.stdout.trim() || result.stderr.trim() || `CLI exited with code ${result.code}`;
    ctx.ui.notify(output, result.code === 0 ? 'info' : 'error');
  };

  pi.on('session_start', () => {
    try { connect(); } catch { }
  });
  pi.on('session_shutdown', disconnect);

  pi.registerCommand('apply-pair', {
    description: 'Pair this Pi session with Job Finder',
    handler: async (args, ctx) => {
      const [pairingToken, url] = args.trim().split(/\s+/);
      if (!pairingToken) { ctx.ui.notify('Usage: /apply-pair <token> [url]', 'warning'); return; }
      await cli(['pair', pairingToken, ...(url ? ['--url', url] : [])], ctx);
      disconnect();
      try { connect(); } catch (error) { ctx.ui.notify(String(error), 'error'); }
    },
  });
  pi.registerCommand('apply-connect', { description: 'Connect to Job Finder Apply events', handler: async (_args, ctx) => {
    try { connect(); ctx.ui.notify('Connecting to Job Finder Apply events.', 'info'); } catch (error) { ctx.ui.notify(String(error), 'error'); }
  } });
  pi.registerCommand('apply-disconnect', { description: 'Disconnect from Job Finder Apply events', handler: async (_args, ctx) => {
    disconnect();
    ctx.ui.notify('Disconnected from Job Finder Apply events.', 'info');
  } });
  for (const [command, args] of Object.entries({
    'apply-pending': ['pending'], 'apply-ack': ['ack'], 'apply-sync': ['sync'],
    'apply-answers': ['answers'], 'apply-proof': ['proof'],
  })) {
    pi.registerCommand(command, {
      description: `Run Browser Agent CLI: ${args[0]}`,
      handler: async (input, ctx) => cli([...args, ...input.trim().split(/\s+/).filter(Boolean)], ctx),
    });
  }
}
