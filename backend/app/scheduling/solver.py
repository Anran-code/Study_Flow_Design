"""Bounded greedy scheduling and an explicitly selected CP-SAT comparison path."""
from datetime import timedelta
from time import monotonic
from .preferences import refine, satisfaction
from .rules import (earliest_change, fixed_task_ids, handoff_problem, instant, merge,
                    needs_block, seconds, stamp, subtract, topology, validate_candidate)

# Measured from acceptance, including at most 60 seconds of queueing and computation.
REVIEW_SECONDS = 5 * 60


def block(t, start, fixed=False):
    result = {'taskId': t['id'], 'personId': t['person_id'], 'startAt': stamp(start),
              'endAt': stamp(start + t['duration_seconds'])}
    if fixed:
        result['fixed'] = True
    return result


def diff(basis, blocks):
    old = {b['taskId']: b for b in basis.get('oldBlocks', [])}
    changes = []
    for b in blocks:
        previous = old.pop(b['taskId'], None)
        if previous is None or b['personId'] != previous['personId'] or any(seconds(b[k]) != seconds(previous[k]) for k in ('startAt', 'endAt')):
            changes.append({'taskId': b['taskId'], 'before': previous, 'after': b})
    # Preserve the original change format. Removed tasks have no candidate block.
    summary = {}
    if basis.get('adjustTaskIds'):
        summary['adjustTaskIds'] = sorted(set(basis['adjustTaskIds']))
    missed = set()
    scores = satisfaction(basis, blocks, missed)
    if scores:
        summary['preferenceSummary'] = {'participants': len(scores), 'allMet': not missed}
        if missed:
            summary['preferenceSummary']['unmetKinds'] = sorted(missed)
    return {**summary, 'changes': changes, 'removed': list(old.values()),
            'movedTaskCount': sum(x['before'] is not None for x in changes),
            'totalShiftSeconds': sum(abs(seconds(x['after']['startAt'])-seconds(x['before']['startAt'])) for x in changes if x['before'])}


def prepare(basis):
    # Validate the original graph before removing already satisfied dependencies.
    order, errors = topology(basis['tasks'])
    lower = max(seconds(basis['now']) + REVIEW_SECONDS, seconds(basis['boundary']['startAt']))
    upper = seconds(basis['boundary']['endAt'])
    old = {b['taskId']: b for b in basis.get('oldBlocks', [])}
    now = instant(basis['now'])
    for t in basis['tasks']:
        prior = old.get(t['id'])
        issue = handoff_problem(t, instant(prior['endAt']) if prior else None, now)
        if issue:
            errors.append({'code': issue, 'taskId': t['id']})
    done = {t['id'] for t in basis['tasks'] if t['state'] == 'DONE'}
    tasks = {t['id']: dict(t, predecessors=[p for p in t['predecessors'] if p not in done])
             for t in basis['tasks'] if needs_block(t, old)}
    fixed_ids = fixed_task_ids(basis)
    local = set()
    if basis.get('adjustTaskIds') and not errors:
        affected = set(basis['adjustTaskIds'])
        original = {t['id']: t for t in basis['tasks']}
        if not affected <= original.keys():
            return None, {'kind': 'NEEDS_INPUT', 'reason': 'LOCAL_SCOPE'}
        # Walk the original DAG before completed predecessors are filtered out.
        for tid in order:
            t = original[tid]
            if affected.intersection(t['predecessors']):
                affected.add(t['id'])
        local = {tid for tid, t in tasks.items() if tid not in fixed_ids
                 and (tid not in affected or t['state'] != 'TODO')}
        # A historical block can't be invented, silently dropped or backdated.
        if (old.keys() - tasks.keys() or any(tid not in old or seconds(old[tid]['startAt']) < lower
                                            for tid in local)):
            return None, {'kind': 'NEEDS_INPUT', 'reason': 'LOCAL_SCOPE'}
    order = [tid for tid in order if tid in tasks]
    fixed, windows, optimistic, unknown = {}, {}, {}, []
    if not tasks:
        errors.append({'code': 'NO_TASKS'})
    for tid in basis.get('keepTaskIds', []):
        if tid not in tasks or tid not in old:
            errors.append({'code': 'UNKNOWN_FIXED_TASK', 'taskId': tid})
    for tid, t in tasks.items():
        cal = basis['calendars'].get(t['person_id'])
        # Historical completed tasks survive a member leaving the group.
        if not cal and t['state']=='DONE' and tid in old:
            cal = {'windows': [], 'coverage': []}
        if not cal:
            errors.append({'code': 'INVALID_MEMBER', 'taskId': tid})
            continue
        if tid in local:
            # Freeze only during search. Still check availability and expiry like any TODO.
            fixed[tid] = dict(old[tid])
        elif tid in fixed_ids:
            if tid not in old:
                errors.append({'code': 'MISSING_FIXED_BLOCK', 'taskId': tid})
            else:
                fixed[tid] = dict(old[tid], fixed=True)
        end = min(upper, seconds(t['deadline']))
        if tid not in fixed_ids:
            # Leave room to review an advance without consuming the notice period.
            floor = seconds(earliest_change(basis, t, old.get(tid), now + timedelta(seconds=REVIEW_SECONDS)))
            # This is a personal restriction, not a gap in calendar coverage.
            lower_for_task = max(lower, floor)
        else:
            lower_for_task = lower
        coverage = [(seconds(x['startAt']), seconds(x['endAt'])) for x in cal['coverage']]
        missing = subtract([(lower_for_task, end)] if lower_for_task < end else [], coverage)
        if missing and t['state'] != 'DONE':
            unknown.append({'taskId': tid, 'personId': t['person_id'], 'ranges': [{'startAt': stamp(a), 'endAt': stamp(z)} for a,z in missing]})
        free = [(max(lower_for_task, seconds(w['startAt']), a), min(end, seconds(w['endAt']), z))
                for w in cal['windows'] for a,z in coverage
                if max(lower_for_task, seconds(w['startAt']), a) < min(end, seconds(w['endAt']), z)]
        busy = [(seconds(x['startAt']), seconds(x['endAt'])) for x in basis.get('busy', []) if x['personId'] == t['person_id']]
        windows[tid] = sorted(subtract(merge(free), busy))
        optimistic[tid] = sorted(subtract(merge(free + missing), busy))
    if errors:
        return None, {'kind': 'NEEDS_INPUT', 'reason': 'INPUT_INVALID', 'violations': errors}
    fixed_errors = [v for v in validate_candidate(basis, list(fixed.values()))
                    if v['code'] != 'MISSING_TASKS' and (v['code'] != 'DEPENDENCY_ORDER' or
                    all(p in fixed for p in tasks[v['taskId']]['predecessors']))]
    if fixed_errors:
        reason = 'LOCAL_SCOPE' if any(v.get('taskId') in local for v in fixed_errors) else 'FIXED_CONFLICT'
        return None, {'kind': 'NEEDS_INPUT', 'reason': reason, 'violations': fixed_errors}
    return (tasks, order, fixed, windows, optimistic, unknown, lower, upper), None


