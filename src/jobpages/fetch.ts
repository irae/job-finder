import { lookup } from 'node:dns';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

export interface RawResponse {
  status: number;
  finalUrl: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface GetOptions {
  allowPrivate?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export type FetchedJobPage =
  | { kind: 'page'; via: string; status: number; finalUrl: string; contentType: string | null; body: Buffer }
  | { kind: 'rate-limited'; status: number; retryAfter: string | null };

export type PageFetcher = (url: string, signal?: AbortSignal) => Promise<FetchedJobPage>;

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(address, prefix, 'ipv6');

function isBlocked(address: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return blocked.check(mapped[1]!, 'ipv4');
  const family = isIP(address);
  return family === 0 || blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

function guardedLookup(hostname: string, options: { all?: boolean } & Record<string, unknown>, callback: (...args: any[]) => void) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const bad = addresses.find(entry => isBlocked(entry.address));
    if (bad) return callback(new Error(`Blocked non-public address ${bad.address}`));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

function once(url: URL, signal: AbortSignal, options: Required<Pick<GetOptions, 'allowPrivate' | 'maxBytes'>>) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Error(`Unsupported protocol ${url.protocol}`));
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!options.allowPrivate && isIP(host) && isBlocked(host)) return reject(new Error(`Blocked non-public address ${host}`));
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, {
      method: 'GET', signal,
      headers: { 'user-agent': 'job-finder', accept: 'text/html,application/json;q=0.9,*/*;q=0.5', 'accept-encoding': 'identity' },
      ...(options.allowPrivate ? {} : { lookup: guardedLookup as never }),
    }, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.maxBytes) { reject(new Error('Response too large')); res.destroy(); }
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

export async function safeGet(url: string, options: GetOptions = {}): Promise<RawResponse> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 20_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let current = new URL(url);
  for (let hops = 0; ; hops++) {
    let response;
    try { response = await once(current, signal, { allowPrivate: options.allowPrivate ?? false, maxBytes: options.maxBytes ?? 5_000_000 }); }
    catch (error) {
      if (timeout.aborted) throw new Error('Request timed out');
      throw error;
    }
    const location = response.headers.location;
    if (response.status >= 300 && response.status < 400 && location) {
      if (hops >= maxRedirects) throw new Error('Too many redirects');
      current = new URL(location, current);
      continue;
    }
    return { ...response, finalUrl: current.href };
  }
}

export function postingApi(jobUrl: string): { via: string; url: string } | null {
  let url: URL;
  try { url = new URL(jobUrl); } catch { return null; }
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const enc = encodeURIComponent;
  if (['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(url.hostname) && parts[1] === 'jobs' && /^\d+$/.test(parts[2] ?? '')) {
    return { via: 'greenhouse', url: `https://boards-api.greenhouse.io/v1/boards/${enc(parts[0]!)}/jobs/${parts[2]}` };
  }
  if (['jobs.lever.co', 'jobs.eu.lever.co'].includes(url.hostname) && parts.length >= 2 && /^[0-9a-f-]{36}$/i.test(parts[1]!)) {
    const api = url.hostname === 'jobs.lever.co' ? 'api.lever.co' : 'api.eu.lever.co';
    return { via: 'lever', url: `https://${api}/v0/postings/${enc(parts[0]!)}/${parts[1]}` };
  }
  const smart = url.hostname === 'jobs.smartrecruiters.com' && parts.length >= 2 ? /^(\d+)(-|$)/.exec(parts[1]!) : null;
  if (smart) return { via: 'smartrecruiters', url: `https://api.smartrecruiters.com/v1/companies/${enc(parts[0]!)}/postings/${smart[1]}` };
  return null;
}

export function jobPageFetcher(options: GetOptions = {}): PageFetcher {
  return async (jobUrl, signal) => {
    const api = postingApi(jobUrl);
    const response = await safeGet(api?.url ?? jobUrl, { ...options, signal });
    if (response.status === 429) return { kind: 'rate-limited', status: 429, retryAfter: response.headers['retry-after'] ?? null };
    return {
      kind: 'page', via: api?.via ?? 'http', status: response.status, finalUrl: response.finalUrl,
      contentType: response.headers['content-type'] ?? null, body: response.body,
    };
  };
}

export function refreshAfter(retryAfter: string | null, now: Date) {
  const seconds = retryAfter && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000 : NaN;
  const date = retryAfter ? Date.parse(retryAfter) - now.getTime() : NaN;
  const delay = [seconds, date].find(value => Number.isFinite(value) && value > 0) ?? 3_600_000;
  return new Date(now.getTime() + Math.min(delay, 86_400_000)).toISOString();
}
