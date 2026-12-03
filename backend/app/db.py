import os
from pathlib import Path
from contextlib import contextmanager
import psycopg
from psycopg.rows import dict_row

def url():
    value=os.environ.get('STUDYFLOW_DATABASE_URL')
    if not value: raise RuntimeError('Set STUDYFLOW_DATABASE_URL; see backend/README.md')
    return value

@contextmanager
def transaction():
    with psycopg.connect(url(), row_factory=dict_row, connect_timeout=5) as c:
        c.execute("SET LOCAL lock_timeout = '5s'")
        c.execute("SET LOCAL statement_timeout = '10s'")
        yield c

def migrate():
    with transaction() as c:
        c.execute('SELECT pg_advisory_xact_lock(2482016)')
        c.execute('CREATE TABLE IF NOT EXISTS schema_migration(name text PRIMARY KEY)')
        for p in sorted((Path(__file__).parents[1]/'migrations').glob('*.sql')):
            if not c.execute('SELECT 1 FROM schema_migration WHERE name=%s',(p.name,)).fetchone():
                c.execute(p.read_text(encoding='utf-8'))
                c.execute('INSERT INTO schema_migration VALUES(%s)',(p.name,))
if __name__=='__main__': migrate()
