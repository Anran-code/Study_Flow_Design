"""One isolated planning run. Real DeepSeek traffic requires an explicit --live."""
import argparse
from contextlib import contextmanager
from getpass import getpass
import json
import os
from pathlib import Path
import secrets
import sys
from uuid import uuid4

import psycopg
from fastapi.testclient import TestClient
from psycopg import sql

from backend.app.db import migrate
from backend.app.main import app
from backend.app.planning.worker import once
from scripts.seed_demo import seed


@contextmanager
def isolated_database():
    base = os.environ['STUDYFLOW_TEST_DATABASE_URL']
    schema = 'sf_deepseek_' + uuid4().hex
    with psycopg.connect(base, autocommit=True) as conn:
        conn.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))
        try:
            os.environ['STUDYFLOW_DATABASE_URL'] = psycopg.conninfo.make_conninfo(
                base, options=f'-c search_path={schema},public')
            os.environ['STUDYFLOW_SECURE_COOKIES'] = 'false'
            migrate()
            yield
        finally:
            conn.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))


def check(client, password):
    root = '/api/workspaces/group-a/assignments/group-a-assignment'
    login = client.post('/api/auth/login', json={'login': 'yong', 'password': password})
    login.raise_for_status()
    client.headers['X-CSRF-Token'] = login.json()['csrfToken']
    demo = client.get(root + '/plan-proposals/group-a-proposal').json()
    first = client.post(root + '/plan-confirmations', headers={'Idempotency-Key': str(uuid4())}, json={
        'proposalId': demo['proposalId'], 'expectedBasisToken': demo['basisToken'],
        'expectedBasePlanRevisionId': None,
    })
    first.raise_for_status()
    base = first.json()['revisionId']
    body = {
        'operation': 'REPLAN', 'basePlanRevisionId': base, 'clientRequestId': str(uuid4()),
        'planningBoundary': demo['planningBoundary'], 'algorithm': 'LIGHTWEIGHT',
        'assistantEnabled': True, 'intentText': '请优先尽早完成，原时间可以调整。',
    }
    accepted = client.post(root + '/planning-runs', json=body)
    accepted.raise_for_status()
    once()
    response = client.get(root + '/planning-runs/' + accepted.json()['runId'])
    response.raise_for_status()
    result = response.json()
    replay = client.post(root + '/planning-runs', json=body)
    replay.raise_for_status()
    history = client.get(root + '/plans').json()
    diag = result.get('diagnostics') or {}
    model = diag.get('model') or {}
    return {
        'runStatus': result['status'], 'outcome': (result.get('outcome') or {}).get('kind'),
        'modelStatus': model.get('status'), 'reason': model.get('reasonCode'),
        'preference': diag.get('preference'), 'calls': model.get('calls'),
        'model': model.get('model'), 'elapsedSeconds': model.get('elapsedSeconds'),
        'inputTokens': model.get('inputTokens'), 'outputTokens': model.get('outputTokens'),
        'estimatedCostCNY': model.get('cost'), 'draftCreated': bool(result.get('proposalId')),
        'replayMatched': replay.json()['runId'] == result['runId'] and
                         replay.json()['proposalId'] == result['proposalId'],
        'originalPlanIntact': history['currentRevisionId'] == base and len(history['revisions']) == 1,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Allow one real model request with synthetic data')
    live = parser.parse_args().live
    if not os.getenv('STUDYFLOW_TEST_DATABASE_URL'):
        sys.exit('Please configure STUDYFLOW_TEST_DATABASE_URL first.')
    os.environ['STUDYFLOW_AI_PROVIDER'] = 'deepseek'
    os.environ['STUDYFLOW_AI_ENABLED'] = 'true'
    if not live:
        os.environ.pop('DEEPSEEK_API_KEY', None)
    elif not os.getenv('DEEPSEEK_API_KEY', '').strip():
        if not sys.stdin.isatty():
            sys.exit('Run in an interactive terminal to enter the key securely.')
        key = getpass('DeepSeek API key (hidden, one test request): ').strip()
        if not key:
            sys.exit('No key entered. No model request sent.')
        os.environ['DEEPSEEK_API_KEY'] = key

    password = secrets.token_urlsafe(24)
    with isolated_database():
        seed(password)
        with TestClient(app) as client:
            report = check(client, password)
    report['mode'] = 'live' if live else 'offline'
    ok = (report['outcome'] == 'FEASIBLE' and report['draftCreated'] and
          report['originalPlanIntact'] and report['replayMatched'])
    if live:
        ok = ok and report['calls'] == 1 and report['modelStatus'] == 'OK' and report['preference'] == 'EARLY_FINISH'
    else:
        ok = ok and report['calls'] == 0 and report['reason'] == 'CONFIGURATION_MISSING' and report['preference'] == 'KEEP_CURRENT'
    report['passed'] = ok
    path = Path('.data') / ('deepseek-' + report['mode'] + '.json')
    path.parent.mkdir(exist_ok=True)
    summary = json.dumps(report, ensure_ascii=False, indent=2)
    path.write_text(summary + '\n', encoding='utf-8')
    print(summary)
    if not ok:
        sys.exit('Check failed. A working fallback does not count as a successful model connection.')


if __name__ == '__main__':
    main()
