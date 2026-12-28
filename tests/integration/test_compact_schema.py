"""Upgrade a populated pre-008 schema, independently of the new application's writers."""
import os
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg import sql
import pytest

from backend.app.db import migrate, transaction
from backend.app.plans import confirm, deliver_once
from backend.app.contracts import Confirm
from scripts.seed_demo import seed


STORAGE = {'person', 'session', 'workspace', 'workspace_member', 'assignment', 'task',
           'evidence', 'plan', 'plan_slot', 'schema_migration'}


@pytest.fixture
def legacy(monkeypatch):
    base = os.environ.get('STUDYFLOW_TEST_DATABASE_URL')
    if not base:
        pytest.skip('Requires STUDYFLOW_TEST_DATABASE_URL')
    name = 'sf_upgrade_' + uuid4().hex
    with psycopg.connect(base, autocommit=True) as admin:
        admin.execute('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public')
        admin.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(name)))
        try:
            monkeypatch.setenv('STUDYFLOW_DATABASE_URL', psycopg.conninfo.make_conninfo(
                base, options=f'-c search_path={name},public'))
            with transaction() as c:
                c.execute('CREATE TABLE schema_migration(name text PRIMARY KEY)')
                migrations = Path(__file__).resolve().parents[2] / 'backend' / 'migrations'
                for f in sorted(migrations.glob('*.sql')):
                    if f.name < '008':
                        c.execute(f.read_text(encoding='utf8'))
                        c.execute('INSERT INTO schema_migration VALUES(%s)', (f.name,))
            seed('Only-for-isolated-tests-2026')
            with transaction() as c:
                c.execute("""
                    INSERT INTO session VALUES('session','li','csrf',now()+interval '1 hour');
                    INSERT INTO account_recovery VALUES ('li','recovery');
                    INSERT INTO person VALUES('guest','guest','disabled');
                    INSERT INTO calendar(person_id) VALUES('guest');
                    INSERT INTO workspace_invitation VALUES
                      ('invite','group-a','group-a-assignment','yong','guest',now());
                    INSERT INTO requirement(id,assignment_id,text,source,confirmed,confirmed_by,confirmed_at)
                      VALUES('r','group-a-assignment','图表','USER_SUPPLEMENT',true,'yong',now());
                    INSERT INTO task_requirement VALUES ('group-a-task','r','group-a-assignment');
                    INSERT INTO evidence(id,assignment_id,url,kind,created_by,verified_by,verified_at)
                      VALUES('e','group-a-assignment','/file','FILE','li','yong',now());
                    INSERT INTO evidence_task VALUES('e','group-a-task','group-a-assignment');
                    INSERT INTO evidence_requirement VALUES('e','r','group-a-assignment');
                    INSERT INTO evidence_file VALUES('e','图表.bin',decode('00feff','hex'));
                    INSERT INTO work_event(assignment_id,actor_id,task_id,action,reason)
                      VALUES('group-a-assignment','yong','group-a-task','REOPEN','修订图表');
                    INSERT INTO planning_run(id,actor_id,workspace_id,assignment_id,client_request_id,
                        request,basis,basis_token,status,deadline_at,outcome,proposal_id)
                      SELECT 'run','yong','group-a',assignment_id,'key','{}','{}',basis_token,
                             'COMPLETED',now(),jsonb_build_object('kind','FEASIBLE','candidateBlocks',blocks),id
                        FROM proposal WHERE id='group-a-proposal';
                    INSERT INTO planning_ai_daily VALUES(current_date,'CNY',0.4);
                    INSERT INTO planning_ai_call(run_id,day,reserved,status) VALUES('run',current_date,0.4,'UNKNOWN');
                    INSERT INTO revision(id,assignment_id,number,proposal_id,confirmed_by,summary)
                      VALUES('rev','group-a-assignment',1,'group-a-proposal','yong','{}');
                    UPDATE proposal SET status='APPLIED' WHERE id='group-a-proposal';
                    UPDATE assignment SET current_revision_id='rev' WHERE id='group-a-assignment';
                    INSERT INTO plan_slot SELECT 'slot','rev','group-a-task','li',
                      (blocks->0->>'startAt')::timestamptz,(blocks->0->>'endAt')::timestamptz
                      FROM proposal WHERE id='group-a-proposal';
                    INSERT INTO reservation SELECT id,'group-a-assignment',person_id,start_at,end_at FROM plan_slot;
                    INSERT INTO confirmation VALUES('yong','group-a','group-a-assignment','retry',
                      '{"proposalId":"group-a-proposal","expectedBasisToken":"demo-basis","expectedBasePlanRevisionId":null}',
                      '{"revisionId":"rev"}');
                    INSERT INTO outbox VALUES('msg','rev','["li"]',now());
                    INSERT INTO notification VALUES('msg','li','rev',now());
                """)
            yield
        finally:
            admin.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(name)))


def tables(c):
    return {r['tablename'] for r in c.execute('SELECT tablename FROM pg_tables WHERE schemaname=current_schema()')}