def earliest(windows, duration, lower):
    for a, z in sorted(windows):
        a = max(a, lower)
        if a + duration <= z:
            return a
    return None


def bound_proof(data):
    """Relaxed bounds include unknown time as free; failure is a valid proof."""
    tasks, order, fixed, windows, possible, unknown, lower, upper = data
    ends = {}
    for tid in order:
        t = tasks[tid]
        if tid in fixed:
            ends[tid] = seconds(fixed[tid]['endAt'])
            continue
        pred = max([ends[p] for p in t['predecessors']] + [lower])
        a = earliest(possible[tid], t['duration_seconds'], pred)
        if a is None:
            return {'type': 'EARLIEST_COMPLETION_BOUND', 'taskIds': [tid], 'earliestStart': stamp(pred),
                    'durationSeconds': t['duration_seconds'], 'possibleWindows': possible[tid]}
        ends[tid] = a + t['duration_seconds']
    for person in {t['person_id'] for t in tasks.values()}:
        ids = [tid for tid,t in tasks.items() if t['person_id'] == person and tid not in fixed]
        merged = []
        for a,z in sorted(w for tid in ids for w in possible[tid]):
            if merged and a <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(z, merged[-1][1]))
            else:
                merged.append((a,z))
        capacity = sum(z-a for a,z in merged)
        demand = sum(tasks[tid]['duration_seconds'] for tid in ids)
        if demand > capacity:
            return {'type': 'CAPACITY_BOUND', 'personId': person, 'taskIds': ids,
                    'requiredSeconds': demand, 'availableUpperBoundSeconds': capacity, 'shortfallSeconds': demand-capacity}
    return None


def greedy(data, basis, preference, deadline):
    tasks, order, fixed, windows, _, _, lower, _ = data
    previous = {b['taskId']: b for b in basis.get('oldBlocks', [])}
    for preserve, mode in [(preference == 'KEEP_CURRENT', 0), (False, 1), (False, 2)]:
        chosen = dict(fixed)
        pending = set(tasks) - chosen.keys()
        while pending and monotonic() < deadline:
            ready = [tid for tid in pending if all(p in chosen for p in tasks[tid]['predecessors'])]
            if not ready:
                break
            tid = min(ready, key=lambda x: (seconds(tasks[x]['deadline']),
                      (-tasks[x]['duration_seconds'] if mode == 1 else tasks[x]['duration_seconds'] if mode == 2 else 0), x))
            t = tasks[tid]
            busy = [(seconds(b['startAt']), seconds(b['endAt'])) for key,b in chosen.items()
                    if b['personId'] == t['person_id'] and tasks[key]['state'] != 'DONE']
            free = subtract(windows[tid], busy)
            start = max([seconds(chosen[p]['endAt']) for p in t['predecessors']] + [lower])
            keep = previous.get(tid) if preserve else None
            a = None
            if keep and keep['personId'] == t['person_id']:
                x,z = seconds(keep['startAt']), seconds(keep['endAt'])
                if z-x == t['duration_seconds'] and x >= start and any(u <= x and z <= v for u,v in free):
                    a = x
            if a is None:
                a = earliest(free, t['duration_seconds'], start)
            if a is None:
                break
            chosen[tid] = block(t, a)
            pending.remove(tid)
        if not pending:
            candidate = [chosen[tid] for tid in sorted(chosen)]
            if not validate_candidate(basis, candidate):
                return candidate
    return None


