import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isObject } from '../judgment/prompt.ts';
import { MAX_CANDIDATE_FILE_BYTES, type CandidateFiles } from '../store/candidate-files.ts';
import { json, readJson, RequestError, respond } from './http.ts';

async function readPdfBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_CANDIDATE_FILE_BYTES) chunks.push(chunk);
  }
  if (size > MAX_CANDIDATE_FILE_BYTES) throw new RequestError(413, 'Candidate files are limited to 10 MB');
  return Buffer.concat(chunks);
}

const contentType = (req: IncomingMessage) => req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();

const encodeFilename = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export function candidateFileRoutes(files: CandidateFiles) {
  return {
    list: json(() => ({ files: files.list() }), 'Could not list Candidate files'),
    upload: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (contentType(req) !== 'application/pdf') throw new RequestError(415, 'Expected application/pdf');
        const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
        const body = await readPdfBody(req);
        respond(res, 201, files.save(params.get('name') ?? '', params.get('localTime') ?? '', body));
      } catch (error) {
        req.resume();
        if (error instanceof RequestError) respond(res, error.status, { error: error.message });
        else respond(res, 500, { error: 'Could not upload the Candidate file' });
      }
    },
    replace: json(async req => {
      const body = await readJson(req);
      if (!isObject(body)) throw new RequestError(400, 'Expected a JSON object');
      return { file: files.replace(body.name, body.original) };
    }, 'Could not replace the Candidate file'),
    open: (_req: IncomingMessage, res: ServerResponse, { name }: { name?: string }) => {
      try {
        const path = files.path(name);
        const stat = statSync(path);
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${name!.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeFilename(name!)}`,
          'content-length': String(stat.size),
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        });
        createReadStream(path).pipe(res);
      } catch (error) {
        if (error instanceof RequestError) respond(res, error.status, { error: error.message });
        else respond(res, 500, { error: 'Could not open the Candidate file' });
      }
    },
    delete: (_req: IncomingMessage, res: ServerResponse, { name }: { name?: string }) => {
      try {
        files.delete(name);
        respond(res, 200, { deleted: name });
      } catch (error) {
        if (error instanceof RequestError) respond(res, error.status, { error: error.message });
        else respond(res, 500, { error: 'Could not delete the Candidate file' });
      }
    },
  };
}
