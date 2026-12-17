"""Compute the V2-U01 statistics from the recorder's CSV export.

Reads the final cumulative export and reports every figure the evidence plan
asks for, including the figures that would look better if failures were dropped.

Correctness is NOT trusted from the CSV column alone: a round counts as correct
only when it was completed and has zero wrong days. Rows whose stored `correct`
disagrees with that rule are listed as warnings. Internal team members are
reported separately and never mixed into the external-participant targets.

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
                'correct_csv': r['correct'].strip().lower() == 'true',
                'wrongDays': int(r['wrongDayCount'] or 0),
                'completed': r['completed'].strip().lower() == 'true',
                'fix': float(r['singleDayFixSeconds']) if r['singleDayFixSeconds'].strip() else None,
                'internal': (r.get('internal') or '').strip(),
            }
        )
    return out


def validate_rows(rows):
    """Derive correctness; return warnings for contradictory or ambiguous rows."""
    warnings = []
    for r in rows:
        derived = r['completed'] and r['wrongDays'] == 0
        if r['correct_csv'] != derived:
            warnings.append(
                f"{r['participant']} {r['phase']}: CSV correct={r['correct_csv']}, "
                f"completed={r['completed']}, wrongDayCount={r['wrongDays']} -> "
                f"按「已完成且零误填」判定为 {'正确' if derived else '错误'}"
            )
        r['correct'] = derived
        if r['internal'] not in ('', '是', '否'):
            warnings.append(f"{r['participant']} {r['phase']}: internal 字段为 {r['internal']!r}，按外部样本处理")
    return warnings


def med(values):
    return statistics.median(values) if values else None


def collect(pids, by_participant):
    pairs = []
    for p in pids:
        a = by_participant[p].get('A')
        b = by_participant[p].get('B')
        a_dur = a['duration'] if a else None
        b_dur = b['duration'] if b else None
        if a_dur and b_dur and a_dur > 0:
            pairs.append(
                {
                    'participant': p,
                    'reduction': (a_dur - b_dur) / a_dur * 100,
                    'bothCorrect': bool(a['correct'] and b['correct']),
                }
            )
    return pairs


def print_table(pids, by_participant, title):
    print(f'\n{title}')
    print('=' * 82)
    print(f"{'编号':<6}{'顺序':<7}{'逐日(s)':<10}{'批量(s)':<10}{'降幅':<10}{'逐日正确':<10}{'批量正确'}")
    print('-' * 82)
    for p in pids:
        a = by_participant[p].get('A')
        b = by_participant[p].get('B')
        a_dur = a['duration'] if a else None
        b_dur = b['duration'] if b else None
        reduction = (a_dur - b_dur) / a_dur * 100 if a_dur and b_dur and a_dur > 0 else None
        order = (a or b)['order'] if (a or b) else '?'
        print(
            f"{p:<6}{order:<7}"
            f"{(f'{a_dur:.1f}' if a_dur is not None else '-'):<10}"
            f"{(f'{b_dur:.1f}' if b_dur is not None else '-'):<10}"
            f"{(f'{reduction:.1f}%' if reduction is not None else '-'):<10}"
            f"{('是' if a and a['correct'] else '否'):<10}"
            f"{'是' if b and b['correct'] else '否'}"
        )
    print('=' * 82)


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument('--csv', default=str(DEFAULT_CSV))
    args = ap.parse_args(argv)

    path = Path(args.csv)
    if not path.exists():
        print(f'找不到文件: {path}')
        return 2

    rows = load(path)
    warnings = validate_rows(rows)

    by_participant = defaultdict(dict)
    for r in rows:
        by_participant[r['participant']][r['phase']] = r

    participants = sorted(by_participant)
    internal = {p for p in participants if any(x['internal'] == '是' for x in by_participant[p].values())}
    external = [p for p in participants if p not in internal]

    print(f'\n数据来源: {path.name}')
    print(f'记录行数: {len(rows)}   参与者: {len(participants)}（外部 {len(external)} / 本组 {len(internal)}）')

    if warnings:
        print('\n数据一致性警告（按「已完成且零误填」重新判定后）')
        for w in warnings:
            print(f'  ⚠ {w}')
        print('  注意：上述记录没有被静默修正，而是按统一规则重新计算正确性。')
    else:
        print('\n数据一致性：所有行的 correct 字段均与「已完成且零误填」一致。')

    print_table(external, by_participant, '外部样本明细（计入达标判断）')
    if internal:
        print_table(sorted(internal), by_participant, '本组成员样本（单独统计，不计入达标判断）')

    ext_pairs = collect(external, by_participant)
    both_correct = [p for p in ext_pairs if p['bothCorrect']]
    ok_reductions = [p['reduction'] for p in both_correct]
    all_reductions = [p['reduction'] for p in ext_pairs]

    correct_a = sum(1 for p in external if by_participant[p].get('A') and by_participant[p]['A']['correct'])
    correct_b = sum(1 for p in external if by_participant[p].get('B') and by_participant[p]['B']['correct'])

    fixes = [r['fix'] for r in rows if r['participant'] in external and r['fix'] is not None]

    print('\n达标判断（仅外部参与者）')
    print('-' * 74)
    checks = [
        ('参与者总数', len(external), f'≥{TARGETS["participants"]}', len(external) >= TARGETS['participants']),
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

    print('\n配对降幅明细（外部样本）')
    for p in ext_pairs:
        flag = '' if p['bothCorrect'] else '   （未两轮全对，不计入达标统计）'
        print(f"  {p['participant']}: {p['reduction']:.1f}%{flag}")

    print('\n单日修正耗时明细（外部样本）')
    for r in rows:
        if r['participant'] in external and r['fix'] is not None:
            print(f"  {r['participant']} ({r['phase']}): {r['fix']} 秒")

    if internal:
        print('\n本组成员样本（仅披露，不计入达标判断）')
        for p in sorted(internal):
            for phase in ('A', 'B'):
                r = by_participant[p].get(phase)
                if r:
                    print(
                        f"  {p} {phase}: {r['duration']:.1f} 秒, 正确={'是' if r['correct'] else '否'}, "
                        f"完成={'是' if r['completed'] else '否'}"
                    )

    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
