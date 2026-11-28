import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

export function respond(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export const contentDisposition = (type: 'inline' | 'attachment', name: string) =>
  `${type}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${
    encodeURIComponent(name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;

export async function sendFile(res: ServerResponse, path: string, headers: Record<string, string>, missing: string) {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) {
    if (['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new RequestError(404, missing);
    throw error;
  }
  let size;
  try { size = (await handle.stat()).size; }
  catch (error) { await handle.close(); throw error; }
  const stream = handle.createReadStream();
  stream.on('error', () => res.destroy());
  res.writeHead(200, { ...headers, 'content-length': String(size) });
  stream.pipe(res);
}

export class RequestError extends Error {
  status: number;
  readonly details?: Record<string, unknown>;
  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000_000) throw new RequestError(413, 'Request too large');
  }
  try { return JSON.parse(text); }
  catch { throw new RequestError(400, 'Invalid JSON'); }
}

export function json<T extends unknown[]>(handler: (req: IncomingMessage, ...args: T) => unknown, failure: string,
  { status = 200 } = {},
) {
  return async (req: IncomingMessage, res: ServerResponse, ...args: T) => {
    try {
      if (req.method !== 'GET' && req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new RequestError(415, 'Expected application/json');
      }
      respond(res, status, await handler(req, ...args));
    }
    catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: failure });
    }
  };
}
