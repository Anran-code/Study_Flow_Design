"""Analyse V2-U02 (failure-state comprehension) records.

Columns expected (one row per participant per scenario):
    participantId, scenarioId, order, q1Answer, q1Correct, q2Answer, q2Correct,
    q3Answer, q3Correct, extraAnswer, extraCorrect, extraScope, overallCorrect,
    wrongUnderstanding, neededHint, elapsedSeconds, note

`overallCorrect` is the operator's final judgement for the scenario's key
questions (Q1+Q2+Q3 all correct, or the pre-registered equivalent).  The
script only counts; it never invents missing answers.

`extraScope` records what the additional answer actually is, per the plan §4:
    formal          - a pre-registered additional question (S3, S4a/S4b, S5);
    ad-hoc          - an exploratory follow-up outside plan §4 (S1, S2);
    not-applicable  - no additional question was planned (S6).
Only `formal` rows enter the additional-question denominator.  The original
`extraAnswer` / `extraCorrect` cells are kept unchanged for audit; non-formal
rows are reported separately and never counted as "correct".

Usage:
    python -m scripts.analyse_u02
    python -m scripts.analyse_u02 --csv evidence/usability/U02_records.csv
"""
import argparse
import csv
import math
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CSV = ROOT / 'evidence' / 'usability' / 'U02_records.csv'

SCENARIOS = ['S1', 'S2', 'S3', 'S4a', 'S4b', 'S5', 'S6']
LABELS = {
    'S1': '输入过期（草案已过期）',
    'S2': '确认时被抢占（时段已被占用）',
    'S3': '候选违规（可修正，不是无解）',
    'S4a': '未找到方案（NOT_FOUND）',
    'S4b': '已证明不可行（INFEASIBLE + 证明）',
    'S5': '确认结果待核实（不确定）',
    'S6': '无权限（普通成员只读）',
}
TARGET_N = 5
PASS_RATIO = 0.8  # 4/5
EXTRA_FORMAL = ('S3', 'S4a', 'S4b', 'S5')
EXTRA_ADHOC = ('S1', 'S2')
EXTRA_NOT_APPLICABLE = ('S6',)
VALID_EXTRA_SCOPES = ('formal', 'ad-hoc', 'not-applicable')


def as_bool(value):
    return str(value).strip().lower() in {'true', '1', 'yes', 'y', '是', '对', '正确', '✓'}


def expected_extra_scope(scenario):
    if scenario in EXTRA_FORMAL:
        return 'formal'
    if scenario in EXTRA_ADHOC:
        return 'ad-hoc'
    return 'not-applicable'