def test_migrate_all_legacy_records(legacy):
    with transaction() as c:
        original = tables(c) - {'schema_migration'}
        assert len(original) == 26
        records = {name: c.execute(sql.SQL('SELECT * FROM {}').format(sql.Identifier(name))).fetchall()
                   for name in original}
        assert all(records.values())
    migrate()
    migrate()
    with transaction() as c:
        assert tables(c) == STORAGE
        for name, rows in records.items():
            if name == 'account_recovery':
                query = 'SELECT id AS person_id,recovery_hash AS code_hash FROM person WHERE recovery_hash IS NOT NULL'
            elif name == 'evidence_file':
                query = 'SELECT id AS evidence_id,filename,content FROM evidence WHERE content IS NOT NULL'
            else:
                query = sql.SQL('SELECT {} FROM {}').format(
                    sql.SQL(',').join(map(sql.Identifier, rows[0])), sql.Identifier(name))
            found = c.execute(query).fetchall()
            assert len(found) == len(rows) and all(r in found for r in rows), name
        assert not c.execute("SELECT FROM membership WHERE person_id='guest'").fetchone()
        c.execute("""INSERT INTO work_event(assignment_id,actor_id,action)
                     VALUES('group-a-assignment','li','UPDATE')""")
        assert c.execute('SELECT max(id) AS id FROM work_event').fetchone()['id'] == 2
    retry = Confirm(proposalId='group-a-proposal', expectedBasisToken='demo-basis',
                    expectedBasePlanRevisionId=None)
    assert confirm('yong','group-a','group-a-assignment','retry',retry) == {'revisionId':'rev'}
    assert deliver_once() == 0
    with transaction() as c:
        c.execute("UPDATE outbox SET delivered_at=NULL")
        assert c.execute('SELECT * FROM notification').fetchall() == records['notification']
    assert deliver_once() == 1
    with transaction() as c:
        assert c.execute('SELECT * FROM notification').fetchall() == records['notification']


def test_upgrade_is_atomic_on_inconsistent_ledger(legacy):
    with transaction() as c:
        c.execute('UPDATE planning_ai_daily SET charged=99')
    with pytest.raises(psycopg.errors.RaiseException, match='Legacy planning'):
        migrate()
    with transaction() as c:
        assert len(tables(c)) == 27
        assert c.execute("SELECT content FROM evidence_file WHERE evidence_id='e'").fetchone()['content'] == bytes.fromhex('00feff')
        assert c.execute('SELECT count(*) AS n FROM reservation').fetchone()['n'] == 1
        assert not c.execute("SELECT FROM schema_migration WHERE name >= '008'").fetchone()


def test_data_scope_and_history(database):
    with transaction() as c:
        assert tables(c) == STORAGE
        c.execute("""INSERT INTO requirement(id,assignment_id,text,source)
                     VALUES('private','group-b-assignment','Report','USER_SUPPLEMENT')""")
        with pytest.raises(psycopg.errors.ForeignKeyViolation), c.transaction():
            c.execute("UPDATE task SET requirement_ids=ARRAY['private'] WHERE id='group-a-task'")
        with pytest.raises(psycopg.errors.ForeignKeyViolation), c.transaction():
            c.execute("""INSERT INTO evidence(id,assignment_id,url,created_by,task_ids)
                         VALUES('e','group-a-assignment','/example','li',ARRAY['group-b-task'])""")


def test_queued_replan_survives_upgrade(legacy):
    from backend.app.planning import service
    from backend.app.planning.contracts import PlanningRequest
    from backend.app.planning.worker import compute

    scope = ('yong', 'group-a', 'group-a-assignment')
    with transaction() as c:
        boundary = c.execute("SELECT boundary FROM proposal WHERE id='group-a-proposal'").fetchone()['boundary']
        c.execute("UPDATE task SET duration_seconds=7200 WHERE id='group-a-task'")
        c.execute("UPDATE assignment SET input_version=input_version+1 WHERE id='group-a-assignment'")
    request = PlanningRequest(clientRequestId='in-flight', planningBoundary=boundary,
                              algorithm='LIGHTWEIGHT', operation='REPLAN', basePlanRevisionId='rev')
    queued = service.create(*scope, request)
    migrate()
    assert service.create(*scope, request)['runId'] == queued['runId']
    run = service.claim()
    assert run['id'] == queued['runId']
    result, diagnostics = compute(run)
    finished = service.finish(run, result, diagnostics=diagnostics)
    assert finished['outcome']['kind'] == 'FEASIBLE'
    draft = service.proposals(*scope, finished['proposalId'])
    with transaction() as c:
        assert c.execute("SELECT slot_id FROM reservation").fetchall() == [{'slot_id': 'slot'}]
    command = Confirm(proposalId=draft['proposalId'], expectedBasisToken=draft['basisToken'],
                      expectedBasePlanRevisionId='rev')
    receipt = confirm(*scope, 'new-key', command)
    assert receipt['revisionNumber'] == 2
    assert confirm(*scope, 'new-key', command) == receipt
    assert deliver_once() == 1 and deliver_once() == 0
    with transaction() as c:
        assert c.execute("SELECT revision_id,active FROM plan_slot ORDER BY active").fetchall() == [
            {'revision_id': 'rev', 'active': False}, {'revision_id': receipt['revisionId'], 'active': True}]
        assert c.execute("SELECT count(*) AS n FROM notification").fetchone()['n'] == 4