def cpsat(data, basis, preference, deadline):
    from ortools.sat.python import cp_model
    tasks, order, fixed, windows, _, _, lower, upper = data
    model = cp_model.CpModel()
    starts, ends, resources = {}, {}, {}
    old = {b['taskId']: b for b in basis.get('oldBlocks', [])}
    movement = []
    for tid, t in tasks.items():
        if t['state'] == 'DONE':
            continue
        duration = t['duration_seconds']
        domain = [[a-lower, z-duration-lower] for a,z in windows[tid] if z-a >= duration]
        if tid in fixed:
            a = seconds(fixed[tid]['startAt'])-lower
            domain = [[a,a]]
        if not domain:
            return None, 'INFEASIBLE'
        s = model.new_int_var_from_domain(cp_model.Domain.from_intervals(domain), 's_'+tid)
        e = model.new_int_var(-10**12, max(upper-lower, 1), 'e_'+tid)
        iv = model.new_interval_var(s, duration, e, tid)
        starts[tid], ends[tid] = s,e
        resources.setdefault(t['person_id'], []).append(iv)
        if preference == 'KEEP_CURRENT' and tid in old and tid not in fixed:
            moved = model.new_bool_var('moved_'+tid)
            model.add(s == seconds(old[tid]['startAt'])-lower).only_enforce_if(moved.Not())
            movement.append(moved)
    for tid,t in tasks.items():
        if tid in starts:
            for p in t['predecessors']:
                if p in ends:
                    model.add(starts[tid] >= ends[p])
    for intervals in resources.values():
        model.add_no_overlap(intervals)
    if ends:
        model.minimize(sum(ends.values()) + sum(movement)*(max(upper-lower, 1)*len(tasks)+1))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = max(0.001, deadline-monotonic())
    solver.parameters.num_search_workers = 1
    solver.parameters.random_seed = 24
    status = solver.solve(model)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return [fixed[tid] if tid in fixed else block(t, lower+solver.value(starts[tid])) for tid,t in tasks.items()], solver.status_name(status)
    if status == cp_model.MODEL_INVALID:
        raise RuntimeError('CP_SAT_MODEL_INVALID')
    return None, solver.status_name(status)


def solve(basis, algorithm='LIGHTWEIGHT', preference='EARLY_FINISH', budget=2.0, prepared=None):
    began = monotonic()
    data, error = prepared if prepared is not None else prepare(basis)
    if error:
        return error
    proof = bound_proof(data)
    if proof:
        if basis.get('adjustTaskIds'):
            return {'kind': 'NEEDS_INPUT', 'reason': 'LOCAL_SCOPE', 'proof': proof}
        return {'kind': 'INFEASIBLE', 'proof': proof}
    if algorithm == 'LIGHTWEIGHT':
        candidate = greedy(data, basis, preference, began+budget)
        status = 'BOUNDED_SEARCH'
    elif algorithm == 'CP_SAT':
        candidate, status = cpsat(data, basis, preference, began+budget)
    else:
        raise ValueError('Unknown algorithm')
    diagnostics = {'algorithm': algorithm, 'solverStatus': status, 'elapsedSeconds': monotonic()-began}
    if candidate is not None:
        # Greedy already validates each alternative; don't validate the accepted one twice.
        violations = validate_candidate(basis, candidate) if algorithm == 'CP_SAT' else []
        if violations:
            raise RuntimeError('SOLVER_RETURNED_INVALID_CANDIDATE')
        candidate = refine(basis, data, candidate, began + budget)
        diagnostics['elapsedSeconds'] = monotonic() - began
        return {'kind': 'FEASIBLE', 'candidateBlocks': candidate, 'diff': diff(basis,candidate), 'diagnostics': diagnostics}
    if data[5]:
        return {'kind': 'NEEDS_INPUT', 'reason': 'UNKNOWN_AVAILABILITY', 'missing': data[5], 'diagnostics': diagnostics}
    if basis.get('adjustTaskIds'):
        return {'kind': 'NEEDS_INPUT', 'reason': 'LOCAL_SCOPE', 'diagnostics': diagnostics}
    if status == 'INFEASIBLE':
        return {'kind': 'INFEASIBLE', 'proof': {'type': 'CP_SAT_EXHAUSTIVE', 'taskIds': list(data[0])}, 'diagnostics': diagnostics}
    return {'kind': 'NOT_FOUND', 'proof': None, 'reason': 'SEARCH_LIMIT', 'diagnostics': diagnostics}