def load(path):
    with path.open(encoding='utf-8-sig', newline='') as f:
        return [dict(r) for r in csv.DictReader(f)]


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument('--csv', default=str(DEFAULT_CSV))
    args = ap.parse_args(argv)
    path = Path(args.csv)
    if not path.exists():
        print(f'找不到文件: {path}')
        print('先用 evidence/usability/U02_records_template.csv 建一份记录表并填数据。')
        return 2

    rows = load(path)
    if not rows:
        print('CSV 没有数据行。')
        return 2

    warnings = []
    by_participant = defaultdict(dict)
    seen = set()
    for i, r in enumerate(rows, start=2):
        p = (r.get('participantId') or '').strip()
        s = (r.get('scenarioId') or '').strip()
        if not p or not s:
            warnings.append(f'第 {i} 行缺 participantId 或 scenarioId，已忽略')
            continue
        if s not in SCENARIOS:
            warnings.append(f'第 {i} 行未知 scenarioId={s!r}，已忽略')
            continue
        if (p, s) in seen:
            warnings.append(f'重复行：{p} {s}（保留首次）')
            continue
        seen.add((p, s))
        r['overallCorrect'] = as_bool(r.get('overallCorrect'))
        r['neededHint'] = as_bool(r.get('neededHint'))
        r['extraScope'] = (r.get('extraScope') or '').strip().lower()
        by_participant[p][s] = r

    has_extra_scope = bool(rows) and 'extraScope' in rows[0]
    if not has_extra_scope:
        warnings.append('CSV 缺少 extraScope 列：附加题不计入任何统计；请按方案 §4 标注 formal / ad-hoc / not-applicable')
    else:
        for p, scenarios in by_participant.items():
            for s, r in scenarios.items():
                scope = r['extraScope']
                if scope not in VALID_EXTRA_SCOPES:
                    warnings.append(f'{p} {s}: extraScope={scope!r} 不在 {VALID_EXTRA_SCOPES} 中，未计入')
                elif scope != expected_extra_scope(s):
                    warnings.append(f'{p} {s}: extraScope={scope!r} 与方案 §4 的适用范围 {expected_extra_scope(s)!r} 不一致（按记录标注统计）')

    participants = sorted(by_participant)
    complete = [p for p in participants if all(s in by_participant[p] for s in SCENARIOS)]
    if len(participants) < TARGET_N:
        warnings.append(f'参与者 {len(participants)} 人，少于目标 {TARGET_N} 人')
    for p in participants:
        missing = [s for s in SCENARIOS if s not in by_participant[p]]
        if missing:
            warnings.append(f'{p} 缺场景: {", ".join(missing)}（该场景不计入此人的分母之外另有说明）')

    print(f'\n数据来源: {path.name}')
    print(f'参与者: {len(participants)} 人（完整覆盖 {len(complete)} 人）   记录行: {len(seen)}')
    if warnings:
        print('\n数据检查提示')
        for w in warnings:
            print(f'  ⚠ {w}')

    print('\n各场景正确人数（百分比按实际有记录的人数计算；门槛 80%，即 4/5）')
    print('-' * 78)
    print(f"{'场景':<5}{'名称':<32}{'正确/有记录':<14}{'比例':<10}{'门槛':<6}{'结果'}")
    print('-' * 78)

    any_below = False
    next_threshold_notes = []
    for s in SCENARIOS:
        present = [by_participant[p][s] for p in participants if s in by_participant[p]]
        n = len(present)
        if n == 0:
            print(f'{s:<5}{LABELS[s]:<32}{"-":<14}{"-":<10}{"-":<6}未记录')
            continue
        ok = sum(1 for r in present if r['overallCorrect'])
        pct = ok / n * 100
        need = max(1, math.ceil(PASS_RATIO * n))
        passed = n >= TARGET_N and ok >= need
        if not passed:
            any_below = True
        mark = 'PASS' if passed else ('待补充人数' if n < TARGET_N else 'BELOW')
        print(f'{s:<5}{LABELS[s]:<32}{f"{ok}/{n}":<14}{pct:5.1f}%     {need:<6}{mark}')
        # also print sub-question counts when columns exist
        sub = []
        for key, name in (('q1Correct', 'Q1是否生效'), ('q2Correct', 'Q2当前版本'), ('q3Correct', 'Q3下一步')):
            vals = [as_bool(r.get(key)) for r in present if r.get(key) not in (None, '')]
            if vals:
                sub.append(f'{name} {sum(vals)}/{len(vals)}')
        # Only the pre-registered additional questions (plan §4: S3, S4a/S4b,
        # S5) enter this denominator.  S1/S2 had exploratory ad-hoc follow-ups
        # and S6 has no additional question; their raw extraAnswer cells are
        # kept in the CSV but are NOT counted as correct answers here.
        formal_rows = [r for r in present if r.get('extraScope') == 'formal']
        if s in EXTRA_FORMAL and formal_rows:
            extra_vals = [as_bool(r.get('extraCorrect')) for r in formal_rows]
            sub.append(f'预设附加题 {sum(extra_vals)}/{len(extra_vals)}')
        if sub:
            print('     ' + ' · '.join(sub))
        hints = sum(1 for r in present if r['neededHint'])
        if hints:
            print(f'     需要提示 {hints}/{n} 人')
        next_threshold_notes.append((s, ok, n, need, passed))

    print('-' * 78)
    if any_below:
        print('结论：有场景未达到 4/5 门槛（或人数不足）——按原结果如实报告，不删样本、不改阈值。')
    else:
        print('结论：所有已记录场景的 Q1–Q3 关键判断达到预注册门槛。请同时看下面的附加题范围和错误理解记录。')

    print('\n附加题适用范围（方案 §4 的预设附加题只有 S3、S4a/S4b、S5）')
    print('-' * 78)
    formal_all = []
    for s in SCENARIOS:
        present = [by_participant[p][s] for p in participants if s in by_participant[p]]
        if not present:
            continue
        scopes = defaultdict(int)
        for r in present:
            scopes[r.get('extraScope') or '未标注'] += 1
        scope_text = '、'.join(f'{k}={v}' for k, v in sorted(scopes.items()))
        if s in EXTRA_FORMAL:
            formal = [r for r in present if r.get('extraScope') == 'formal']
            formal_all.extend(formal)
            ok = sum(1 for r in formal if as_bool(r.get('extraCorrect')))
            print(f'  {s} 预设附加题（formal）：{ok}/{len(formal)} · {scope_text}')
        elif s in EXTRA_ADHOC:
            print(f'  {s} 临时追问（ad-hoc，仅旁注、不进入附加题分子/分母）：{scope_text}')
            for r in present:
                ans = (r.get('extraAnswer') or '').strip()
                if ans and r.get('participantId') == 'p01':
                    print(f'      p01 原话：{ans}')
        elif s in EXTRA_NOT_APPLICABLE:
            print(f'  {s} 未设预设附加题（not-applicable，未提问）：原 extraAnswer/extraCorrect 保留但不计入 · {scope_text}')
    formal_ok = sum(1 for r in formal_all if as_bool(r.get('extraCorrect')))
    print(f'  预设附加题合计（S3、S4a、S4b、S5）：{formal_ok}/{len(formal_all)}')
    print('  说明：S1/S2 的 extra 是方案 §4 之外的临时追问，p01 有原话、p02–p05 仅有“语义同 p01（未逐字记录）”占位；')
    print('        S6 没有附加题，原 extraAnswer（“无”/占位）与 extraCorrect=true 是记录台通用栏的原始值，')
    print('        已标 extraScope=not-applicable，不计入分母、不计为答对。')
    print('  核心三问（Q1/Q2/Q3）的统计不受影响。')

    print('\n错误理解记录（wrongUnderstanding，非空）')
    wrong_count = 0
    for p in participants:
        for s in SCENARIOS:
            r = by_participant[p].get(s)
            if r and (r.get('wrongUnderstanding') or '').strip():
                wrong_count += 1
                print(f'  {p} {s}: {r["wrongUnderstanding"].strip()}')
    if wrong_count == 0:
        print('  （无）')

    print('\n场景顺序分布（order 字段，核对轮的顺序是否已轮换）')
    order_by_scenario = defaultdict(set)
    for p in participants:
        for s in SCENARIOS:
            r = by_participant[p].get(s)
            if r:
                order_by_scenario[s].add((r.get('order') or '').strip())
    for s in SCENARIOS:
        print(f'  {s}: {", ".join(sorted(x or "?" for x in order_by_scenario[s]))}')

    print('\n提示：这是探索性小样本，不能外推总体；S5 若宣称确定成功/确定失败必须记为错误。')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
