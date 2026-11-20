import argparse
import collections as C
import hashlib
import html
import json
from pathlib import Path
import re
import sqlite3
from urllib.parse import urlsplit

from bs4 import BeautifulSoup


def soup(body):
    return BeautifulSoup(body, 'lxml')


def text(markup):
    if not isinstance(markup, str):
        return ''
    if re.match(r'^\s*&lt;[a-zA-Z]', markup):
        markup = html.unescape(markup)
    if not re.search(r'</?[a-zA-Z][^>]*>', markup):
        return ' '.join(html.unescape(markup).split())
    tree = soup(markup)
    for node in tree.select('script, style, template, noscript, nav, footer, form, button, [hidden], [aria-hidden="true"]'):
        node.decompose()
    return tree.get_text(' ', strip=True)


def decode(value):
    try:
        return json.loads(value or '')
    except (ValueError, TypeError):
        return None


def records(obj):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from records(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from records(v)


def jobposting(tree):
    posts = []
    for script in tree.select('script[type="application/ld+json"]'):
        for obj in records(decode(script.string)):
            types = obj.get('@type', [])
            types = types if isinstance(types, list) else [types]
            if any(t in ('JobPosting', 'https://schema.org/JobPosting', 'http://schema.org/JobPosting') for t in types):
                posts.append(obj)
    if len(posts) == 1:
        return text(posts[0].get('description'))
    return ''


def ashby_state(tree):
    for script in tree.find_all('script'):
        body = (script.string or '').lstrip()
        if body.startswith('window.__appData ='):
            try:
                return json.JSONDecoder().raw_decode(body.split('=', 1)[1].lstrip())[0]
            except ValueError:
                break
    return {}


def structured(host, payload, tree):
    if payload is not None:
        if host == 'boards-api.greenhouse.io':
            return 'greenhouse', text(payload.get('content'))
        if host in ('api.lever.co', 'api.eu.lever.co'):
            items = [payload.get('description'), payload.get('salaryDescription'), payload.get('additional')]
            items[1:1] = [f"{item['text']} {item['content']}" for item in payload.get('lists', [])]
            return 'lever', ' '.join(filter(None, map(text, items)))
        if host == 'api.smartrecruiters.com':
            sections = payload.get('jobAd', {}).get('sections', {})
            return 'smartrecruiters', ' '.join(text(v.get('text')) for v in sections.values() if isinstance(v, dict)).strip()
        return 'redirect-json' if payload.get('widget') == 'redirect' else 'other-json', ''
    if tree is None:
        return 'unsupported', ''
    if host == 'www.workatastartup.com' and (node := tree.select_one('[data-page]')):
        job = (decode(node['data-page']) or {}).get('props', {}).get('job', {})
        return 'embedded-yc', ' '.join(filter(None, (text(job.get('descriptionHtml')), text(job.get('interviewProcessHtml')))))
    if host == 'ats.rippling.com' and (node := tree.select_one('#__NEXT_DATA__')):
        description = (decode(node.string) or {}).get('props', {}).get('pageProps', {}).get('apiData', {}).get('jobPost', {}).get('description', {})
        return 'embedded-rippling', ' '.join(filter(None, (text(description.get('company')), text(description.get('role')))))
    return 'json-ld', jobposting(tree)


SELECTORS = ('[itemprop="description"]', '.job__description', '.position-description .description',
             '.jv-job-detail-description', '.description__text--rich', '.job-preview-details',
             '.job-description', '.jobdesciption', '.careers_description_wrap')
SECTIONS = re.compile(r'\b(responsibilit\w*|qualifications|requirements|what you.ll do|what you bring|benefits|about the role|experience with|you will)\b', re.I)
CHROME = re.compile(r'\b(cookie settings|sign in to apply|show more jobs|all rights reserved|search for jobs|back to search results)\b', re.I)


def dom(tree):
    for selector in SELECTORS:
        matches = tree.select(selector)
        if len(matches) == 1 and len(value := text(str(matches[0]))) >= 250:
            return 'selector', value
    nodes = tree.select('main, [role="main"], article')
    nodes = [node for node in nodes if not any(parent in nodes for parent in node.parents)]
    if len(nodes) == 1:
        return 'semantic', text(str(nodes[0]))
    return 'none', ''


def family(host):
    for suffix in ('myworkdayjobs.com', 'myworkdaysite.com', 'breezy.hr', 'oraclecloud.com'):
        if host == suffix or host.endswith('.' + suffix):
            return suffix
    if host in {'jobs.ashbyhq.com', 'boards-api.greenhouse.io', 'job-boards.eu.greenhouse.io',
                'api.lever.co', 'api.smartrecruiters.com', 'www.workatastartup.com', 'apply.workable.com',
                'ats.rippling.com', 'jobs.jobvite.com', 'wellfound.com'}:
        return host
    return 'other'


def audit(path):
    # SQLite URI and query_only keep the audit read-only; use a quiescent cache without WAL sidecars.
    for suffix in ('-wal', '-shm', '-journal'):
        if Path(str(path.resolve()) + suffix).exists():
            raise SystemExit('Stop: database has SQLite sidecars')
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    db.execute('PRAGMA query_only=ON')
    db.execute('BEGIN')
    inventory, outcomes, diagnostics = C.Counter(), C.Counter(), C.Counter()
    hosts = set()
    sample = C.defaultdict(list)
    for url, final_url, status, mime, body in db.execute('''
        SELECT j.url, p.final_url, p.status, p.content_type, p.body
        FROM jobs j LEFT JOIN job_pages p ON p.url = j.url
    '''):
        host = urlsplit(final_url or url).hostname or ''
        group = family(host)
        hosts.add(host)
        fmt = (mime or 'unknown').split(';')[0].lower()
        inventory[group, fmt, status] += 1
        if status is None or not 200 <= status < 300:
            outcomes[group, 'unavailable'] += 1
            continue
        payload = decode(body) if fmt == 'application/json' else None
        payload = payload if isinstance(payload, dict) else None
        tree = soup(body) if fmt == 'text/html' and body else None
        if tree is None and payload is None:
            outcomes[group, 'unreadable'] += 1
            continue
        method, s = structured(host, payload, tree)
        dom_method, d = dom(tree) if tree is not None else ('none', '')
        baseline = jobposting(tree) if tree is not None else ''
        ref = text(ashby_state(tree).get('posting', {}).get('descriptionHtml')) if host == 'jobs.ashbyhq.com' and tree is not None else ''
        strict = lambda v: len(v) >= 250 and not CHROME.search(v)
        verdict = method if strict(s) else dom_method if strict(d) and SECTIONS.search(d) else method if method.endswith('-json') else 'miss'
        outcomes[group, verdict] += 1
        if ref:
            diagnostics[group, 'state-description-equal' if ref == s else 'state-description-different'] += 1
        if method == 'redirect-json' and set(payload) == {'widget', 'url', 'externalSpa'} and payload['externalSpa'] is True:
            diagnostics[group, 'external-spa-envelope-only'] += 1
        if method == 'lever':
            plain = re.sub(r'\s+', '', text(payload.get('descriptionPlain')))
            opening = re.sub(r'\s+', '', text(payload.get('description')))
            diagnostics[group, 'plain-opening-equal-ignoring-space' if plain and plain == opening else 'plain-opening-different'] += 1
        if strict(baseline):
            diagnostics[group, 'json-ld-candidate'] += 1
        if strict(d) and SECTIONS.search(d):
            diagnostics[group, dom_method + '-candidate'] += 1
        if not strict(s) and not (strict(d) and SECTIONS.search(d)) and tree is not None:
            visible = text(str(tree.body or tree))
            diagnostics[group, 'miss-visible-role-signal' if len(visible) >= 250 and SECTIONS.search(visible) else 'miss-no-visible-role-signal'] += 1
            if not visible and tree.select_one('script[src]'):
                diagnostics[group, 'miss-empty-body-external-script'] += 1
            if tree.select_one('canvas, object, embed'):
                diagnostics[group, 'miss-canvas-or-embed-marker'] += 1
        if strict(s) and strict(d):
            common = 'same' if s == d else 'structured-in-dom' if s in d else 'dom-in-structured' if d in s else 'different'
            diagnostics[group, 'dom-comparison-' + common] += 1
        rank = hashlib.sha256(('issue24-audit-v1\0' + url).encode()).digest()
        signal = lambda v: len(set(m.lower() for m in SECTIONS.findall(v)))
        summary = (len(s), len(d), signal(s), signal(d), bool(CHROME.search(s)), bool(CHROME.search(d)), bool(ref) and ref == s)
        sample[group, verdict].append((rank, summary))
    print('hosts:', len(hosts))
    print('deferred:', db.execute('SELECT count(*) FROM job_page_deferrals').fetchone()[0])
    for name, counts in [('inventory', inventory), ('outcomes', outcomes), ('diagnostics', diagnostics)]:
        print(name)
        for key, n in sorted(counts.items(), key=lambda row: str(row[0])):
            print(*key, n, sep='\t')
    print('sample: structured chars, DOM chars, distinct structured signals, DOM signals, structured chrome, DOM chrome, equal embedded reference')
    for key, rows in sorted(sample.items()):
        print(*key, len(rows), [summary for _, summary in sorted(rows)[:min(8, len(rows))]], sep='\t')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('database', type=Path)
    audit(parser.parse_args().database)
