"""Check an existing planning database upgrading to the integrated schema."""
import argparse
import json
import os
import subprocess
import uuid
from datetime import datetime,timezone
from pathlib import Path
import psycopg
from psycopg import sql
from backend.app.db import migrate,transaction
from backend.app.planning.contracts import PlanningRequest
from backend.app.planning import service
from backend.app.planning.worker import compute
from backend.app.contracts import Confirm
from backend.app.plans import confirm
from scripts.seed_demo import seed

PLANNING_BASE = ['001_foundation.sql', '002_snapshot_guards.sql', '004_planning.sql']


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--collab-ref',help='Replay the historical schema-only check at this commit')
    parser.add_argument('--output',default='evidence/agent/merged-handoff.json')
    args=parser.parse_args()
    ref = args.collab_ref
    if ref:
        ref=subprocess.check_output(['git','rev-parse','--verify',ref+'^{commit}'],text=True).strip()
        remote_files=subprocess.check_output(['git','ls-tree','--name-only',ref,'backend/migrations/'],text=True).splitlines()
        migrations=['backend/migrations/003_collaboration.sql']
        if 'backend/migrations/004_fix_cycle_guard.sql' in remote_files:
            migrations.append('backend/migrations/004_fix_cycle_guard.sql')
    base=os.environ['STUDYFLOW_TEST_DATABASE_URL']
    schema='sf_handoff_'+uuid.uuid4().hex
    previous=os.environ.get('STUDYFLOW_DATABASE_URL')
    with psycopg.connect(base,autocommit=True) as c:
        c.execute('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public')
        c.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))
    os.environ['STUDYFLOW_DATABASE_URL']=psycopg.conninfo.make_conninfo(base,options=f'-c search_path={schema},public')
    try:
        # Recreate the pre-merge installation. A normal migrate() already includes
        # collaboration now, so replaying its SQL afterwards would create duplicates.
        folder = Path('backend/migrations')
        with transaction() as c:
            c.execute('CREATE TABLE schema_migration(name text PRIMARY KEY)')
            for name in PLANNING_BASE:
                c.execute((folder / name).read_text(encoding='utf-8'))
                c.execute('INSERT INTO schema_migration VALUES (%s)', (name,))
        seed('Isolated-contract-check-only')
        applied = []
        if ref:
            with transaction() as c:
                for migration in migrations:
                    c.execute(subprocess.check_output(['git','show',ref+':'+migration]).decode('utf-8'))
                    applied.append(Path(migration).name)
                    c.execute('INSERT INTO schema_migration VALUES (%s)', (applied[-1],))
                # Exercise historical writers before upgrading the populated schema.
                c.execute("INSERT INTO requirement(id,assignment_id,text,source) VALUES('req','group-a-assignment','test requirement','USER_SUPPLEMENT')")
                c.execute("INSERT INTO task_requirement VALUES('group-a-task','req','group-a-assignment')")
        migrate()
        migrate()  # A second startup must skip both 004 files.
        applied += [p.name for p in sorted(folder.glob('*.sql')) if p.name not in PLANNING_BASE + applied]
        with transaction() as c:
            names = {row['name'] for row in c.execute('SELECT name FROM schema_migration')}
            assert names == set(PLANNING_BASE + applied)
            assert {'004_fix_cycle_guard.sql', '004_planning.sql'} <= names
            if not ref:
                c.execute("INSERT INTO requirement(id,assignment_id,text,source) VALUES('req','group-a-assignment','test requirement','USER_SUPPLEMENT')")
                c.execute("UPDATE task SET requirement_ids=ARRAY['req'] WHERE id='group-a-task'")
            assert c.execute("SELECT requirement_ids FROM task WHERE id='group-a-task'").fetchone()['requirement_ids'] == ['req']
            boundary=c.execute("SELECT boundary FROM proposal WHERE id='group-a-proposal'").fetchone()['boundary']
        def generate(key):
            service.create('yong','group-a','group-a-assignment',PlanningRequest(clientRequestId=key,planningBoundary=boundary,algorithm='LIGHTWEIGHT'))
            run=service.claim();result,diagnostics=compute(run)
            return service.finish(run,result,diagnostics=diagnostics)
        blocked=generate('unconfirmed')
        assert blocked['outcome']['kind']=='NEEDS_INPUT' and not blocked['proposalId']
        with transaction() as c:
            c.execute("UPDATE requirement SET confirmed=true,confirmed_by='yong',confirmed_at=clock_timestamp() WHERE id='req'")
            c.execute("UPDATE assignment SET input_version=input_version+1 WHERE id='group-a-assignment'")
        generated=generate('confirmed')
        assert generated['outcome']['kind']=='FEASIBLE'
        p=service.proposals('li','group-a','group-a-assignment',generated['proposalId'])
        receipt=confirm('yong','group-a','group-a-assignment','handoff-confirm',Confirm(proposalId=p['proposalId'],expectedBasisToken=p['basisToken'],expectedBasePlanRevisionId=None))
        output={'executedAt':datetime.now(timezone.utc).isoformat(),'collaborationRef':ref,
                'scope':'Schema and service contract only, not approval of collaboration API permissions or UI.',
                'migrationOrder':PLANNING_BASE + applied,
                'unconfirmed':blocked,'generated':generated,'proposal':p,'receipt':receipt}
        Path(args.output).write_text(json.dumps(output,default=str,ensure_ascii=False,indent=2),encoding='utf-8')
        print('PASS: collaboration schema '+(ref[:7] if ref else 'upgrade')+'; unconfirmed blocked; confirmed generates; original UC-08 applies')
    finally:
        if previous is None:os.environ.pop('STUDYFLOW_DATABASE_URL',None)
        else:os.environ['STUDYFLOW_DATABASE_URL']=previous
        with psycopg.connect(base,autocommit=True) as c:c.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))


if __name__=='__main__':main()
