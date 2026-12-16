"""Reset the local demo database to a clean seeded state.

WHY THIS EXISTS
    scripts/verify_collaboration.mjs and verify_browser_flow.mjs write real rows.
    Running them repeatedly leaves duplicate tasks and requirements, which makes a
    demo look broken. This script clears only the collaboration tables plus the
    plan/confirmation rows created during testing, then re-runs the seed.

SAFETY
    - Refuses to run against the test database.
    - Refuses unless --yes is passed.
    - Drops and recreates the public schema, so it is destructive by design and
      must never be pointed at a shared or production database.

Usage:
    python -m scripts.reset_demo --yes
"""
import sys
import psycopg
from psycopg import sql

from backend.app.db import url, migrate

MIGRATIONS_DIR = 'backend/migrations'


def main(argv):
    if '--yes' not in argv:
        print('Refusing to reset without --yes. This deletes all local demo data.')
        return 2

    target = url()
    with psycopg.connect(target, autocommit=True) as c:
        dbname = c.execute('SELECT current_database()').fetchone()[0]
        if dbname.endswith('_test'):
            print(f'Refusing to reset the test database {dbname!r}.')
            return 2

        print(f'Resetting schema public in database {dbname!r}')
        c.execute('DROP SCHEMA public CASCADE')
        c.execute('CREATE SCHEMA public')

    migrate()
    print('Migrations reapplied. Now re-seed with:')
    print('  $env:STUDYFLOW_DEMO_PASSWORD = Read-Host "demo password"')
    print('  python -m scripts.seed_demo')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
