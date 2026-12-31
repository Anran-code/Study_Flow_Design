"""Bounded local ranking of feasible schedules. Never pass people's scores to the model."""
from collections import defaultdict
from fractions import Fraction
from time import monotonic

from .rules import seconds, stamp, subtract, validate_candidate


def anchors(choices, duration):
    """Include both edges of preferred windows and both sides of an avoided interval."""
    points = set()
    for choice in choices:
        a, z = seconds(choice['startAt']), seconds(choice['endAt'])
        points.update((a, z - duration, a - duration, z))
    return points


def active_windows(basis, pid):
    pref = basis.get('memberPreferences', {}).get(pid, {})
    if not pref.get('windows'):
        return []
    now = seconds(basis['now'])
    return [w for w in pref['windows'] if seconds(w['endAt']) > now]


def rules_for(basis):
    if not basis.get('memberPreferences'):
        return {}
    active = {t['person_id'] for t in basis['tasks'] if t['state'] == 'TODO'}
    return {pid: [(seconds(w['startAt']), seconds(w['endAt']), w['kind'],
                   2 if w['priority'] == 'IMPORTANT' else 1) for w in items]
            for pid in sorted(active) if (items := active_windows(basis, pid))}


def rates(rules, spans, missed=None):
    """Count each personal rule once, regardless of how many tasks that person has."""
    result = {}
    for pid, items in rules.items():
        intervals = spans.get(pid, ())
        if not intervals:
            continue
        score = 0
        for a, z, kind, weight in items:
            if kind == 'PREFER':
                met = any(a <= start and end <= z for start, end in intervals)
            else:
                met = all(end <= a or z <= start for start, end in intervals)
            if met:
                score += weight
            elif missed is not None:
                missed.add(kind)
        result[pid] = Fraction(score, sum(item[3] for item in items))
    return result


def satisfaction(basis, blocks, missed=None):
    rules = rules_for(basis)
    if not rules:
        return {}
    todo = {t['id'] for t in basis['tasks'] if t['state'] == 'TODO'}
    spans = defaultdict(list)
    for b in blocks:
        if b['taskId'] in todo:
            spans[b['personId']].append((seconds(b['startAt']), seconds(b['endAt'])))
    return rates(rules, spans, missed)


def refine(basis, prepared, seed, deadline):
    """Keep the feasible seed on timeout. Compare complete plans, not individual slots."""
    rules = rules_for(basis)
    if not rules or monotonic() >= deadline:
        return seed
    tasks, order, fixed, windows, _, _, lower, upper = prepared
    movable = [tid for tid in order if tid not in fixed]
    if not movable:
        return seed
    deadline = min(deadline, monotonic() + 0.25)
    old = {b['taskId']: seconds(b['startAt']) for b in basis.get('oldBlocks', [])}
    initial = {b['taskId']: seconds(b['startAt']) for b in seed}
    durations = {tid: t['duration_seconds'] for tid, t in tasks.items()}
    people = {tid: t['person_id'] for tid, t in tasks.items()}
    # Propagate requested handoff times backwards so an unscored predecessor
    # can finish exactly at a successor's preferred start.
    points = {tid: anchors(active_windows(basis, people[tid]), durations[tid]) | {initial[tid]}
              for tid in movable}
    latest = {}
    for tid in reversed(order):
        for pred in tasks[tid]['predecessors']:
            if pred not in points:
                continue
            if tid in fixed:
                latest[pred] = min(latest.get(pred, upper), initial[tid])
            elif len(points[pred]) < 256:
                points[pred].update(s - durations[pred] for s in sorted(points[tid])[:128])

    def rank(plan):
        grouped = defaultdict(list)
        for tid, start in plan.items():
            if tasks[tid]['state'] == 'TODO':
                grouped[people[tid]].append((start, start + durations[tid]))
        scores = rates(rules, grouped).values()
        moved = sum(tid in old and start != old[tid] for tid, start in plan.items())
        return (min(scores, default=0), sum(scores) / max(1, len(scores)), -moved,
                -sum(start != initial[tid] for tid, start in plan.items()), -sum(plan.values()))

    # Keep a small set of alternatives at every step. Never report a proof of
    # infeasibility from this heuristic, and never move fixed or historical work.
    plans = [{tid: initial[tid] for tid in fixed}]
    for tid in movable:
        duration, pid = durations[tid], people[tid]
        next_plans = []
        for plan in plans:
            busy = [(s, s + durations[k]) for k, s in plan.items()
                    if people[k] == pid and tasks[k]['state'] != 'DONE']
            first = max([lower] + [plan[p] + durations[p] for p in tasks[tid]['predecessors']])
            for a, z in subtract(windows[tid], busy):
                a = max(a, first)
                last = min(z, latest.get(tid, upper)) - duration
                if a > last:
                    continue
                starts = {a, last, *points[tid]}
                if tid in old:
                    starts.add(old[tid])
                for s in sorted(starts):
                    if monotonic() >= deadline:
                        return seed
                    if a <= s <= last:
                        candidate = {**plan, tid: s}
                        next_plans.append((rank(candidate), candidate))
                if len(next_plans) > 512:
                    next_plans = sorted(next_plans, key=lambda x: x[0], reverse=True)[:24]
        if not next_plans:
            return seed
        plans = [p for _, p in sorted(next_plans, key=lambda x: x[0], reverse=True)[:24]]
    best = plans[0]
    if rank(best) <= rank(initial):
        return seed
    updated = [dict(b, startAt=stamp(best[b['taskId']]),
                    endAt=stamp(best[b['taskId']] + durations[b['taskId']]))
               if b['taskId'] not in fixed else b for b in seed]
    return seed if validate_candidate(basis, updated) else updated
