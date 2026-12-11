"""Probe whether the 003 migration's cycle trigger actually blocks a cycle.

The review claims the recursive CTE prunes the closing edge before it can be
detected, so a direct SQL UPDATE leaves A<->B in place. This probe answers that
with a real transaction that is always rolled back.
"""
import os
import uuid

import psycopg

from backend.app.db import url

WS = 'group-a'
AS = 'group-a-assignment'


def main():
    ids = [str(uuid.uuid4()), str(uuid.uuid4())]
    with psycopg.connect(url()) as c:
        c.execute("SET LOCAL lock_timeout = '5s'")
        deadline = '2099-01-01T00:00:00+08:00'
        c.execute(
            'INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline,title) '
            'VALUES(%s,%s,%s,%s,%s,%s)',
            (ids[0], AS, 'li', 3600, deadline, 'probe-A'),
        )
        c.execute(
            'INSERT INTO task(id,assignment_id,person_id,duration_seconds,deadline,title,predecessors) '
            'VALUES(%s,%s,%s,%s,%s,%s,%s)',
            (ids[1], AS, 'li', 3600, deadline, 'probe-B', psycopg.types.json.Jsonb([ids[0]])),
        )
        print(f'inserted A={ids[0]} B={ids[1]} (B depends on A)')

        # Now close the loop with a direct SQL update, bypassing the API layer.
        try:
            c.execute(
                "UPDATE task SET predecessors=%s::jsonb WHERE id=%s",
                (psycopg.types.json.Jsonb([ids[1]]), ids[0]),
            )
            c.execute("SELECT 1")  # force any deferred work
            print('RESULT: UPDATE SUCCEEDED -> cycle A<->B was NOT blocked by the database')
            blocked = False
        except psycopg.Error as exc:
            print(f'RESULT: UPDATE BLOCKED by database -> {type(exc).__name__}: {str(exc).splitlines()[0]}')
            blocked = True

        c.rollback()

    print(f'\ncycle_blocked_by_database = {blocked}')
    return 0 if blocked else 1


if __name__ == '__main__':
    raise SystemExit(main())
