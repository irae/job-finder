import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jobPageFetcher, postingApi, refreshAfter, safeGet } from '../../../src/jobpages/fetch.ts';

describe('postingApi', () => {
  it('maps URLs that carry the ids a documented posting API needs', () => {
    expect(postingApi('https://boards.greenhouse.io/gitlab/jobs/8638232002')).toEqual({ via: 'greenhouse', url: 'https://boards-api.greenhouse.io/v1/boards/gitlab/jobs/8638232002' });
    expect(postingApi('https://job-boards.greenhouse.io/gitlab/jobs/8638232002?gh_src=x')?.via).toBe('greenhouse');
    expect(postingApi('https://jobs.lever.co/spotify/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f/apply')).toEqual({ via: 'lever', url: 'https://api.lever.co/v0/postings/spotify/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f' });
    expect(postingApi('https://jobs.eu.lever.co/x/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f')?.url).toContain('api.eu.lever.co');
    expect(postingApi('https://jobs.smartrecruiters.com/BoschGroup/744000158320111-some-title')).toEqual({ via: 'smartrecruiters', url: 'https://api.smartrecruiters.com/v1/companies/BoschGroup/postings/744000158320111' });
    expect(postingApi('https://acme.wd5.myworkdayjobs.com/External/job/Remote-US/Senior-Engineer_R123?source=x')).toEqual({ via: 'workday', url: 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Remote-US/Senior-Engineer_R123' });
    expect(postingApi('https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/S%C3%A3o-Paulo/Dev_R9')?.url).toBe('https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Careers/job/S%C3%A3o-Paulo/Dev_R9');
    expect(postingApi('https://apply.workable.com/acme/j/9A1B2C3D4E/')).toEqual({ via: 'workable', url: 'https://apply.workable.com/api/v2/accounts/acme/jobs/9A1B2C3D4E' });
    expect(postingApi('https://acme.bamboohr.com/careers/72')).toEqual({ via: 'bamboohr', url: 'https://acme.bamboohr.com/careers/72/detail' });
    expect(postingApi('https://abcd.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12345/')).toEqual({ via: 'oracle', url: 'https://abcd.fa.us2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%2212345%22,siteNumber=CX_1' });
    expect(postingApi('https://app.dover.com/apply/Acme/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f')).toEqual({ via: 'dover', url: 'https://app.dover.com/api/v1/inbound/application-portal-job/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f' });
    expect(postingApi('https://wd3.myworkdaysite.com/en-US/recruiting/acme/Careers/job/Remote/Dev_R9')?.url).toBe('https://wd3.myworkdaysite.com/wday/cxs/acme/Careers/job/Remote/Dev_R9');
  });

  it('uses plain HTTP when ids are missing, on custom domains and for unparseable URLs', () => {
    expect(postingApi('https://www.airbnb.com/careers?gh_jid=123')).toBeNull();
    expect(postingApi('https://boards.greenhouse.io/gitlab')).toBeNull();
    expect(postingApi('https://jobs.ashbyhq.com/linear/abc')).toBeNull();
    expect(postingApi('not a url')).toBeNull();
    expect(postingApi('https://acme.wd5.myworkdayjobs.com/External/job/%E0%A4%A/Dev_R9')).toBeNull();
    expect(postingApi('https://acme.wd5.myworkdayjobs.com/External')).toBeNull();
    expect(postingApi('https://acme.wd5.myworkdayjobs.com/External/job')).toBeNull();
    expect(postingApi('https://careers.example.com/External/job/Remote/Dev_R9')).toBeNull();
    expect(postingApi('https://apply.workable.com/j/9A1B2C3D4E')).toBeNull();
    expect(postingApi('https://acme.bamboohr.com/careers')).toBeNull();
  });
});

describe('refreshAfter', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  it('uses Retry-After seconds or dates when usable and otherwise one hour, capped at a day', () => {
    expect(refreshAfter('120', now)).toBe('2026-01-01T00:02:00.000Z');
    expect(refreshAfter('Thu, 01 Jan 2026 00:10:00 GMT', now)).toBe('2026-01-01T00:10:00.000Z');
    expect(refreshAfter(null, now)).toBe('2026-01-01T01:00:00.000Z');
    expect(refreshAfter('soon', now)).toBe('2026-01-01T01:00:00.000Z');
    expect(refreshAfter('0', now)).toBe('2026-01-01T01:00:00.000Z');
    expect(refreshAfter('Wed, 01 Jan 2020 00:00:00 GMT', now)).toBe('2026-01-01T01:00:00.000Z');
    expect(refreshAfter('99999999', now)).toBe('2026-01-02T00:00:00.000Z');
  });
});

describe('safeGet', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = req.url!;
      if (path === '/ok') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>hi</p>'); }
      else if (path === '/missing') { res.writeHead(404); res.end('gone'); }
      else if (path === '/limited') { res.writeHead(429, { 'retry-after': '30' }); res.end(); }
      else if (path === '/redirect') { res.writeHead(302, { location: '/ok' }); res.end(); }
      else if (path === '/loop') { res.writeHead(302, { location: '/loop' }); res.end(); }
      else if (path === '/to-private') { res.writeHead(302, { location: 'http://127.0.0.1:1/' }); res.end(); }
      else if (path === '/big') { res.writeHead(200); res.end('x'.repeat(2000)); }
      else if (path === '/hang') { res.writeHead(200); res.write('partial'); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });
  const open = { allowPrivate: true };

  it('returns status, final URL and body for pages, error pages and followed redirects', async () => {
    expect(await safeGet(`${base}/ok`, open)).toMatchObject({ status: 200, finalUrl: `${base}/ok`, body: Buffer.from('<p>hi</p>') });
    expect(await safeGet(`${base}/missing`, open)).toMatchObject({ status: 404, body: Buffer.from('gone') });
    expect(await safeGet(`${base}/redirect`, open)).toMatchObject({ status: 200, finalUrl: `${base}/ok` });
  });

  it('bounds redirects, size and time', async () => {
    await expect(safeGet(`${base}/loop`, open)).rejects.toThrow('Too many redirects');
    await expect(safeGet(`${base}/big`, { ...open, maxBytes: 1000 })).rejects.toThrow('Response too large');
    await expect(safeGet(`${base}/hang`, { ...open, timeoutMs: 100 })).rejects.toThrow('Request timed out');
  });

  it('refuses non-HTTP schemes and non-public addresses, including through redirects and DNS', async () => {
    await expect(safeGet('file:///etc/passwd')).rejects.toThrow('Unsupported protocol');
    for (const url of [
      base, 'http://10.0.0.1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://localhost:1/',
      'http://[2002::1]/', 'http://[64:ff9b::1]/', 'http://[64:ff9b:1::1]/',
    ]) {
      await expect(safeGet(url)).rejects.toThrow(/Blocked non-public address/);
    }
  });

  it('reports a rate limit with its Retry-After instead of a page', async () => {
    expect(await jobPageFetcher(open)(`${base}/limited`)).toEqual({ kind: 'rate-limited', status: 429, retryAfter: '30' });
    expect(await jobPageFetcher(open)(`${base}/missing`)).toMatchObject({ kind: 'page', via: 'http', status: 404 });
  });
});
