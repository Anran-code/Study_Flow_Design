"""Separate planning process, bounded to two active jobs across all workers.

The child can be terminated on cancellation/deadline. The parent heartbeats every
two seconds; a crashed parent is reaped after ten seconds with no automatic AI retry.
"""
import argparse
import logging
import multiprocessing
import time
from datetime import datetime,timezone
from ..contracts import DomainError
from ..agent.ai_scheduler import generate
from ..agent.preferences import choose
from ..scheduling.rules import fixed_task_ids, validate_candidate
from ..scheduling.solver import solve, diff, prepare
from . import service


def compute(run):
    basis,request = run['basis'],run['request']
    tools = []
    def gate(name):
        service.guard(run,name)
        tools.append(name)
    gate('get_assignment_requirements')
    gate('get_team_availability')
    gate('validate_task_dependencies')
    if basis.get('unconfirmedRequirementIds'):
        return {'kind':'NEEDS_INPUT','reason':'INPUT_INVALID','violations':[
            {'code':'UNCONFIRMED_REQUIREMENTS','requirementIds':basis['unconfirmedRequirementIds']}]},{'tools':tools}
    prepared = prepare(basis)
    if prepared[1]:
        return prepared[1],{'tools':tools}
    gate('simulate_schedule')
    algorithm = request['algorithm']
    if algorithm == 'AI':
        result, model = generate(run, prepared[0])
        if result is not None:
            if result['kind'] == 'FEASIBLE':
                gate('create_plan_proposal')
            return result, {'tools': tools, 'model': model, 'algorithm': 'AI'}
        algorithm = 'LIGHTWEIGHT'
        preference = 'KEEP_CURRENT' if request['operation'] == 'REPLAN' else 'EARLY_FINISH'
    else:
        preference, model = choose(run)
    remaining = (run['deadline_at']-datetime.now(timezone.utc)).total_seconds()
    if remaining <= 0:
        raise DomainError('RUN_NOT_ACTIVE')
    if request['inputMode']=='MANUAL':
        # Persist the same fixed markers as automatic proposals, including history.
        fixed = fixed_task_ids(basis)
        candidate = [dict(b, fixed=True) if b['taskId'] in fixed else b for b in request['candidateBlocks']]
        violations = validate_candidate(basis,candidate)
        result = {'kind':'NEEDS_INPUT','reason':'CANDIDATE_INVALID','violations':violations} if violations else {
            'kind':'FEASIBLE','candidateBlocks':candidate,'diff':diff(basis,candidate)}
    else:
        result = solve(basis, algorithm, preference, min(remaining, 2 if algorithm == 'LIGHTWEIGHT' else 30),
                       prepared=prepared)
    if result['kind']=='FEASIBLE':
        gate('create_plan_proposal')
    diagnostics = {'tools': tools, 'model': model, 'preference': preference}
    if request['algorithm'] == 'AI':
        diagnostics['algorithm'] = algorithm
    return result, diagnostics


def child(run,connection):
    try:
        result,diagnostics = compute(run)
        connection.send({'result':result,'diagnostics':diagnostics})
    except DomainError as exc:
        connection.send({'error':{'code':exc.code}})
    except Exception as exc:
        # No provider response, credentials or input text in persisted errors.
        connection.send({'error':{'code':'PLANNING_FAILED','type':type(exc).__name__}})
    finally:
        connection.close()


def execute(run):
    context = multiprocessing.get_context('spawn')
    reader,writer = context.Pipe(duplex=False)
    process = context.Process(target=child,args=(run,writer),daemon=True)
    process.start()
    writer.close()
    heartbeat_at = time.monotonic()
    try:
        while True:
            if reader.poll(0.2):
                try:
                    payload = reader.recv()
                except EOFError:
                    payload = {'error':{'code':'RUN_INTERRUPTED'}}
                return service.finish(run,**payload)
            if not process.is_alive():
                return service.finish(run,error={'code':'RUN_INTERRUPTED'})
            # Heartbeat runs outside solver/model I/O, so long compute does not look crashed.
            if time.monotonic() >= heartbeat_at:
                if not service.heartbeat(run):
                    return None
                heartbeat_at = time.monotonic()+2
    finally:
        if process.is_alive():
            process.terminate()
        process.join(timeout=5)
        reader.close()


def once():
    run = service.claim()
    if run:
        return execute(run)
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--once',action='store_true')
    args = parser.parse_args()
    while True:
        try:
            once()
        except Exception:
            logging.exception('Planning worker interrupted; persisted run will expire or be reaped')
            if args.once:
                raise
        if args.once:
            break
        time.sleep(0.5)


if __name__=='__main__':
    main()
