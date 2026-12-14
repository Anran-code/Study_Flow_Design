"""Compute the V2-U01 statistics from the recorder's CSV export.

Reads the final cumulative export and reports every figure the evidence plan
asks for, including the figures that would look better if failures were dropped.

Usage:
    python -m scripts.analyse_u01
    python -m scripts.analyse_u01 --csv evidence/usability/u01-data/U01_records_06.csv
"""
import argparse
import csv
import statistics
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CSV = ROOT / 'evidence' / 'usability' / 'u01-data' / 'U01_records_06.csv'

TARGETS = {
    'participants': 6,
    'both_correct': 5,
    'reduction_pct': 30.0,
    'fix_seconds': 30.0,
}


def load(path):
    with path.open(encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    out = []
    for r in rows:
        out.append(
            {
                'participant': r['participantId'].strip(),
                'order': r['order'].strip(),
                'phase': r['phase'].strip(),
                'duration': float(r['durationSeconds']),
                'correct': r['correct'].strip().lower() == 'true',
                'wrongDays': int(r['wrongDayCount'] or 0),
                'completed': r['completed'].strip().lower() == 'true',
                'fix': float(r['singleDayFixSeconds']) if r['singleDayFixSeconds'].strip() else None,
            }
        )
    return out


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument('--csv', default=str(DEFAULT_CSV))
    args = ap.parse_args(argv)

    path = Path(args.csv)
    if not path.exists():
        print(f'找不到文件: {path}')
        return 2

    rows = load(path)
    by_participant = defaultdict(dict)
    for r in rows:
        by_participant[r['participant']][r['phase']] = r

    participants = sorted(by_participant)
    print(f'\n数据来源: {path.name}')
    print(f'记录行数: {len(rows)}   参与者: {len(participants)}\n')

    print('=' * 74)
    print(f"{'编号':<6}{'顺序':<7}{'逐日(s)':<10}{'批量(s)':<10}{'降幅':<10}{'逐日正确':<10}{'批量正确'}")
    print('-' * 74)

    pairs = []
    for p in participants:
        a = by_participant[p].get('A')
        b = by_participant[p].get('B')
        a_dur = a['duration'] if a else None
        b_dur = b['duration'] if b else None
        order = (a or b)['order'] if (a or b) else '?'

        reduction = None
        if a_dur and b_dur and a_dur > 0:
            reduction = (a_dur - b_dur) / a_dur * 100
            pairs.append(
                {
                    'participant': p,
                    'reduction': reduction,
                    'bothCorrect': bool(a['correct'] and b['correct']),
                }
            )

        print(
            f"{p:<6}{order:<7}"
            f"{(f'{a_dur:.1f}' if a_dur is not None else '-'):<10}"
            f"{(f'{b_dur:.1f}' if b_dur is not None else '-'):<10}"
            f"{(f'{reduction:.1f}%' if reduction is not None else '-'):<10}"
            f"{('是' if a and a['correct'] else '否'):<10}"
            f"{'是' if b and b['correct'] else '否'}"
        )

    print('=' * 74)

    both_correct = [p for p in pairs if p['bothCorrect']]
    ok_reductions = [p['reduction'] for p in both_correct]
    all_reductions = [p['reduction'] for p in pairs]

    correct_a = sum(1 for p in participants if by_participant[p].get('A') and by_participant[p]['A']['correct'])
    correct_b = sum(1 for p in participants if by_participant[p].get('B') and by_participant[p]['B']['correct'])

    fixes = [r['fix'] for r in rows if r['fix'] is not None]

    def med(v):
        return statistics.median(v) if v else None

    print('\n达标判断')
    print('-' * 74)
    checks = [
        ('参与者总数', len(participants), f'≥{TARGETS["participants"]}', len(participants) >= TARGETS['participants']),
        ('两轮都正确完成', len(both_correct), f'≥{TARGETS["both_correct"]}', len(both_correct) >= TARGETS['both_correct']),
        (
            '成功配对降幅中位数',
            f'{med(ok_reductions):.1f}%' if ok_reductions else '—',
            f'≥{TARGETS["reduction_pct"]}%',
            bool(ok_reductions) and med(ok_reductions) >= TARGETS['reduction_pct'],
        ),
        (
            '全体配对降幅中位数',
            f'{med(all_reductions):.1f}%' if all_reductions else '—',
            '仅披露',
            None,
        ),
        ('逐日(A)正确人数', correct_a, '', None),
        ('批量(B)正确人数', correct_b, '不低于 A', correct_b >= correct_a),
        (
            '单日修正中位数',
            f'{med(fixes):.1f} 秒' if fixes else '—',
            f'≤{TARGETS["fix_seconds"]:.0f} 秒',
            bool(fixes) and med(fixes) <= TARGETS['fix_seconds'],
        ),
    ]

    for name, value, target, ok in checks:
        mark = '' if ok is None else ('  [达标]' if ok else '  [未达标]')
        print(f'  {name:<20}{str(value):<14}{target:<10}{mark}')

    print('-' * 74)

    # Individual reductions, for the report appendix.
    print('\n配对降幅明细')
    for p in pairs:
        flag = '' if p['bothCorrect'] else '   （未两轮全对，不计入达标统计）'
        print(f"  {p['participant']}: {p['reduction']:.1f}%{flag}")

    print('\n单日修正耗时明细')
    for r in rows:
        if r['fix'] is not None:
            print(f"  {r['participant']} ({r['phase']}): {r['fix']} 秒")

    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
