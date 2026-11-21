import contextlib
import html
import io
import json
import os
from pathlib import Path
import runpy
import sqlite3
from tempfile import TemporaryDirectory

probe = runpy.run_path(str(Path(__file__).with_name('description-audit.py')))
with TemporaryDirectory() as temp:
    os.environ['JOB_FINDER_DATA_DIR'] = temp
    path = Path(temp) / 'jobs.sqlite'
    db = sqlite3.connect(path)
    db.executescript('''
        CREATE TABLE jobs (url TEXT PRIMARY KEY);
        CREATE TABLE job_pages (url TEXT PRIMARY KEY, final_url TEXT, status INTEGER, content_type TEXT, body BLOB);
        CREATE TABLE job_page_deferrals (url TEXT PRIMARY KEY);
    ''')
    role = ('<h2>Responsibilities</h2><p>Maintain the fictional observatory and schedule its mock calibration sessions. '
            'Compare the results from the test instruments, write up unusual measurements, and teach the training class.</p>'
            '<h2>Qualifications</h2><p>Explain measurement errors and work with the rest of the training team.</p>')
    posting = {'@type': 'JobPosting', 'description': role}
    data = f'<script type="application/ld+json">{json.dumps({"@graph": [posting]})}</script>'
    state = f'<script>window.__appData = {json.dumps({"posting": {"descriptionHtml": role}})};</script>'
    rows = [
        ('https://jobs.ashbyhq.com/example/one', 200, 'text/html', data + state),
        ('https://boards-api.greenhouse.io/v1/boards/example/jobs/1', 200, 'application/json', json.dumps({'content': html.escape(role)})),
        ('https://example.test/one', 200, 'text/html', '<nav>Cookie settings</nav><main>' + role + '</main>'),
        ('https://example.test/two', 200, 'application/json', '{"widget":"redirect","url":"/elsewhere","externalSpa":true}'),
        ('https://example.test/three', 404, 'text/html', '<main>' + role + '</main>'),
        ('https://example.test/four', None, None, None),
    ]
    db.executemany('INSERT INTO jobs VALUES (?)', [(url,) for url, *_ in rows])
    db.executemany('INSERT INTO job_pages VALUES (?,?,?,?,?)', [
        (url, url, status, mime, body.encode()) for url, status, mime, body in rows if status is not None
    ])
    db.commit()
    db.close()
    before = path.read_bytes()
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        probe['audit'](path)
    for line in ('jobs.ashbyhq.com\tjson-ld\t1', 'jobs.ashbyhq.com\tstate-description-equal\t1',
                 'boards-api.greenhouse.io\tgreenhouse\t1', 'other\tsemantic\t1', 'other\tunavailable\t2',
                 'other\tredirect-json\t1'):
        assert line in output.getvalue(), line
    assert before == path.read_bytes()
    assert not probe['jobposting'](probe['soup'](data + data))
    assert 'fictional observatory' in probe['text'](html.escape(role))
    assert 'Maintain the observatory' not in probe['text'](Path(__file__).with_name('description-render-example.html').read_text())
print('Synthetic inventory, static extraction, and read-only checks passed')
