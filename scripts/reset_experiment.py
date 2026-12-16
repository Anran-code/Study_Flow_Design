"""Clear one experiment participant's availability between runs.

WHY
    Participant 2 must not see participant 1's time data. Clearing only the
    calendar keeps the accounts themselves so you do not have to re-create them.

SAFETY
    - Only touches calendars of accounts in the `experiment` workspace.
    - Requires --yes.
    - Refuses to run against the test database.

Usage:
    python -m scripts.reset_experiment --yes            # clear ALL experiment accounts
    python -m scripts.reset_experiment --yes --login exp01
"""
import argparse
import sys

import psycopg
from psycopg.types.json import Jsonb

from backend.app.db import url

EXPERIMENT_WORKSPACE = 'experiment'


def main(argv):
    parser = argparse.ArgumentParser(description='Clear experiment participant availability.')
    parser.add_argument('--yes', action='store_true', help='required confirmation flag')
    parser.add_argument('--login', default=None, help='clear only this login; omit to clear all')
    args = parser.parse_args(argv)

    if not args.yes:
        print('Refusing to clear without --yes.')
        return 2

    with psycopg.connect(url()) as c:
        dbname = c.execute('SELECT current_database()').fetchone()[0]
        if dbname.endswith('_test'):
            print(f'Refusing to clear experiment data in {dbname!r}.')
            return 2

        accounts = [
            r[0]
            for r in c.execute(
                'SELECT person_id FROM membership WHERE workspace_id=%s ORDER BY person_id',
                (EXPERIMENT_WORKSPACE,),
            )
        ]
        if not accounts:
            print('No experiment accounts found. Run seed_experiment_accounts first.')
            return 1

        if args.login:
            if args.login not in accounts:
                print(f'{args.login!r} is not an experiment account. Known: {", ".join(accounts)}')
                return 1
            targets = [args.login]
        else:
            targets = accounts

        for login in targets:
            c.execute(
                'UPDATE calendar SET version=version+1, windows=%s, coverage=%s WHERE person_id=%s',
                (Jsonb([]), Jsonb([]), login),
            )
        c.commit()

    print(f'Cleared availability for: {", ".join(targets)}')
    print('These accounts are ready for the next participant.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
