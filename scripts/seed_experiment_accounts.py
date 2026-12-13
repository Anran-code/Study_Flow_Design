"""Create throwaway experiment accounts for the V2-U01 usability test.

WHY
    Each participant needs their own account. If they share one login they
    overwrite each other's availability, and the timing data becomes meaningless.

WHAT IT DOES
    Creates person + calendar + membership rows for accounts like exp01, exp02...
    in a dedicated workspace so experiment data never mixes with the demo data.

SAFETY
    - Only creates accounts; never deletes or modifies existing rows.
    - Refuses to run against the test database.
    - Passwords are generated locally and printed once; they are not committed.

Usage:
    python -m scripts.seed_experiment_accounts --count 6
    python -m scripts.seed_experiment_accounts --count 6 --password ExpTest2026
"""
import argparse
import secrets
import sys

import psycopg

from backend.app.db import url
from backend.app.security import password_hash

EXPERIMENT_WORKSPACE = 'experiment'


def main(argv):
    parser = argparse.ArgumentParser(description='Create V2-U01 experiment accounts.')
    parser.add_argument('--count', type=int, default=6, help='how many accounts (default 6)')
    parser.add_argument('--password', default=None, help='shared password; generated if omitted')
    parser.add_argument('--prefix', default='exp', help='login prefix (default exp)')
    args = parser.parse_args(argv)

    if args.count < 1 or args.count > 40:
        print('--count must be between 1 and 40')
        return 2

    password = args.password or secrets.token_urlsafe(12)
    target = url()

    with psycopg.connect(target) as c:
        dbname = c.execute('SELECT current_database()').fetchone()[0]
        if dbname.endswith('_test'):
            print(f'Refusing to seed experiment accounts into {dbname!r}.')
            return 2

        c.execute("INSERT INTO workspace(id,kind) VALUES(%s,'GROUP') ON CONFLICT DO NOTHING", (EXPERIMENT_WORKSPACE,))
        c.execute(
            'INSERT INTO assignment(id,workspace_id,title) VALUES(%s,%s,%s) ON CONFLICT DO NOTHING',
            (f'{EXPERIMENT_WORKSPACE}-assignment', EXPERIMENT_WORKSPACE, '实验作业'),
        )

        created, skipped = [], []
        for i in range(1, args.count + 1):
            login = f'{args.prefix}{i:02d}'
            exists = c.execute('SELECT 1 FROM person WHERE login=%s', (login,)).fetchone()
            if exists:
                skipped.append(login)
                continue

            c.execute(
                'INSERT INTO person(id,login,password_hash) VALUES(%s,%s,%s)',
                (login, login, password_hash(password)),
            )
            c.execute('INSERT INTO calendar(person_id) VALUES(%s)', (login,))
            c.execute(
                "INSERT INTO membership VALUES(%s,%s,'MEMBER')",
                (EXPERIMENT_WORKSPACE, login),
            )
            created.append(login)

        c.commit()

    print()
    if created:
        print(f'Created {len(created)} experiment account(s): {", ".join(created)}')
        print(f'Shared password: {password}')
        print()
        print('Give each participant ONE login from the list above.')
        print('Do NOT reuse the same login for two people.')
    if skipped:
        print(f'Already existed (unchanged): {", ".join(skipped)}')
    print()
    print('Reset experiment data before each participant:')
    print('  python -m scripts.reset_experiment --yes')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
