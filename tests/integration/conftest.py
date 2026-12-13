import os,uuid
import pytest,psycopg
from psycopg import sql
from backend.app.db import migrate
from scripts.seed_demo import seed

@pytest.fixture
def database(monkeypatch):
    base=os.environ.get('STUDYFLOW_TEST_DATABASE_URL')
    if not base:pytest.skip('Requires explicit STUDYFLOW_TEST_DATABASE_URL pointing to a disposable test database')
    name='sf_test_'+uuid.uuid4().hex
    with psycopg.connect(base,autocommit=True) as c:
        # Shared extension must outlive per-test schemas, including concurrent suites.
        c.execute('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public')
        c.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(name)))
    # Unique schema isolates concurrent/previous runs; no business data reset.
    url=psycopg.conninfo.make_conninfo(base,options=f'-c search_path={name},public')
    monkeypatch.setenv('STUDYFLOW_DATABASE_URL',url)
    monkeypatch.setenv('STUDYFLOW_SECURE_COOKIES','false')
    migrate();seed('Only-for-isolated-tests-2026')
    yield
    with psycopg.connect(base,autocommit=True) as c:c.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(name)))
