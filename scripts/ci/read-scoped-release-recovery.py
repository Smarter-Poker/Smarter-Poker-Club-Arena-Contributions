#!/usr/bin/env python3
"""Explicit read of one completed release's existing recovery reservation."""
import base64
import ast
import datetime
import hashlib
import json
import os
import re
import shutil
import selectors
import shlex
import time
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, NoReturn

SCHEMA = 'existing-release-recovery-observation/v2'
STATE_ROOT = Path('/var/lib/club-arena')
RUN = re.compile(r'^[1-9][0-9]{0,19}-[1-9][0-9]{0,3}$')
SHA = re.compile(r'^[0-9a-f]{40}$')
CAUSES = {'urgent', 'engine-degraded', 'deadline'}
MAX_BYTES = 65536
# A seal is aggregate history, not one receipt: its existing shape admits up to
# 256 cycles. Bound that document separately by 256 single-record byte budgets.
# Individual receipts and the exported projection retain their existing bounds.
ROUTINE_SEAL_MAX_BYTES = 256 * MAX_BYTES
FAILURE_SCHEMA = 'existing-release-recovery-refusal/v1'
# Literal, reviewed codes only. Exception text and transport output never cross
# this protocol, including unknown errors from the selected native reader.
REFUSALS = {
    'Recovery journal fields refused': ('journal', 'fields_refused'),
    'Recovery journal metadata refused': ('journal', 'metadata_refused'),
    'Recovery journal sequence metadata refused': ('journal', 'sequence_refused'),
    'Recovery journal ownership differs': ('journal', 'ownership_refused'),
    'Recovery journal timestamp refused': ('journal', 'timestamp_refused'),
    'Recovery journal literal differs': ('journal', 'literal_refused'),
    'Recovery journal sign refused': ('journal', 'sign_refused'),
    'Ambiguous recovery witness': ('journal', 'ambiguous_witness'),
    'Recovery witness output refused': ('journal', 'output_refused'),
    'Recovery witness invocation differs': ('journal', 'invocation_refused'),
    'Original recovery invocation refused': ('journal', 'invocation_refused'),
    'Recovery witness time differs': ('journal', 'time_refused'),
    'Recovery witness cause differs': ('journal', 'cause_refused'),
    'Recovery witness sign refused': ('journal', 'sign_refused'),
    'Duplicate recovery witness sign': ('journal', 'sign_refused'),
    'Inspector read deadline': ('inspector', 'command_deadline'),
    'Inspector read size': ('inspector', 'command_size'),
    'Inspector native unavailable': ('inspector', 'command_nonzero'),
    'Inspector container unknown': ('inspector', 'container_unproved'),
    'Inspector healthy predecessor unknown': ('inspector', 'health_unproved'),
    'Inspector intent unknown': ('inspector', 'intent_unavailable'),
    'Inspector partial request records': ('inspector', 'request_partial'),
    'Inspector control differs': ('inspector', 'control_changed'),
    'Inspector retired failure receipt unknown': ('inspector', 'failure_receipt_unproved'),
    'Inspector log bound': ('inspector', 'history_size'),
    'Inspector historical endpoint unknown': ('inspector', 'history_endpoint_unproved'),
    'Inspector historical time differs': ('inspector', 'history_time_changed'),
    'Inspector historical endpoint ambiguous': ('inspector', 'history_ambiguous'),
    'Inspector probe unknown': ('inspector', 'probe_unproved'),
    'Inspector probe fields': ('inspector', 'probe_fields'),
    'Inspector probe identity': ('inspector', 'probe_identity'),
    'Inspector scalar identity': ('inspector', 'scalar_identity'),
    'Inspector scalar unavailable': ('inspector', 'native_scalar_unavailable'),
    'Inspector scalar overflow': ('inspector', 'scalar_overflow'),
    'Inspector export refused': ('inspector', 'export_fields'),
    'Inspector exported source': ('inspector', 'export_source'),
    'Inspector exported instance': ('inspector', 'export_instance'),
    'Inspector exported endpoint': ('inspector', 'export_endpoint'),
    'Inspector owned export refused': ('inspector', 'export_owned'),
    'Inspector unknown scalar export': ('inspector', 'export_unknown_scalar'),
    'Inspector outcome export': ('inspector', 'export_outcome'),
    'Inspector absence identity export': ('inspector', 'export_absence_identity'),
}
REFUSAL_CODES = set(REFUSALS.values()) | {('remote', 'evidence_refused'), ('inspector', 'intent_unavailable'), ('inspector', 'identity_changed'), ('inspector', 'native_scalar_unavailable')}
ROUTINE_READ_STAGES = {'directory','seal_read','seal_shape','cycles','results','disposition','recheck','reply'}
ROUTINE_READ_CODES = {'file_size','permission_denied','file_missing','file_changed','evidence_refused'}
REFUSAL_CODES |= {('routine_' + stage, code) for stage in ROUTINE_READ_STAGES for code in ROUTINE_READ_CODES}
REFUSAL_CODES |= {('serving_role', 'binding_unproved'), ('serving_role', 'evidence_unavailable')}
# Only fixed stage/code literals cross the existing refusal protocol. The
# current-serving reader never exports exception text or native output.
SERVING_ROLE_STAGES = {'boot', 'container', 'process', 'health', 'image',
    'recheck_boot', 'recheck_process', 'recheck_container', 'recheck_health',
    'deadline', 'recheck_binding'}
SERVING_ROLE_CODES = {'binding_unproved', 'evidence_unavailable', 'permission_denied',
    'command_deadline', 'command_size', 'command_nonzero'}
REFUSAL_CODES |= {('serving_role_' + stage, code)
                  for stage in SERVING_ROLE_STAGES for code in SERVING_ROLE_CODES}



INSPECTOR_COMMAND_STAGES = {'container', 'health', 'image', 'probe', 'history',
                            'recheck_container', 'recheck_health'}
INSPECTOR_COMMAND_ERRORS = {'Inspector read deadline': 'command_deadline',
                            'Inspector read size': 'command_size',
                            'Inspector native unavailable': 'command_nonzero'}
REFUSAL_CODES |= {('inspector_' + stage, code)
                  for stage in INSPECTOR_COMMAND_STAGES
                  for code in INSPECTOR_COMMAND_ERRORS.values()}
PENDING_READ_STAGES = {'directory', 'request_read', 'request_binding', 'unit',
                       'journal', 'recheck_requests', 'recheck_unit'}
REFUSAL_CODES |= {('pending_' + stage, 'evidence_unavailable')
                  for stage in PENDING_READ_STAGES}
REFUSAL_CODES |= {('pending_' + stage, 'records_absent')
                  for stage in ('directory', 'request_read', 'recheck_requests')}
PENDING_JOURNAL_ERRORS = {
    'Pending journal unavailable': 'command_nonzero',
    'Recovery witness output refused': 'output_bound',
    'Pending journal ownership refused': 'ownership_refused',
    'Pending journal shape refused': 'shape_refused',
    'Duplicate persisted field': 'fields_refused',
}
REFUSAL_CODES |= {('pending_journal', code) for code in
    set(PENDING_JOURNAL_ERRORS.values()) | {'command_deadline', 'command_unavailable', 'json_refused'}}


class ScopedRefusal(ValueError):
    def __init__(self, phase, code):
        if (phase, code) not in REFUSAL_CODES:
            raise ValueError('Unqualified refusal code')
        self.phase, self.code = phase, code
        super().__init__('Scoped evidence refused')


def refusal(request, error):
    phase, code = (error.phase, error.code) if isinstance(error, ScopedRefusal) else REFUSALS.get(str(error), ('remote', 'evidence_refused'))
    return {'schema': FAILURE_SCHEMA, 'readOnly': True, **selection(request),
            'phase': phase, 'code': code}


def validate_refusal(value, request):
    request = selection(request)
    fields = {'schema', 'readOnly', 'phase', 'code'} | set(request)
    if (not isinstance(value, dict) or set(value) != fields
            or value['schema'] != FAILURE_SCHEMA or value['readOnly'] is not True
            or any(value[key] != expected for key, expected in request.items())
            or not isinstance(value['phase'], str) or not isinstance(value['code'], str)
            or (value['phase'], value['code']) not in REFUSAL_CODES):
        raise ValueError('Scoped evidence transport unavailable')
    return ScopedRefusal(value['phase'], value['code'])


CONTROL_REQUEST = {'mode':'active_control_inventory','runKey':'41316608416-1',
                   'releaseSha':'b194c1db64dd9de66e123245f960598dac150625'}
CONTROL_CORE = {'engine-supervisor.sh','engine-up.sh','engine-release-protocol-v1.schema',
                'engine-release-seal.py','verify-recovery-stack.sh'}


ROUTINE_REQUEST = {'mode': 'canonical_routine_owner', 'runKey': '41353218793-1',
                   'releaseSha': 'b4453ab6e58bced3a99d90dfe8312d7b70183c65'}
ROUTINE_SCHEMA = 'canonical-routine-owner-observation/v2'
ROUTINE_LIMITATION = 'observation-only-cleanup-and-retry-authority-unknown'


def routine_require(value):
    if not value:
        raise ValueError('Routine owner evidence refused')


def routine_digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def routine_owner(value):
    """Closed ownership projection; never export token/hash capsules or bodies."""
    if value is None:
        return {'present': False, 'sha256': None, 'runId': None, 'sha': None, 'imageId': None}
    routine_require(isinstance(value, dict))
    run, sha, image = value.get('runId'), value.get('sha'), value.get('imageId')
    routine_require(isinstance(run, str) and RUN.fullmatch(run) and
                    isinstance(sha, str) and SHA.fullmatch(sha) and
                    isinstance(image, str) and re.fullmatch(r'sha256:[0-9a-f]{64}', image))
    return {'present': True, 'sha256': routine_digest(value), 'runId': run, 'sha': sha, 'imageId': image}


def routine_cycle_metadata(key, cycle):
    """Nonexecuting equivalent of the canonical cycle/window identity guards.

    This deliberately does not certify historical sealed result/native cleanup.
    Nonsealed cycles remain visible, including a separately recorded failed-custody disposition.
    """
    routine_require(isinstance(key, str) and re.fullmatch(r'[1-9][0-9]*', key) and
                    int(key) % 3600 == 0 and isinstance(cycle, dict))
    routine_require(type(cycle.get('startsAt')) is int and cycle['startsAt'] == int(key) and
                    type(cycle.get('endsAt')) is int and cycle['endsAt'] == int(key) + 300 and
                    946684800 <= cycle['startsAt'] < 4102444800 and
                    cycle.get('policyId') == 'phase1-hourly-01a1944f' and
                    isinstance(cycle.get('policyDigest'), str) and re.fullmatch('[0-9a-f]{64}', cycle['policyDigest']) and
                    isinstance(cycle.get('runId'), str) and RUN.fullmatch(cycle['runId']) and
                    isinstance(cycle.get('sha'), str) and SHA.fullmatch(cycle['sha']) and
                    isinstance(cycle.get('controlSha'), str) and SHA.fullmatch(cycle['controlSha']) and
                    cycle.get('kind') in {'hourly-reset', 'daily-restoration'} and
                    cycle.get('status') in {'reserved', 'committed', 'sealed'})
    window = cycle.get('window')
    if window is not None:
        routine_require(isinstance(window, dict) and set(window) == {'announcedAt', 'startsAt', 'endsAt', 'verified'} and
                        all(type(window.get(k)) is int for k in ('announcedAt', 'startsAt', 'endsAt')) and
                        type(window.get('verified')) is bool and
                        window['startsAt'] == window['announcedAt'] + 120000 and
                        window['endsAt'] == window['startsAt'] + 300000 and
                        cycle['startsAt'] * 1000 <= window['startsAt'] < (cycle['startsAt'] + 60) * 1000)
    if cycle['status'] in {'committed', 'sealed'}:
        routine_require(window is not None and window['verified'] is True)
    return {k: cycle[k] for k in ('runId', 'sha', 'controlSha', 'policyId', 'policyDigest', 'kind', 'status', 'startsAt', 'endsAt')} | {'window': window}


def routine_result(value, cycle):
    if value is None:
        return {'present': False, 'sha256': None, 'outcome': None, 'identityMatches': None,
                'cycleFailureMatches': None, 'completedAt': None}
    routine_require(isinstance(value, dict) and type(value.get('schema')) is int and value['schema'] == 1 and
                    value.get('result') in {'failed', 'sealed', 'already-released'} and
                    isinstance(value.get('runId'), str) and RUN.fullmatch(value['runId']) and
                    isinstance(value.get('sha'), str) and SHA.fullmatch(value['sha']) and
                    isinstance(value.get('controlSha'), str) and SHA.fullmatch(value['controlSha']) and
                    type(value.get('completedAt')) is int and 946684800 <= value['completedAt'] < 4102444800)
    failure = cycle.get('failure')
    return {'present': True, 'sha256': routine_digest(value), 'outcome': value['result'],
            'identityMatches': all(value.get(k) == cycle[k] for k in ('runId', 'sha', 'controlSha')),
            'cycleFailureMatches': None if failure is None else routine_digest(failure) == routine_digest(value),
            'completedAt': value['completedAt']}



def routine_failure_resolution(value, cycle, result, result_fd):
    """Observe one saved disposition, never qualify cleanup or authorize retry.

    The immutable private witness is selected only from canonical validated
    verifier identity. An absent disposition leaves custody unresolved; an
    unreadable or contradictory recorded disposition refuses the observation.
    """
    answer = {'present': False, 'sha256': None, 'receiptSha256': None,
              'verifiedByRunId': None, 'controlSha': None, 'targetSha': None,
              'invocationSha256': None, 'observedAt': None, 'cycleMatches': None,
              'failureMatches': None, 'receiptMatches': None,
              'noAnnouncementRecorded': None, 'databaseIdleRecorded': None}
    if value is None:
        return answer, None
    if isinstance(value, dict) and value.get('result') == 'preattach-refusal-proved':
        return preattach_resolution(value, cycle, result, result_fd, answer)
    if isinstance(value, dict) and value.get('result') == 'unentered-daily-cycle-proved':
        return daily_refusal_resolution(value, cycle, result, result_fd, answer)
    if isinstance(value, dict) and value.get('result') == 'unentered-cycle-proved':
        return unentered_cycle_resolution(value, cycle, result, result_fd, answer)
    if isinstance(value, dict) and value.get('result') == 'preguard-checkpoint-refusal-proved':
        return preguard_checkpoint_resolution(value, cycle, result, result_fd, answer)
    if isinstance(value, dict) and value.get('result') == 'cancelled-announcement-proved':
        return cancelled_announcement_resolution(value, cycle, result, result_fd, answer)
    if isinstance(value, dict) and value.get('result') == 'terminal-failure-proved':
        return terminal_failure_resolution(value, cycle, result, result_fd, answer)
    routine_require(cycle['runId'] == FAILED_CUSTODY_REQUEST['runKey'] and
                    cycle['sha'] == cycle['controlSha'] == FAILED_CUSTODY_CONTROL and
                    cycle['status'] == 'reserved' and cycle['startsAt'] == 1793570400 and
                    cycle['endsAt'] == 1793570700 and cycle.get('window') is None and
                    cycle['policyDigest'] == '203626ce907eed185e27fac659cc391b16d6b5814fe446b4c0257207d2ba0578' and
                    cycle['kind'] == 'hourly-reset' and
                    isinstance(cycle.get('failure'), dict) and
                    routine_digest(cycle['failure']) == FAILED_CUSTODY_FAILURE and
                    result == cycle['failure'])
    routine_require(isinstance(value, dict) and set(value) == {
        'schema', 'result', 'originalCycle', 'failureDigest', 'verifiedByRunId', 'controlSha',
        'targetSha', 'invocationId', 'observedAt', 'proof'} and type(value['schema']) is int and
        value['schema'] == 1 and value['result'] == 'failed-custody-resolved' and
        value['originalCycle'] == cycle and value['failureDigest'] == FAILED_CUSTODY_FAILURE and
        isinstance(value['verifiedByRunId'], str) and RUN.fullmatch(value['verifiedByRunId']) and
        value['verifiedByRunId'] != FAILED_CUSTODY_REQUEST['runKey'] and
        isinstance(value['controlSha'], str) and SHA.fullmatch(value['controlSha']) and
        isinstance(value['targetSha'], str) and SHA.fullmatch(value['targetSha']) and
        value['targetSha'] != FAILED_CUSTODY_CONTROL and
        isinstance(value['invocationId'], str) and INVOCATION.fullmatch(value['invocationId']) and
        type(value['observedAt']) is int and 1793569102 < value['observedAt'] < 4102444800)
    proof = value['proof']
    routine_require(isinstance(proof, dict) and proof.get('noAnnouncement') is True and
                    proof.get('databaseIdle') is True)
    # The shared private reader retains its original64KiB limit/no-follow,
    # exact0600 ownership, duplicate-JSON and stable-file requirements.
    name = (FAILED_CUSTODY_REQUEST['runKey'] + '.' + value['verifiedByRunId'] + '.' +
            value['invocationId'] + '.custody-resolution.json')
    metadata = os.stat(name, dir_fd=result_fd, follow_symlinks=False)
    receipt, raw = read_json(result_fd, name, private=True, with_bytes=True)
    routine_require(receipt == value)
    answer.update(present=True, sha256=routine_digest(value), receiptSha256=hashlib.sha256(raw).hexdigest(),
                  verifiedByRunId=value['verifiedByRunId'], controlSha=value['controlSha'],
                  targetSha=value['targetSha'], invocationSha256=hashlib.sha256(value['invocationId'].encode()).hexdigest(),
                  observedAt=value['observedAt'], cycleMatches=True, failureMatches=True, receiptMatches=True,
                  noAnnouncementRecorded=True, databaseIdleRecorded=True)
    return answer, (name, metadata, raw)


NINEF_RUN = '41379310363-1'
NINEF_SHA = '9f8219ae08053f72a7ccc0a903f75219e29e042b'
NINEF_FAILURE = 'eef58f952edf7b0935559e4001e14e59712550988ea80d3079060f132251a4ee'
NINEF_WINDOW = {'announcedAt': 1793591884929, 'startsAt': 1793592004929, 'endsAt': 1793592304929,
                'verified': True}
NINEF_COMPLETED_AT = 1793592315
NINEF_POLICY_DIGEST = '203626ce907eed185e27fac659cc391b16d6b5814fe446b4c0257207d2ba0578'
NINEF_SOURCES = {
    'engine-release-transaction.sh': '40a9a7cb2e72b938e2702cbea3967e1aab018221787a0f51c32231b29304772a',
    'legacy-engine-checkpoint.sh': '32cc0a07bb7f3b5e51f6625969eee68b66c400e51976a9748f6548a40be54758',
    'legacy-engine-checkpoint.mjs': 'ff22153dc600c6a29c4f3471e90c4babdb518e1afdf4748bb03e84e5a8b8c316',
    'engine-release-unit-wrapper.sh': 'e9abdbe2c97c3594b32a920285e78858c1e0497f00a8a7edd21b99ba0491dc9c',
    'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83',
    'install-engine-supervisor.sh': 'b47aaaca69f749a60e72ef983719b4d18c00b75d7c1d19958508a45930d0fa96',
    'install-engine-intake.sh': '5476d126add86e299728488c97eb0f47c2bdeddb3b0b28d680db6535eea47f1b',
}


def ninef_row(row):
    """The exact 9f cycle fields as the observer reports them (row or cycle)."""
    return (row.get('runId') == NINEF_RUN and row.get('sha') == row.get('controlSha') == NINEF_SHA and
            row.get('status') == 'reserved' and row.get('startsAt') == 1793592000 and
            row.get('endsAt') == 1793592300 and row.get('policyDigest') == NINEF_POLICY_DIGEST and
            row.get('kind') == 'hourly-reset' and row.get('window') == NINEF_WINDOW)


def ninef_started_after_failure(value):
    """A timezone-aware ISO timestamp strictly after the 9f failure completed."""
    if not isinstance(value, str) or not value:
        return False
    try:
        started = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return False
    return started.tzinfo is not None and started.timestamp() > NINEF_COMPLETED_AT


def terminal_failure_resolution(value, cycle, result, result_fd, answer):
    """Observe the one recorded terminal-failure proof (9f); it authorizes nothing.

    The record must bind the exact original 9f reserved cycle and recorded
    failure, the original sources, a different current verifier and its
    immutable private per-invocation receipt."""
    routine_require(ninef_row(cycle) and isinstance(cycle.get('failure'), dict) and result == cycle['failure'] and
                    routine_digest(cycle['failure']) == NINEF_FAILURE and
                    cycle['failure'].get('completedAt') == NINEF_COMPLETED_AT)
    routine_require(isinstance(value, dict) and set(value) == {
        'schema', 'result', 'originalCycle', 'verifiedByRunId', 'verifiedByControlSha', 'verifiedByTargetSha',
        'invocationId', 'observedAt', 'proof'} and
        type(value['schema']) is int and value['schema'] == 1 and value['originalCycle'] == cycle and
        isinstance(value['verifiedByRunId'], str) and RUN.fullmatch(value['verifiedByRunId']) and
        value['verifiedByRunId'] != NINEF_RUN and
        all(isinstance(value[k], str) and SHA.fullmatch(value[k]) for k in ('verifiedByControlSha', 'verifiedByTargetSha')) and
        value['verifiedByTargetSha'] != NINEF_SHA and
        isinstance(value['invocationId'], str) and INVOCATION.fullmatch(value['invocationId']) and
        type(value['observedAt']) is int and NINEF_WINDOW['endsAt'] // 1000 < value['observedAt'] < 4102444800)
    proof = value['proof']
    routine_require(isinstance(proof, dict) and set(proof) == {
        'failureDigest', 'checkpointIntentDigest', 'checkpointRefusalDigest', 'originalProcess', 'sourceDigests',
        'runtime', 'database'} and isinstance(proof['database'], dict) and isinstance(proof['runtime'], dict) and
        proof['failureDigest'] == NINEF_FAILURE and proof['sourceDigests'] == NINEF_SOURCES and
        all(isinstance(proof[k], str) and re.fullmatch('[0-9a-f]{64}', proof[k])
            for k in ('checkpointIntentDigest', 'checkpointRefusalDigest')) and
        proof['originalProcess'] in {'kernel-enoent', 'pid-reused-after-intent'})
    runtime, database = proof['runtime'], proof['database']
    routine_require(set(runtime) == {'containerId', 'startedAt', 'hostPid', 'instanceId'} and
        isinstance(runtime['containerId'], str) and re.fullmatch('[0-9a-f]{64}', runtime['containerId']) and
        ninef_started_after_failure(runtime['startedAt']) and
        type(runtime['hostPid']) is int and runtime['hostPid'] > 0 and
        isinstance(runtime['instanceId'], str) and re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}', runtime['instanceId']) and
        database == {'schema': 'terminal-owned-thaw/v1', 'sha': cycle['failure'].get('recoveredDesiredSha'),
                     'instanceId': runtime['instanceId'], 'databaseIdle': True, 'freshLeader': True,
                     'ownedV3Thaw': True, 'announcedAt': NINEF_WINDOW['announcedAt'],
                     'startsAt': NINEF_WINDOW['startsAt'], 'endsAt': NINEF_WINDOW['endsAt']} and
        all(type(database[k]) is bool for k in ('databaseIdle', 'freshLeader', 'ownedV3Thaw')) and
        all(type(database[k]) is int for k in ('announcedAt', 'startsAt', 'endsAt')))
    name = NINEF_RUN + '.' + value['verifiedByRunId'] + '.' + value['invocationId'] + '.terminal-resolution.json'
    metadata = os.stat(name, dir_fd=result_fd, follow_symlinks=False)
    receipt, raw = read_json(result_fd, name, private=True, with_bytes=True)
    routine_require(receipt == value)
    answer.update(present=True, sha256=routine_digest(value), receiptSha256=hashlib.sha256(raw).hexdigest(),
                  verifiedByRunId=value['verifiedByRunId'], controlSha=value['verifiedByControlSha'],
                  targetSha=value['verifiedByTargetSha'],
                  invocationSha256=hashlib.sha256(value['invocationId'].encode()).hexdigest(),
                  observedAt=value['observedAt'], cycleMatches=True, failureMatches=True, receiptMatches=True,
                  databaseIdleRecorded=True)
    return answer, (name, metadata, raw)


DAILY_REFUSAL_RUN = '41421209814-1'
DAILY_REFUSAL_SHA = 'e64c2a68a211040b645efac90cef44206fc8b4a1'
DAILY_REFUSAL_FAILURE = '98f2ad6cc2a23ea4e8c8c68ab08439d9c95e850e5753d249d065ebfa303964f2'
DAILY_REFUSAL_WINDOW = {'announcedAt':1793613480003,'startsAt':1793613600003,'endsAt':1793613900003}
DAILY_REFUSAL_SOURCES = {
    'engine-release-transaction.sh': 'ba136c0a67c835c9a33b23876b5b02a52309034fc747afa2727d001068a6383d',
    'engine-release-seal.py': '61f2e81984f36cd990e4bbbd9f22bf8721917c2b854bc38706fd22d5c92b41ba',
    'engine-release-activation-floor.py': '62394346e0010c650298775c5e9f32eded44c7935d054dd5017fdad4d088695e',
    'engine-release-database-proof.py': '0d719753338f5e56541a0dfb23f2ecb06ae556df1e4a45215f25523f727c24c6',
    'engine-release-unit-wrapper.sh': 'e9abdbe2c97c3594b32a920285e78858c1e0497f00a8a7edd21b99ba0491dc9c',
    'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83',
    'install-engine-supervisor.sh': 'b47aaaca69f749a60e72ef983719b4d18c00b75d7c1d19958508a45930d0fa96',
    'install-engine-intake.sh': '5476d126add86e299728488c97eb0f47c2bdeddb3b0b28d680db6535eea47f1b',
}

def daily_refusal_cycle(cycle: object) -> None:
    routine_require(isinstance(cycle,dict) and cycle.get('runId')==DAILY_REFUSAL_RUN
        and cycle.get('sha')==cycle.get('controlSha')==DAILY_REFUSAL_SHA
        and cycle.get('startsAt')==1793613600 and cycle.get('endsAt')==1793613900
        and cycle.get('status')=='reserved' and cycle.get('window') is None
        and cycle.get('kind')=='hourly-reset' and cycle.get('policyId')=='phase1-hourly-01a1944f'
        and cycle.get('policyDigest')==NINEF_POLICY_DIGEST
        and routine_digest(cycle.get('failure'))==DAILY_REFUSAL_FAILURE)


def validate_daily_refusal_resolution(value: object, cycle: dict, verify_receipt: bool = False) -> None:
    daily_refusal_cycle(cycle)
    routine_require(isinstance(value,dict) and set(value)=={'originalCycle', 'proof', 'verifiedByRunId', 'observedAt', 'result', 'verifiedByControlSha', 'verifiedByTargetSha', 'invocationId', 'schema'}
        and value['schema']==1 and value['result']=='unentered-daily-cycle-proved' and value['originalCycle']==cycle
        and RUN.fullmatch(str(value['verifiedByRunId'])) and value['verifiedByRunId']!=DAILY_REFUSAL_RUN
        and all(SHA.fullmatch(str(value[k])) and value[k]!=DAILY_REFUSAL_SHA
                for k in ('verifiedByControlSha','verifiedByTargetSha'))
        and INVOCATION.fullmatch(str(value['invocationId']))
        and type(value['observedAt']) is int and value['observedAt']>1793613966)
    proof=value['proof']
    routine_require(isinstance(proof,dict) and set(proof)=={'failureDigest','sourceDigests','nativeDigest','runtime','database'}
        and proof['failureDigest']==DAILY_REFUSAL_FAILURE and proof['sourceDigests']==DAILY_REFUSAL_SOURCES
        and re.fullmatch('[0-9a-f]{64}',str(proof['nativeDigest'])))
    runtime=proof['runtime']
    routine_require(isinstance(runtime,dict) and set(runtime)=={'containerId','startedAt','instanceId'}
        and re.fullmatch('[0-9a-f]{64}',str(runtime['containerId'])) and re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}',str(runtime['instanceId'])))
    birth=datetime.datetime.fromisoformat(runtime['startedAt'].replace('Z','+00:00'))
    routine_require(birth.tzinfo is not None and 0<birth.timestamp()<value['observedAt'])
    expected={'schema':'terminal-owned-thaw/v1','sha':'eed06fe51dea622069c661a6213d5b031ff3a9e3','instanceId':runtime['instanceId'],
              'databaseIdle':True,'freshLeader':True,'ownedV3Thaw':True,**DAILY_REFUSAL_WINDOW}
    routine_require(proof['database']==expected
        and all(type(proof['database'][k]) is bool for k in ('databaseIdle','freshLeader','ownedV3Thaw'))
        and all(type(proof['database'][k]) is int for k in DAILY_REFUSAL_WINDOW))


def daily_refusal_resolution(value, cycle, result, result_fd, answer):
    validate_daily_refusal_resolution(value,cycle)
    routine_require(result==cycle['failure'])
    name=DAILY_REFUSAL_RUN+'.'+value['verifiedByRunId']+'.'+value['invocationId']+'.terminal-resolution.json'
    metadata=os.stat(name,dir_fd=result_fd,follow_symlinks=False)
    receipt,raw=read_json(result_fd,name,private=True,with_bytes=True)
    routine_require(receipt==value)
    answer.update(present=True,sha256=routine_digest(value),receiptSha256=hashlib.sha256(raw).hexdigest(),
        verifiedByRunId=value['verifiedByRunId'],controlSha=value['verifiedByControlSha'],targetSha=value['verifiedByTargetSha'],
        invocationSha256=hashlib.sha256(value['invocationId'].encode()).hexdigest(),observedAt=value['observedAt'],
        cycleMatches=True,failureMatches=True,receiptMatches=True,databaseIdleRecorded=True)
    return answer,(name,metadata,raw)


# Mirrors engine-release-seal.py validate_generic_unentered_resolution: an
# expired, never-announced, failed generic hourly owner resolved by proof.
def validate_unentered_cycle_resolution(value, cycle):
    f = cycle.get('failure') if isinstance(cycle, dict) else None
    routine_require(isinstance(cycle, dict) and set(cycle) == {'controlSha', 'endsAt', 'failure', 'kind',
        'policyDigest', 'policyId', 'runId', 'sha', 'startsAt', 'status'}
        and RUN.fullmatch(str(cycle['runId'])) and SHA.fullmatch(str(cycle['sha'])) and SHA.fullmatch(str(cycle['controlSha']))
        and cycle['kind'] == 'hourly-reset' and cycle['policyId'] == 'phase1-hourly-01a1944f'
        and cycle['policyDigest'] == NINEF_POLICY_DIGEST and cycle['status'] == 'reserved'
        and type(cycle['startsAt']) is int and type(cycle['endsAt']) is int and cycle['startsAt'] > 0
        and cycle['startsAt'] % 3600 == 0 and cycle['endsAt'] == cycle['startsAt'] + 300
        and isinstance(f, dict) and f.get('result') == 'failed' and f.get('runId') == cycle['runId']
        and f.get('sha') == cycle['sha'] and f.get('controlSha') == cycle['controlSha'])
    routine_require(isinstance(value, dict) and set(value) == {'originalCycle', 'proof', 'verifiedByRunId', 'observedAt',
        'result', 'verifiedByControlSha', 'verifiedByTargetSha', 'invocationId', 'schema'}
        and value['schema'] == 1 and value['result'] == 'unentered-cycle-proved' and value['originalCycle'] == cycle
        and RUN.fullmatch(str(value['verifiedByRunId'])) and value['verifiedByRunId'] != cycle['runId']
        and all(SHA.fullmatch(str(value[k])) for k in ('verifiedByControlSha', 'verifiedByTargetSha'))
        and not {cycle['sha'], cycle['controlSha']} & {value['verifiedByControlSha'], value['verifiedByTargetSha']}
        and INVOCATION.fullmatch(str(value['invocationId']))
        and type(value['observedAt']) is int and value['observedAt'] > cycle['endsAt'] + 60)
    proof = value['proof']
    routine_require(isinstance(proof, dict) and set(proof) == {'failureDigest', 'nativeDigest', 'runtime', 'database'}
        and proof['failureDigest'] == routine_digest(f) and re.fullmatch('[0-9a-f]{64}', str(proof['nativeDigest'])))
    runtime = proof['runtime']
    routine_require(isinstance(runtime, dict) and set(runtime) == {'containerId', 'startedAt', 'instanceId'}
        and re.fullmatch('[0-9a-f]{64}', str(runtime['containerId']))
        and re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}', str(runtime['instanceId'])) and isinstance(runtime['startedAt'], str))
    birth = datetime.datetime.fromisoformat(runtime['startedAt'].replace('Z', '+00:00'))
    routine_require(birth.tzinfo is not None and 0 < birth.timestamp() < value['observedAt'])
    routine_require(proof['database'] == {'schema': 'failed-routine-database-idle/v1',
        'sha': f.get('recoveredDesiredSha'), 'instanceId': runtime['instanceId'],
        'databaseIdle': True, 'freshLeader': True})


def unentered_cycle_resolution(value, cycle, result, result_fd, answer):
    validate_unentered_cycle_resolution(value, cycle)
    routine_require(result == cycle['failure'])
    name = cycle['runId'] + '.' + value['verifiedByRunId'] + '.' + value['invocationId'] + '.terminal-resolution.json'
    metadata = os.stat(name, dir_fd=result_fd, follow_symlinks=False)
    receipt, raw = read_json(result_fd, name, private=True, with_bytes=True)
    routine_require(receipt == value)
    answer.update(present=True, sha256=routine_digest(value), receiptSha256=hashlib.sha256(raw).hexdigest(),
        verifiedByRunId=value['verifiedByRunId'], controlSha=value['verifiedByControlSha'], targetSha=value['verifiedByTargetSha'],
        invocationSha256=hashlib.sha256(value['invocationId'].encode()).hexdigest(), observedAt=value['observedAt'],
        cycleMatches=True, failureMatches=True, receiptMatches=True, noAnnouncementRecorded=True, databaseIdleRecorded=True)
    return answer, (name, metadata, raw)


# Mirrors engine-release-seal.py validate_generic_preguard_checkpoint_resolution:
# an expired generic hourly owner that bound a window and refused in the legacy
# checkpoint before guardCall with inspectorClosed:true.
def validate_preguard_checkpoint_resolution(value, cycle):
    f = cycle.get('failure') if isinstance(cycle, dict) else None
    w = cycle.get('window') if isinstance(cycle, dict) else None
    routine_require(isinstance(cycle, dict) and set(cycle) == {'controlSha', 'endsAt', 'failure', 'kind',
        'policyDigest', 'policyId', 'runId', 'sha', 'startsAt', 'status', 'window'}
        and RUN.fullmatch(str(cycle['runId'])) and SHA.fullmatch(str(cycle['sha'])) and SHA.fullmatch(str(cycle['controlSha']))
        and cycle['kind'] == 'hourly-reset' and cycle['policyId'] == 'phase1-hourly-01a1944f'
        and cycle['policyDigest'] == NINEF_POLICY_DIGEST and cycle['status'] == 'reserved'
        and type(cycle['startsAt']) is int and type(cycle['endsAt']) is int and cycle['startsAt'] > 0
        and cycle['startsAt'] % 3600 == 0 and cycle['endsAt'] == cycle['startsAt'] + 300
        and isinstance(w, dict) and set(w) == {'announcedAt', 'startsAt', 'endsAt', 'verified'}
        and w['verified'] is True and all(type(w[k]) is int for k in ('announcedAt', 'startsAt', 'endsAt'))
        and w['announcedAt'] > 0 and w['startsAt'] == w['announcedAt'] + 120000 and w['endsAt'] == w['announcedAt'] + 420000
        and cycle['startsAt'] == w['startsAt'] // 3600000 * 3600
        and isinstance(f, dict) and f.get('result') == 'failed' and f.get('runId') == cycle['runId']
        and f.get('sha') == cycle['sha'] and f.get('controlSha') == cycle['controlSha'])
    routine_require(isinstance(value, dict) and set(value) == {'originalCycle', 'proof', 'verifiedByRunId', 'observedAt',
        'result', 'verifiedByControlSha', 'verifiedByTargetSha', 'invocationId', 'schema'}
        and value['schema'] == 1 and value['result'] == 'preguard-checkpoint-refusal-proved' and value['originalCycle'] == cycle
        and RUN.fullmatch(str(value['verifiedByRunId'])) and value['verifiedByRunId'] != cycle['runId']
        and all(SHA.fullmatch(str(value[k])) for k in ('verifiedByControlSha', 'verifiedByTargetSha'))
        and not {cycle['sha'], cycle['controlSha']} & {value['verifiedByControlSha'], value['verifiedByTargetSha']}
        and INVOCATION.fullmatch(str(value['invocationId']))
        and type(value['observedAt']) is int and value['observedAt'] * 1000 > w['endsAt'] + 60000)
    proof = value['proof']
    routine_require(isinstance(proof, dict) and set(proof) == {'failureDigest', 'checkpointIntentDigest',
        'checkpointRefusalDigest', 'nativeDigest', 'runtime', 'database'}
        and proof['failureDigest'] == routine_digest(f)
        and all(re.fullmatch('[0-9a-f]{64}', str(proof[k]))
                for k in ('checkpointIntentDigest', 'checkpointRefusalDigest', 'nativeDigest')))
    runtime = proof['runtime']
    routine_require(isinstance(runtime, dict) and set(runtime) == {'containerId', 'startedAt', 'instanceId'}
        and re.fullmatch('[0-9a-f]{64}', str(runtime['containerId']))
        and re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}', str(runtime['instanceId'])) and isinstance(runtime['startedAt'], str))
    birth = datetime.datetime.fromisoformat(runtime['startedAt'].replace('Z', '+00:00'))
    routine_require(birth.tzinfo is not None and 0 < birth.timestamp() < value['observedAt'])
    window_ms = {'announcedAt': w['announcedAt'], 'startsAt': w['startsAt'], 'endsAt': w['endsAt']}
    routine_require(proof['database'] == {'schema': 'terminal-owned-thaw/v1',
        'sha': f.get('recoveredDesiredSha'), 'instanceId': runtime['instanceId'],
        'databaseIdle': True, 'freshLeader': True, 'ownedV3Thaw': True, **window_ms})


def preguard_checkpoint_resolution(value, cycle, result, result_fd, answer):
    validate_preguard_checkpoint_resolution(value, cycle)
    routine_require(result == cycle['failure'])
    name = cycle['runId'] + '.' + value['verifiedByRunId'] + '.' + value['invocationId'] + '.terminal-resolution.json'
    metadata = os.stat(name, dir_fd=result_fd, follow_symlinks=False)
    receipt, raw = read_json(result_fd, name, private=True, with_bytes=True)
    routine_require(receipt == value)
    answer.update(present=True, sha256=routine_digest(value), receiptSha256=hashlib.sha256(raw).hexdigest(),
        verifiedByRunId=value['verifiedByRunId'], controlSha=value['verifiedByControlSha'], targetSha=value['verifiedByTargetSha'],
        invocationSha256=hashlib.sha256(value['invocationId'].encode()).hexdigest(), observedAt=value['observedAt'],
        cycleMatches=True, failureMatches=True, receiptMatches=True, databaseIdleRecorded=True)
    return answer, (name, metadata, raw)


CANCELLED_PHASE1_SOURCES = {
    'engine-release-database-proof.py': '0d719753338f5e56541a0dfb23f2ecb06ae556df1e4a45215f25523f727c24c6',
    'engine-release-lightning-hold.py': '401a15fa30f663b8614cf962ed4650c7f55927d29705ab9bdef9dac0638ee6e4',
    'engine-release-seal.py': '1c21d9e35b1bf76c72df58bab7adc8c09ce2d2bd8d98d5680f8a0c934386e2bb',
    'engine-release-transaction.sh': 'c4fd7e47f65c76d60b1af2bd4d09893038516c57d335e181f0346dd58faae418',
    'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83',
    'engine-release-activation-floor.py': '62394346e0010c650298775c5e9f32eded44c7935d054dd5017fdad4d088695e',
}

CANCELLED_PHASE1_RUN = '41400905104-1'
CANCELLED_PHASE1_SHA = '197c2b733698b9eb62a90f7c91b42b263a028ef1'
CANCELLED_PHASE1_WINDOW = {'announcedAt': 1793602682415, 'startsAt': 1793602802415,
                          'endsAt': 1793603102415, 'verified': True}
CANCELLED_PHASE1_THAW = {'announcedAtMs': 1793602682415, 'freezeStartedAtMs': 1793602802414,
                       'releasedThroughMs': 1793603102414,
                       'ownershipToken': 'b7fd9bbf-95c0-4ff2-af3c-55c7ec4cd01f', 'generation': 1,
                       'thawRecordedAtMs': 1793603023814}


SECOND_CANCELLED_PHASE1_RUN = '41432783729-1'
SECOND_CANCELLED_PHASE1_SHA = '6d178de0dbb1bdb2d74fb9b478a11768619a0a93'
SECOND_CANCELLED_PHASE1_SOURCES = {'engine-release-database-proof.py': '0d719753338f5e56541a0dfb23f2ecb06ae556df1e4a45215f25523f727c24c6', 'engine-release-lightning-hold.py': '401a15fa30f663b8614cf962ed4650c7f55927d29705ab9bdef9dac0638ee6e4', 'engine-release-seal.py': '0811a7631975ba6a52f682324cb0fd43bb3240e7cb40b261d44490a386cd5d70', 'engine-release-transaction.sh': '2b19a4f63063275eb63d9d7d071b8caf57d8389b7d294f39402c8171cd963652', 'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83', 'engine-release-activation-floor.py': '62394346e0010c650298775c5e9f32eded44c7935d054dd5017fdad4d088695e'}
SECOND_CANCELLED_PHASE1_WINDOW = {'announcedAt':1793620685533,'startsAt':1793620805533,'endsAt':1793621105533,'verified':True}
SECOND_CANCELLED_PHASE1_THAW = {'announcedAtMs':1793620685533,'freezeStartedAtMs':1793620805532,
 'releasedThroughMs':1793621105532,'ownershipToken':'c677673f-f968-4a21-a795-c1bcb175f6d9',
 'generation':1,'thawRecordedAtMs':1793621026339}

CURRENT26_CANCELLED_RUN = '41469215622-1'
CURRENT26_CANCELLED_SHA = 'fffcb62ea1f114322da964f9e580f8be3b3e3383'
CURRENT26_CANCELLED_TARGET = '26aaaa3f350ca063caed717b5fcbbcf34b5ae702'
CURRENT26_CANCELLED_SOURCES = {'engine-release-database-proof.py': 'd5b59033d68b071419a2b06aa34dc95cdc20d6ec2bed950fbeddd1035c113456', 'engine-release-lightning-hold.py': '401a15fa30f663b8614cf962ed4650c7f55927d29705ab9bdef9dac0638ee6e4', 'engine-release-seal.py': '990d562162089464377994decf576892ab9b23d8defca0a18389992842745fff', 'engine-release-transaction.sh': '0a78bdb9e5b3ba761ea1daf4bbec55c42b2ee654a98d71a5850a46ef313a5abe', 'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83', 'engine-release-activation-floor.py': '62394346e0010c650298775c5e9f32eded44c7935d054dd5017fdad4d088695e'}
CURRENT26_CANCELLED_WINDOW = {'announcedAt':1793635085893,'startsAt':1793635205893,'endsAt':1793635505893,'verified':True}
CURRENT26_CANCELLED_THAW = {'announcedAtMs':1793635085893,'freezeStartedAtMs':1793635205893,
 'releasedThroughMs':1793635505893,'ownershipToken':'a993695f-4a6a-4cb3-99af-b88765f21c99',
 'generation':1,'thawRecordedAtMs':1793635427493}


def cancelled_phase1_target(owner):
    return CURRENT26_CANCELLED_TARGET if owner == CURRENT26_CANCELLED_RUN else cancelled_phase1_profile(owner)[1]

def cancelled_phase1_profile(owner):
    if owner == CURRENT26_CANCELLED_RUN:
        return (CURRENT26_CANCELLED_RUN, CURRENT26_CANCELLED_SHA, CURRENT26_CANCELLED_SOURCES,
                CURRENT26_CANCELLED_WINDOW, CURRENT26_CANCELLED_THAW)
    if owner == SECOND_CANCELLED_PHASE1_RUN:
        return (SECOND_CANCELLED_PHASE1_RUN, SECOND_CANCELLED_PHASE1_SHA, SECOND_CANCELLED_PHASE1_SOURCES,
                SECOND_CANCELLED_PHASE1_WINDOW, SECOND_CANCELLED_PHASE1_THAW)
    if owner != CANCELLED_PHASE1_RUN:
        raise ValueError('unqualified cancelled announcement owner')
    return (CANCELLED_PHASE1_RUN, CANCELLED_PHASE1_SHA, CANCELLED_PHASE1_SOURCES,
            CANCELLED_PHASE1_WINDOW, CANCELLED_PHASE1_THAW)


def cancelled_phase1_started_at(value, observed_at, owner=CANCELLED_PHASE1_RUN):
    owner_run, owner_sha, owner_sources, owner_window, owner_thaw = cancelled_phase1_profile(owner)
    if not isinstance(value, str):
        return False
    try:
        started = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
        # Cancellation preserves the current runtime throughout its own operation.
        # It does not require the preannouncement process to have survived.
        birth = started.timestamp() * 1000
        return (started.tzinfo is not None and 0 < birth < observed_at * 1000
            and (birth < owner_window['announcedAt']
                 or birth > max(owner_window['endsAt'], owner_thaw['thawRecordedAtMs'])))
    except ValueError:
        return False


def cancelled_phase1_cycle(cycle):
    owner_run, owner_sha, owner_sources, owner_window, owner_thaw = cancelled_phase1_profile(cycle['runId'])
    routine_require(cycle == {'kind': 'hourly-reset', 'policyId': 'phase1-hourly-01a1944f',
        'policyDigest': NINEF_POLICY_DIGEST, 'startsAt': owner_window['startsAt']//3600000*3600, 'endsAt': owner_window['startsAt']//3600000*3600+300,
        'runId': owner_run, 'sha': cancelled_phase1_target(owner_run), 'controlSha': owner_sha,
        'status': 'reserved', 'window': owner_window})


GENERIC_CANCELLED_SOURCE_NAMES = frozenset(CANCELLED_PHASE1_SOURCES)


def generic_cancelled_profile(cycle, resolution):
    """A later announcement-only owner: identity from its own cycle, no tolerance."""
    w = cycle.get('window') if isinstance(cycle, dict) else None
    proof = resolution.get('proof') if isinstance(resolution, dict) else None
    thaw = proof.get('thaw') if isinstance(proof, dict) else None
    ints = lambda *v: all(type(x) is int for x in v)
    routine_require(isinstance(cycle, dict) and set(cycle) == {'kind', 'policyId', 'policyDigest', 'startsAt', 'endsAt',
            'runId', 'sha', 'controlSha', 'status', 'window'}
        and cycle['runId'] not in {CANCELLED_PHASE1_RUN, SECOND_CANCELLED_PHASE1_RUN, CURRENT26_CANCELLED_RUN}
        and RUN.fullmatch(str(cycle['runId'])) and SHA.fullmatch(str(cycle['sha'])) and SHA.fullmatch(str(cycle['controlSha']))
        and cycle['kind'] == 'hourly-reset' and cycle['policyId'] == 'phase1-hourly-01a1944f'
        and cycle['policyDigest'] == NINEF_POLICY_DIGEST and cycle['status'] == 'reserved'
        and isinstance(w, dict) and set(w) == {'announcedAt', 'startsAt', 'endsAt', 'verified'} and w['verified'] is True
        and ints(w['announcedAt'], w['startsAt'], w['endsAt'], cycle['startsAt'], cycle['endsAt'])
        and w['startsAt'] == w['announcedAt'] + 120000 and w['endsAt'] == w['announcedAt'] + 420000
        and cycle['startsAt'] == w['startsAt'] // 3600000 * 3600 and cycle['endsAt'] == cycle['startsAt'] + 300)
    routine_require(isinstance(proof, dict) and isinstance(proof.get('sourceHashes'), dict)
        and set(proof['sourceHashes']) == GENERIC_CANCELLED_SOURCE_NAMES
        and all(re.fullmatch('[0-9a-f]{64}', str(v)) for v in proof['sourceHashes'].values())
        and isinstance(thaw, dict) and set(thaw) == {'announcedAtMs', 'freezeStartedAtMs', 'releasedThroughMs',
            'ownershipToken', 'generation', 'thawRecordedAtMs'}
        and thaw['announcedAtMs'] == w['announcedAt'] and thaw['freezeStartedAtMs'] == w['startsAt']
        and thaw['releasedThroughMs'] == w['endsAt'] and type(thaw['generation']) is int and thaw['generation'] > 0
        and isinstance(thaw['ownershipToken'], str)
        and re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', thaw['ownershipToken'].lower())
        and type(thaw['thawRecordedAtMs']) is int and w['startsAt'] <= thaw['thawRecordedAtMs'])
    return cycle['runId'], cycle['controlSha'], proof['sourceHashes'], w, thaw


def generic_started_at(value, observed_at, window, thaw):
    if not isinstance(value, str):
        return False
    try:
        started = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
        birth = started.timestamp() * 1000
        return (started.tzinfo is not None and 0 < birth < observed_at * 1000
            and (birth < window['announcedAt'] or birth > max(window['endsAt'], thaw['thawRecordedAtMs'])))
    except ValueError:
        return False


def generic_cancelled_row(row):
    """A projected later announcement-only owner (never a pinned or failed one)."""
    w = row.get('window')
    return (row.get('runId') not in {CANCELLED_PHASE1_RUN, SECOND_CANCELLED_PHASE1_RUN, CURRENT26_CANCELLED_RUN, NINEF_RUN, DAILY_REFUSAL_RUN,
                                     PREATTACH_RUN, FAILED_CUSTODY_REQUEST['runKey']}
            and row.get('failurePresent') is False and row.get('status') == 'reserved'
            and row.get('kind') == 'hourly-reset' and row.get('policyDigest') == NINEF_POLICY_DIGEST
            and isinstance(w, dict) and set(w) == {'announcedAt', 'startsAt', 'endsAt', 'verified'}
            and w['verified'] is True and all(type(w[k]) is int for k in ('announcedAt', 'startsAt', 'endsAt'))
            and w['startsAt'] == w['announcedAt'] + 120000 and w['endsAt'] == w['announcedAt'] + 420000
            and type(row.get('startsAt')) is int and row['startsAt'] == w['startsAt'] // 3600000 * 3600
            and row.get('endsAt') == row['startsAt'] + 300)


def cancelled_announcement_resolution(resolution, cycle, result, result_fd, answer):
    pinned = cycle.get('runId') in {CANCELLED_PHASE1_RUN, SECOND_CANCELLED_PHASE1_RUN, CURRENT26_CANCELLED_RUN}
    if pinned:
        owner_run, owner_sha, owner_sources, owner_window, owner_thaw = cancelled_phase1_profile(cycle['runId'])
        cancelled_phase1_cycle(cycle)
        started_ok = lambda value, observed: cancelled_phase1_started_at(value, observed, owner_run)
        image_ok = lambda image: image == 'sha256:2eb1c5a7279032240c5fff8a6b3ecf5dc6af735cc1227a51430d50dcae1b065b'
        shas = {owner_sha}
    else:
        owner_run, owner_sha, owner_sources, owner_window, owner_thaw = generic_cancelled_profile(cycle, resolution)
        started_ok = lambda value, observed: generic_started_at(value, observed, owner_window, owner_thaw)
        image_ok = lambda image: re.fullmatch(r'sha256:[0-9a-f]{64}', str(image)) is not None
        shas = {cycle['sha'], cycle['controlSha']}
    routine_require(isinstance(resolution, dict) and set(resolution) == {'schema', 'result', 'originalCycle', 'verifiedByRunId', 'verifiedByControlSha', 'verifiedByTargetSha', 'invocationId', 'observedAt', 'proof'}
        and resolution['schema'] == 1 and resolution['result'] == 'cancelled-announcement-proved'
        and resolution['originalCycle'] == cycle and RUN.fullmatch(str(resolution['verifiedByRunId']))
        and resolution['verifiedByRunId'] != owner_run
        and SHA.fullmatch(str(resolution['verifiedByControlSha']))
        and SHA.fullmatch(str(resolution['verifiedByTargetSha']))
        and not ((shas | ({cancelled_phase1_target(owner_run)} if pinned else set())) & {resolution['verifiedByControlSha'], resolution['verifiedByTargetSha']})
        and INVOCATION.fullmatch(str(resolution['invocationId']))
        and type(resolution['observedAt']) is int and resolution['observedAt'] * 1000 > owner_window['endsAt'])
    proof = resolution['proof']
    routine_require(isinstance(proof, dict) and set(proof) == {'schema', 'originalCycle', 'recordHashes',
        'retainedHashes', 'sourceHashes', 'thaw', 'container', 'instanceId', 'qualifiedHelperSHA256'}
        and proof['schema'] == 'cancelled-routine-announcement-proof/v1' and proof['originalCycle'] == cycle
        and proof['sourceHashes'] == owner_sources
        and proof['thaw'] == owner_thaw and re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}', str(proof['instanceId']))
        and isinstance(proof['container'], dict) and set(proof['container']) == {'id', 'startedAt', 'image'}
        and re.fullmatch(r'[0-9a-f]{64}', str(proof['container']['id']))
        and started_ok(proof['container']['startedAt'], resolution['observedAt'])
        and image_ok(proof['container']['image'])
        and re.fullmatch('[0-9a-f]{64}', str(proof['qualifiedHelperSHA256'])))
    for key, names in (('recordHashes', {'receipt','intent','quiescent','stop-issued'}),
                       ('retainedHashes', {'entryHash','reservationHash','releasedHoldHash'})):
        routine_require(isinstance(proof[key], dict) and set(proof[key]) == names
            and all(re.fullmatch('[0-9a-f]{64}', str(v)) for v in proof[key].values()))
    routine_require(result is None)
    name = owner_run + '.' + resolution['verifiedByRunId'] + '.' + resolution['invocationId'] + '.terminal-resolution.json'
    metadata = os.stat(name, dir_fd=result_fd, follow_symlinks=False)
    receipt, raw = read_json(result_fd, name, private=True, with_bytes=True)
    routine_require(receipt == resolution)
    answer.update(present=True, sha256=routine_digest(resolution), receiptSha256=hashlib.sha256(raw).hexdigest(),
                  verifiedByRunId=resolution['verifiedByRunId'], controlSha=resolution['verifiedByControlSha'],
                  targetSha=resolution['verifiedByTargetSha'],
                  invocationSha256=hashlib.sha256(resolution['invocationId'].encode()).hexdigest(),
                  observedAt=resolution['observedAt'], cycleMatches=True, failureMatches=True, receiptMatches=True,
                  databaseIdleRecorded=True)
    return answer, (name, metadata, raw)


PREATTACH_RUN = '41452708967-1'
PREATTACH_SHA = '08e3edee7aaa1ca235403e3812504fd6cf88206c'
PREATTACH_INVOCATION = 'ca957c4b8b6c40fe8f47ea2bb6e1ce93'
PREATTACH_PROPOSAL = 'd40c983e9c26be190ca0167f17f0d35b07b9daa4f9984e17d8b339c8bb7b13c0'
PREATTACH_CONTAINER = 'e236a170ab73204b2a0826fdccb9efb36f21043ccd2bf009ce64421b7a1e0a4b'
PREATTACH_SOURCES = {
    'engine-release-transaction.sh': '0a78bdb9e5b3ba761ea1daf4bbec55c42b2ee654a98d71a5850a46ef313a5abe',
    'engine-release-unit-wrapper.sh': 'e9abdbe2c97c3594b32a920285e78858c1e0497f00a8a7edd21b99ba0491dc9c',
    'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83',
    'install-engine-supervisor.sh': 'b47aaaca69f749a60e72ef983719b4d18c00b75d7c1d19958508a45930d0fa96',
    'install-engine-intake.sh': '5476d126add86e299728488c97eb0f47c2bdeddb3b0b28d680db6535eea47f1b',
    'main-inspector-retirement.py': '80cc6afcd4aa40540603132b893e9d0880f08606b9a2aac6494aac1bea8bd7e5',
    'main-inspector-retirement-entry.mjs': 'b1a6141c4f11455f96d55b81acd24ba950f90902b96720467701f5ad0e2fa801',
    'retire-owned-main-inspector.mjs': 'dd91b8fa3e514a032b8b1133b1985988710c07239f692e8aeef65d21427f5d44',
    'main-inspector-socket-qualification.mjs': 'a34c84ab8e1cd0f92b645a02e89a379d863f07da0021a9930643f90eea8a5482',
}

def preattach_cycle(cycle):
    routine_require(isinstance(cycle, dict) and cycle.get('runId') == PREATTACH_RUN
        and cycle.get('sha') == cycle.get('controlSha') == PREATTACH_SHA
        and cycle.get('startsAt') == 1793628000 and cycle.get('endsAt') == 1793628300
        and cycle.get('status') == 'reserved' and cycle.get('window') is None
        and cycle.get('kind') == 'hourly-reset' and cycle.get('policyId') == 'phase1-hourly-01a1944f'
        and cycle.get('policyDigest') == NINEF_POLICY_DIGEST)
    failure = cycle.get('failure')
    routine_require(isinstance(failure, dict) and set(failure) == {
        'schema', 'runId', 'result', 'sha', 'controlSha', 'invocationId', 'transactionExitStatus',
        'recoveredDesiredSha', 'recoveredDesiredImageId', 'completedAt'}
        and type(failure['schema']) is int and failure['schema'] == 1
        and failure['runId'] == PREATTACH_RUN and failure['sha'] == failure['controlSha'] == PREATTACH_SHA
        and failure['invocationId'] == PREATTACH_INVOCATION and failure['result'] == 'failed'
        and type(failure['transactionExitStatus']) is int and failure['transactionExitStatus'] == 1
        and failure['recoveredDesiredSha'] == EED
        and failure['recoveredDesiredImageId'] == FAILED_CUSTODY_IMAGE
        and type(failure['completedAt']) is int and 1793627880 <= failure['completedAt'] < 1793628000)

def preattach_resolution(value, cycle, result, result_fd, answer):
    """Observe the distinct historical disposition, never claim native close."""
    preattach_cycle(cycle)
    routine_require(result == cycle['failure'] and isinstance(value,dict) and set(value)=={
        'schema','result','originalCycle','verifiedByRunId','verifiedByControlSha','verifiedByTargetSha',
        'invocationId','observedAt','proof'} and type(value['schema']) is int and value['schema']==1
        and value['result']=='preattach-refusal-proved' and value['originalCycle']==cycle
        and RUN.fullmatch(str(value['verifiedByRunId'])) and value['verifiedByRunId']!=PREATTACH_RUN
        and all(SHA.fullmatch(str(value[k])) and value[k]!=PREATTACH_SHA for k in ('verifiedByControlSha','verifiedByTargetSha'))
        and INVOCATION.fullmatch(str(value['invocationId'])) and type(value['observedAt']) is int
        and cycle['failure']['completedAt'] < value['observedAt'] < 4102444800)
    p=value['proof']
    routine_require(isinstance(p,dict) and set(p)=={'failureDigest','claimDigest','sourceDigests','nativeDigest',
        'historical','runtime','nativeCloseInvoked','retryAllowed'} and p['failureDigest']==routine_digest(result)
        and p['sourceDigests']==PREATTACH_SOURCES and p['nativeCloseInvoked'] is False and p['retryAllowed'] is False
        and all(re.fullmatch('[0-9a-f]{64}',str(p[k])) for k in ('claimDigest','nativeDigest'))
        and isinstance(p['historical'],dict) and set(p['historical'])=={'journalDigest','atMicros'}
        and re.fullmatch('[0-9a-f]{64}',str(p['historical']['journalDigest'])) and type(p['historical']['atMicros']) is int
        and 1793627880000000 <= p['historical']['atMicros'] < (result['completedAt']+1)*1000000)
    r=p['runtime']
    routine_require(isinstance(r,dict) and r.get('databaseIdle') is True and r.get('freshLeader') is True)
    if r.get('mode')=='original-clientless-inspector':
        routine_require(set(r)=={'mode','containerIdentitySHA256','instanceId','bindingDigest','databaseIdle','freshLeader'}
            and r['containerIdentitySHA256']==PREATTACH_CONTAINER and r['instanceId']=='1-2790e861'
            and re.fullmatch('[0-9a-f]{64}',str(r['bindingDigest'])))
    else:
        routine_require(set(r)=={'mode','containerId','startedAt','instanceId','hostPid','originalProcess','databaseIdle','freshLeader'}
            and r['mode']=='successor-inspector-closed' and re.fullmatch('[0-9a-f]{64}',str(r['containerId']))
            and type(r['hostPid']) is int and r['hostPid']>0 and re.fullmatch('[1-9][0-9]*-[0-9a-f]{8}',str(r['instanceId']))
            and r['instanceId']!='1-2790e861' and r['originalProcess'] in {'kernel-enoent','pid-reused-after-claim'})
        born=datetime.datetime.fromisoformat(r['startedAt'].replace('Z','+00:00'))
        routine_require(born.tzinfo is not None and 1793627880 < born.timestamp() <= value['observedAt'])
    name=PREATTACH_RUN+'.'+value['verifiedByRunId']+'.'+value['invocationId']+'.terminal-resolution.json'
    metadata=os.stat(name,dir_fd=result_fd,follow_symlinks=False)
    receipt,raw=read_json(result_fd,name,private=True,with_bytes=True)
    routine_require(receipt==value)
    answer.update(present=True,sha256=routine_digest(value),receiptSha256=hashlib.sha256(raw).hexdigest(),
        verifiedByRunId=value['verifiedByRunId'],controlSha=value['verifiedByControlSha'],targetSha=value['verifiedByTargetSha'],
        invocationSha256=hashlib.sha256(value['invocationId'].encode()).hexdigest(),observedAt=value['observedAt'],
        cycleMatches=True,failureMatches=True,receiptMatches=True,noAnnouncementRecorded=True,databaseIdleRecorded=True)
    return answer,(name,metadata,raw)


def preattach_reply(row, resolution):
    result=row['result']
    routine_require(row['sha']==row['controlSha']==PREATTACH_SHA and row['status']=='reserved'
        and row['startsAt']==1793628000 and row['endsAt']==1793628300 and row['window'] is None
        and row['policyDigest']==NINEF_POLICY_DIGEST and row['kind']=='hourly-reset'
        and row['failurePresent'] is True and row['committed']['present'] is False
        and result['present'] is True and result['outcome']=='failed' and result['identityMatches'] is True
        and result['cycleFailureMatches'] is True and result['sha256']==row['failureSha256']
        and type(result['completedAt']) is int and 1793627880 <= result['completedAt'] < 1793628000
        and all(re.fullmatch('[0-9a-f]{64}',str(resolution[k])) for k in ('sha256','receiptSha256','invocationSha256'))
        and RUN.fullmatch(str(resolution['verifiedByRunId'])) and resolution['verifiedByRunId']!=PREATTACH_RUN
        and all(SHA.fullmatch(str(resolution[k])) and resolution[k]!=PREATTACH_SHA for k in ('controlSha','targetSha'))
        and type(resolution['observedAt']) is int and result['completedAt']<resolution['observedAt']<4102444800
        and all(resolution[k] is True for k in ('cycleMatches','failureMatches','receiptMatches','noAnnouncementRecorded','databaseIdleRecorded')))


def routine_remote(request, root_fd):
    stage = 'directory'
    try:
        """Read only fixed canonical files with existing private stable-file reader.

        No production module import, subprocess, lock creation, state repair,
        mutation, process probe, listener action or authority inference.
        """
        routine_require(selection(request) == ROUTINE_REQUEST)
        started = time.monotonic()
        directory = os.fstat(root_fd)
        routine_require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == os.geteuid() and
                        stat.S_IMODE(directory.st_mode) == 0o700)
        identity = lambda x: (x.st_dev, x.st_ino, x.st_size, x.st_mtime_ns, x.st_ctime_ns, x.st_uid, x.st_mode)
        name = 'engine-release-seal.json'
        seal_before = os.stat(name, dir_fd=root_fd, follow_symlinks=False)
        stage = 'seal_read'
        state, raw = read_json(root_fd, name, private=True, with_bytes=True, limit=ROUTINE_SEAL_MAX_BYTES)
        stage = 'seal_shape'
        routine_require(type(state.get('schema')) is int and state['schema'] == 1 and
                        type(state.get('generation')) is int and state['generation'] >= 1)
        desired = state.get('desired')
        routine_require(isinstance(desired, dict) and isinstance(desired.get('sha'), str) and SHA.fullmatch(desired['sha']) and
                        isinstance(desired.get('imageId'), str) and re.fullmatch(r'sha256:[0-9a-f]{64}', desired['imageId']))
        cycles, committed = state.get('routineMaintenanceCycles'), state.get('committedRuns')
        resolutions = state.get('routineFailureResolutions', {})
        routine_require(isinstance(cycles, dict) and len(cycles) <= 256 and isinstance(committed, dict) and
                        isinstance(resolutions, dict) and
                        all(isinstance(v, dict) and (k == FAILED_CUSTODY_REQUEST['runKey'] or
                                                     (k == NINEF_RUN and v.get('result') == 'terminal-failure-proved') or
                                                     (k == DAILY_REFUSAL_RUN and v.get('result') == 'unentered-daily-cycle-proved') or
                                                     (k == PREATTACH_RUN and v.get('result') == 'preattach-refusal-proved') or
                                                     (RUN.fullmatch(str(k)) and k not in {NINEF_RUN, DAILY_REFUSAL_RUN, PREATTACH_RUN} and v.get('result') in {'cancelled-announcement-proved', 'unentered-cycle-proved', 'preguard-checkpoint-refusal-proved'}))
                            for k, v in resolutions.items()))
        if resolutions:
            routine_require(all(sum(c.get('runId') == owner for c in cycles.values() if isinstance(c, dict)) == 1
                                for owner in resolutions) and
                            all(c.get('status') == 'reserved' for c in cycles.values()
                                if isinstance(c, dict) and c.get('runId') in resolutions))
        stage = 'cycles'
        owners = []
        for key, cycle in sorted(cycles.items()):
            row = routine_cycle_metadata(key, cycle)
            if cycle['status'] != 'sealed':
                owners.append((cycle, row))
        routine_require(len(owners) <= 16 and len({c['runId'] for c, _ in owners}) == len(owners))
        stage = 'results'
        result_fd = os.open('engine-release-results', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        observed = []
        try:
            result_dir = os.fstat(result_fd)
            routine_require(result_dir.st_uid == os.geteuid() and stat.S_IMODE(result_dir.st_mode) == 0o700)
            for cycle, row in owners:
                stage = 'results'
                routine_require(time.monotonic() - started < 5)
                result_name = cycle['runId'] + '.json'
                try:
                    result_stat = os.stat(result_name, dir_fd=result_fd, follow_symlinks=False)
                    result, result_raw = read_json(result_fd, result_name, private=True, with_bytes=True)
                except FileNotFoundError:
                    result_stat, result, result_raw = None, None, None
                failure = cycle.get('failure')
                routine_require(failure is None or isinstance(failure, dict))
                row.update(failurePresent=failure is not None,
                           failureSha256=None if failure is None else routine_digest(failure),
                           result=routine_result(result, cycle),
                           committed=routine_owner(None if cycle['runId'] not in committed else
                                                   {'runId': cycle['runId'], **committed[cycle['runId']]}))
                stage = 'disposition'
                resolution, observation = routine_failure_resolution(resolutions.get(cycle['runId']), cycle, result, result_fd)
                if resolution['present']:
                    routine_require(cycle['runId'] not in committed)
                row.update(failureResolution=resolution, unresolvedOwner=not resolution['present'])
                if observation is not None: observed.append(observation)
                observed.append((result_name, result_stat, result_raw))
            stage = 'recheck'
            # Verify every observed/absent file and original canonical bytes again.
            for result_name, result_stat, result_raw in observed:
                if result_stat is None:
                    try:
                        os.stat(result_name, dir_fd=result_fd, follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    raise ValueError('Routine owner evidence changed')
                _, reread = read_json(result_fd, result_name, private=True, with_bytes=True)
                routine_require(reread == result_raw and identity(result_stat) ==
                                identity(os.stat(result_name, dir_fd=result_fd, follow_symlinks=False)))
            _, reread = read_json(root_fd, name, private=True, with_bytes=True, limit=ROUTINE_SEAL_MAX_BYTES)
            routine_require(reread == raw and identity(seal_before) == identity(os.stat(name, dir_fd=root_fd, follow_symlinks=False)) and
                            identity(directory) == identity(os.fstat(root_fd)) and
                            identity(result_dir) == identity(os.fstat(result_fd)) and time.monotonic() - started < 5)
        finally:
            os.close(result_fd)
        stage = 'reply'
        answer = {'schema': ROUTINE_SCHEMA, 'readOnly': True, **request,
                  'sealSha256': hashlib.sha256(raw).hexdigest(), 'generation': state['generation'],
                  'desiredSha': desired['sha'], 'desiredImageId': desired['imageId'],
                  'pending': routine_owner(state.get('pending')), 'finalization': routine_owner(state.get('finalization')),
                  'owners': [row for _, row in owners], 'limitation': ROUTINE_LIMITATION}
        return validate_routine_reply(answer, request)

    except (OSError, ValueError, KeyError, TypeError) as error:
        if isinstance(error, ScopedRefusal):
            raise
        code = ('permission_denied' if isinstance(error, PermissionError) else
                'file_missing' if isinstance(error, FileNotFoundError) else
                'file_size' if str(error) == 'Persisted evidence file size refused' else
                'file_changed' if str(error) in {'Persisted evidence changed','Routine owner evidence changed'} else
                'evidence_refused')
        raise ScopedRefusal('routine_' + stage, code) from None


def validate_routine_reply(value, request):
    fields = {'schema', 'readOnly', 'mode', 'runKey', 'releaseSha', 'sealSha256', 'generation',
              'desiredSha', 'desiredImageId', 'pending', 'finalization', 'owners', 'limitation'}
    routine_require(selection(request) == ROUTINE_REQUEST and isinstance(value, dict) and set(value) == fields and
                    value['schema'] == ROUTINE_SCHEMA and value['readOnly'] is True and
                    all(value.get(k) == v for k, v in request.items()) and value['limitation'] == ROUTINE_LIMITATION and
                    isinstance(value['sealSha256'], str) and re.fullmatch('[0-9a-f]{64}', value['sealSha256']) and
                    type(value['generation']) is int and value['generation'] >= 1 and
                    isinstance(value['desiredSha'], str) and SHA.fullmatch(value['desiredSha']) and
                    isinstance(value['desiredImageId'], str) and re.fullmatch(r'sha256:[0-9a-f]{64}', value['desiredImageId']) and
                    isinstance(value['owners'], list) and len(value['owners']) <= 16)
    def hash_or_none(v):
        return v is None or isinstance(v, str) and re.fullmatch('[0-9a-f]{64}', v)
    for owner in [value['pending'], value['finalization']] + [row.get('committed') for row in value['owners'] if isinstance(row, dict)]:
        routine_require(isinstance(owner, dict) and set(owner) == {'present', 'sha256', 'runId', 'sha', 'imageId'} and type(owner['present']) is bool)
        if owner['present']:
            routine_require(hash_or_none(owner['sha256']) and owner['sha256'] is not None and
                            isinstance(owner['runId'], str) and RUN.fullmatch(owner['runId']) and
                            isinstance(owner['sha'], str) and SHA.fullmatch(owner['sha']) and
                            isinstance(owner['imageId'], str) and re.fullmatch(r'sha256:[0-9a-f]{64}', owner['imageId']))
        else:
            routine_require(all(owner[k] is None for k in ('sha256', 'runId', 'sha', 'imageId')))
    seen = set()
    for row in value['owners']:
        routine_require(isinstance(row, dict) and set(row) == {'runId', 'sha', 'controlSha', 'policyId', 'policyDigest', 'kind', 'status', 'startsAt', 'endsAt', 'window', 'failurePresent', 'failureSha256', 'result', 'committed', 'failureResolution', 'unresolvedOwner'})
        routine_cycle_metadata(str(row['startsAt']), row)
        routine_require(row['status'] in {'reserved', 'committed'} and row['runId'] not in seen and
                        type(row['failurePresent']) is bool and hash_or_none(row['failureSha256']) and
                        row['failurePresent'] == (row['failureSha256'] is not None))
        seen.add(row['runId'])
        resolution = row['failureResolution']
        routine_require(isinstance(resolution, dict) and set(resolution) == {
            'present', 'sha256', 'receiptSha256', 'verifiedByRunId', 'controlSha', 'targetSha',
            'invocationSha256', 'observedAt', 'cycleMatches', 'failureMatches', 'receiptMatches',
            'noAnnouncementRecorded', 'databaseIdleRecorded'} and
            type(resolution['present']) is bool and type(row['unresolvedOwner']) is bool and
            row['unresolvedOwner'] is (not resolution['present']))
        if resolution['present'] and row['runId'] in {CANCELLED_PHASE1_RUN, SECOND_CANCELLED_PHASE1_RUN, CURRENT26_CANCELLED_RUN}:
            owner_run, owner_sha, owner_sources, owner_window, owner_thaw = cancelled_phase1_profile(row['runId'])
            cycle = {k: row[k] for k in ('runId','sha','controlSha','policyId','policyDigest','kind','status','startsAt','endsAt','window')}
            cancelled_phase1_cycle(cycle)
            routine_require(row['failurePresent'] is False and row['result']['present'] is False
                and row['committed']['present'] is False
                and all(isinstance(resolution[k], str) and re.fullmatch('[0-9a-f]{64}', resolution[k])
                    for k in ('sha256', 'receiptSha256', 'invocationSha256'))
                and RUN.fullmatch(str(resolution['verifiedByRunId'])) and resolution['verifiedByRunId'] != owner_run
                and all(SHA.fullmatch(str(resolution[k])) and resolution[k] != owner_sha
                    for k in ('controlSha', 'targetSha'))
                and type(resolution['observedAt']) is int and resolution['observedAt'] * 1000 > owner_window['endsAt']
                and all(resolution[k] is True for k in ('cycleMatches', 'failureMatches', 'receiptMatches', 'databaseIdleRecorded'))
                and resolution['noAnnouncementRecorded'] is None)
        elif resolution['present'] and generic_cancelled_row(row):
            w = row['window']
            routine_require(row['failurePresent'] is False and row['result']['present'] is False
                and row['committed']['present'] is False
                and all(isinstance(resolution[k], str) and re.fullmatch('[0-9a-f]{64}', resolution[k])
                    for k in ('sha256', 'receiptSha256', 'invocationSha256'))
                and RUN.fullmatch(str(resolution['verifiedByRunId'])) and resolution['verifiedByRunId'] != row['runId']
                and all(SHA.fullmatch(str(resolution[k])) and resolution[k] not in {row['sha'], row['controlSha']}
                    for k in ('controlSha', 'targetSha'))
                and type(resolution['observedAt']) is int and resolution['observedAt'] * 1000 > w['endsAt']
                and all(resolution[k] is True for k in ('cycleMatches', 'failureMatches', 'receiptMatches', 'databaseIdleRecorded'))
                and resolution['noAnnouncementRecorded'] is None)
        elif resolution['present'] and row['runId'] == PREATTACH_RUN:
            preattach_reply(row, resolution)
        elif resolution['present'] and row['runId'] == DAILY_REFUSAL_RUN:
            routine_require(row['sha']==row['controlSha']==DAILY_REFUSAL_SHA and row['status']=='reserved'
                and row['startsAt']==1793613600 and row['endsAt']==1793613900 and row['window'] is None
                and row['failurePresent'] is True and row['failureSha256']==DAILY_REFUSAL_FAILURE
                and row['committed']['present'] is False
                and all(isinstance(resolution[k],str) and re.fullmatch('[0-9a-f]{64}',resolution[k])
                        for k in ('sha256','receiptSha256','invocationSha256'))
                and RUN.fullmatch(str(resolution['verifiedByRunId'])) and resolution['verifiedByRunId']!=DAILY_REFUSAL_RUN
                and all(SHA.fullmatch(str(resolution[k])) and resolution[k]!=DAILY_REFUSAL_SHA for k in ('controlSha','targetSha'))
                and type(resolution['observedAt']) is int and resolution['observedAt']>1793613966
                and all(resolution[k] is True for k in ('cycleMatches','failureMatches','receiptMatches','databaseIdleRecorded'))
                and resolution['noAnnouncementRecorded'] is None)
        elif resolution['present'] and row['runId'] != FAILED_CUSTODY_REQUEST['runKey']:
            # The recorded 9f terminal-failure proof: the exact reserved failed
            # cycle, no commit, receipted by a different current verifier.
            routine_require(ninef_row(row) and row['failurePresent'] is True and
                row['failureSha256'] == NINEF_FAILURE and row['committed']['present'] is False and
                all(isinstance(resolution[k], str) and re.fullmatch('[0-9a-f]{64}', resolution[k])
                    for k in ('sha256', 'receiptSha256', 'invocationSha256')) and
                isinstance(resolution['verifiedByRunId'], str) and RUN.fullmatch(resolution['verifiedByRunId']) and
                resolution['verifiedByRunId'] != NINEF_RUN and
                all(isinstance(resolution[k], str) and SHA.fullmatch(resolution[k]) for k in ('controlSha', 'targetSha')) and
                resolution['targetSha'] != NINEF_SHA and
                type(resolution['observedAt']) is int and
                NINEF_WINDOW['endsAt'] // 1000 < resolution['observedAt'] < 4102444800 and
                all(resolution[k] is True for k in ('cycleMatches', 'failureMatches', 'receiptMatches',
                    'databaseIdleRecorded')) and resolution['noAnnouncementRecorded'] is None)
        elif resolution['present']:
            routine_require(row['runId'] == FAILED_CUSTODY_REQUEST['runKey'] and
                row['sha'] == row['controlSha'] == FAILED_CUSTODY_CONTROL and row['status'] == 'reserved' and
                row['startsAt'] == 1793570400 and row['endsAt'] == 1793570700 and row['window'] is None and
                row['policyDigest'] == '203626ce907eed185e27fac659cc391b16d6b5814fe446b4c0257207d2ba0578' and
                row['kind'] == 'hourly-reset' and row['failureSha256'] == FAILED_CUSTODY_FAILURE and
                row['committed']['present'] is False and
                all(isinstance(resolution[k], str) and re.fullmatch('[0-9a-f]{64}', resolution[k])
                    for k in ('sha256', 'receiptSha256', 'invocationSha256')) and
                isinstance(resolution['verifiedByRunId'], str) and RUN.fullmatch(resolution['verifiedByRunId']) and
                resolution['verifiedByRunId'] != FAILED_CUSTODY_REQUEST['runKey'] and
                all(isinstance(resolution[k], str) and SHA.fullmatch(resolution[k]) for k in ('controlSha', 'targetSha')) and
                resolution['targetSha'] != FAILED_CUSTODY_CONTROL and
                type(resolution['observedAt']) is int and 1793569102 < resolution['observedAt'] < 4102444800 and
                all(resolution[k] is True for k in ('cycleMatches', 'failureMatches', 'receiptMatches',
                    'noAnnouncementRecorded', 'databaseIdleRecorded')))
        else:
            routine_require(all(resolution[k] is None for k in resolution
                                if k != 'present'))
        result = row['result']
        routine_require(isinstance(result, dict) and set(result) == {'present', 'sha256', 'outcome', 'identityMatches', 'cycleFailureMatches', 'completedAt'} and type(result['present']) is bool)
        if result['present']:
            routine_require(hash_or_none(result['sha256']) and result['sha256'] is not None and
                            result['outcome'] in {'failed', 'sealed', 'already-released'} and
                            type(result['identityMatches']) is bool and
                            (result['cycleFailureMatches'] is None or type(result['cycleFailureMatches']) is bool) and
                            type(result['completedAt']) is int and 946684800 <= result['completedAt'] < 4102444800 and
                            row['failurePresent'] == (result['cycleFailureMatches'] is not None))
        else:
            routine_require(all(result[k] is None for k in ('sha256', 'outcome', 'identityMatches', 'cycleFailureMatches', 'completedAt')))
        if resolution['present'] and (row['runId'] in {CANCELLED_PHASE1_RUN, SECOND_CANCELLED_PHASE1_RUN, CURRENT26_CANCELLED_RUN} or generic_cancelled_row(row)):
            routine_require(result['present'] is False and row['failurePresent'] is False)
        elif resolution['present'] and row['runId'] == PREATTACH_RUN:
            preattach_reply(row, resolution)
        elif resolution['present'] and row['runId'] == DAILY_REFUSAL_RUN:
            routine_require(row['sha']==row['controlSha']==DAILY_REFUSAL_SHA and row['status']=='reserved'
                and row['startsAt']==1793613600 and row['endsAt']==1793613900 and row['window'] is None
                and row['failurePresent'] is True and row['failureSha256']==DAILY_REFUSAL_FAILURE
                and row['committed']['present'] is False
                and all(isinstance(resolution[k],str) and re.fullmatch('[0-9a-f]{64}',resolution[k])
                        for k in ('sha256','receiptSha256','invocationSha256'))
                and RUN.fullmatch(str(resolution['verifiedByRunId'])) and resolution['verifiedByRunId']!=DAILY_REFUSAL_RUN
                and all(SHA.fullmatch(str(resolution[k])) and resolution[k]!=DAILY_REFUSAL_SHA for k in ('controlSha','targetSha'))
                and type(resolution['observedAt']) is int and resolution['observedAt']>1793613966
                and all(resolution[k] is True for k in ('cycleMatches','failureMatches','receiptMatches','databaseIdleRecorded'))
                and resolution['noAnnouncementRecorded'] is None)
        elif resolution['present'] and row['runId'] != FAILED_CUSTODY_REQUEST['runKey']:
            routine_require(row['runId'] == NINEF_RUN and result['present'] is True and
                            result['sha256'] == NINEF_FAILURE == row['failureSha256'] and
                            result['outcome'] == 'failed' and result['identityMatches'] is True and
                            result['cycleFailureMatches'] is True and result['completedAt'] == NINEF_COMPLETED_AT)
        elif resolution['present']:
            routine_require(result['present'] is True and result['sha256'] == FAILED_CUSTODY_FAILURE and
                            result['outcome'] == 'failed' and result['identityMatches'] is True and
                            result['cycleFailureMatches'] is True and result['completedAt'] == 1793569102)
    return value


FAILED_CUSTODY_REQUEST = {'mode': 'failed_routine_custody', 'runKey': '41349091113-1',
                         'releaseSha': '3e3c6d4752cd587fad0db521ebd262f1b485514c'}
FAILED_CUSTODY_SCHEMA = 'failed-routine-custody-observation/v2'
FAILED_CUSTODY_CONTROL = FAILED_CUSTODY_REQUEST['releaseSha']
FAILED_CUSTODY_FAILURE = '4871c8d6386ea8e91ef00b0601708cb46254ef6117129af9a5a1ed239fff844f'
FAILED_CUSTODY_IMAGE = 'sha256:2eb1c5a7279032240c5fff8a6b3ecf5dc6af735cc1227a51430d50dcae1b065b'
FAILED_CUSTODY_SOURCE = {
    'install-engine-supervisor.sh': 'b47aaaca69f749a60e72ef983719b4d18c00b75d7c1d19958508a45930d0fa96',
    'install-engine-intake.sh': '5476d126add86e299728488c97eb0f47c2bdeddb3b0b28d680db6535eea47f1b',
    'engine-release-unit-wrapper.sh': 'e9abdbe2c97c3594b32a920285e78858c1e0497f00a8a7edd21b99ba0491dc9c',
    'engine-release-recover.sh': 'b6186c0e752ee93c9d57e79cb963c4386ff70ff0ed2a52f141d8373013096b83'}
FAILED_CUSTODY_UNITS = {
    'releaseService': 'club-arena-engine-release-v1@41349091113-1.service',
    'intakeService': 'club-arena-engine-intake-v1@41349091113-1.service',
    'intakePath': 'club-arena-engine-intake-v1@41349091113-1.path'}
FAILED_CUSTODY_FILES = {name: ('engine-release-requests', '41349091113-1.' + suffix) for name, suffix in (
    ('request', 'request'), ('intent', 'intent'), ('entry', 'activation-entry'),
    ('checkpoint', 'legacy-checkpoint-intent'), ('retirementIntent', 'main-inspector-retirement-intent'),
    ('retirementReceipt', 'main-inspector-retirement-receipt'), ('hold', 'lightning-hold.json'),
    ('holdReleased', 'lightning-hold.json.released'), ('breakDeadline', 'break-deadline'),
    ('awaitingCertificate', 'awaiting-certificate'))}
FAILED_CUSTODY_FILES.update({
    'intakeRequest': ('engine-intake-requests', '41349091113-1.request'),
    'intakeIntent': ('engine-intake-requests', '41349091113-1.intent'),
    'pin': ('engine-release-generation-pins', '41349091113-1.generation'),
    'lease': ('engine-image-leases', '41349091113-1.lease'),
    'reservation': ('engine-recovery-window-41349091113-1.json',)})
FAILED_CUSTODY_LIMITATION = 'Point-in-time observation only; no-entry, database freeze/thaw, cleanup and retry authority remain unproved.'


def failed_custody_canonical(root_fd):
    value = routine_remote(ROUTINE_REQUEST, root_fd)
    routine_require(value['desiredSha'] == EED and value['desiredImageId'] == FAILED_CUSTODY_IMAGE and
                    not value['pending']['present'] and not value['finalization']['present'] and len(value['owners']) == 1)
    row = value['owners'][0]
    routine_require(row['runId'] == FAILED_CUSTODY_REQUEST['runKey'] and
                    row['sha'] == row['controlSha'] == FAILED_CUSTODY_CONTROL and
                    row['policyDigest'] == '203626ce907eed185e27fac659cc391b16d6b5814fe446b4c0257207d2ba0578' and
                    row['status'] == 'reserved' and row['startsAt'] == 1793570400 and row['endsAt'] == 1793570700 and
                    row['window'] is None and row['failureSha256'] == FAILED_CUSTODY_FAILURE and
                    row['result']['sha256'] == FAILED_CUSTODY_FAILURE and row['result']['outcome'] == 'failed' and
                    row['result']['identityMatches'] is True and row['result']['cycleFailureMatches'] is True and
                    not row['committed']['present'])
    return value


def failed_custody_files(root, deadline):
    rows, identities = {}, {}
    for name, parts in FAILED_CUSTODY_FILES.items():
        row, raw, identity = intake_record(root, parts, True, deadline)
        rows[name] = {'presence': row['status'] if row['status'] in {'present', 'absent'} else 'unknown',
                      'sha256': row['sha256'], 'identityBinding': 'unproved'}
        # Hash/presence is diagnostic; absence never implies never-entered.
        if raw is not None and name in {'request', 'intent'}:
            lines = raw.decode('utf8').splitlines()
            if (len(lines) == 6 and lines[0] == lines[4] == FAILED_CUSTODY_CONTROL and
                    lines[1] == 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/41349091113' and
                    re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.\[\]-]{0,99}', lines[2]) and
                    lines[3] == '/usr/local/lib/club-arena/engine-control-generations/' + FAILED_CUSTODY_CONTROL and
                    re.fullmatch(r'[1-9][0-9]{0,9}', lines[5])):
                rows[name]['identityBinding'] = 'original-request-bound'
        elif raw is not None and name in {'entry', 'retirementIntent', 'reservation'}:
            try:
                v = json.loads(raw, object_pairs_hook=unique_object)
                target = v.get('targetSha', v.get('target', v.get('sha')))
                if v.get('runId') == FAILED_CUSTODY_REQUEST['runKey'] and target == FAILED_CUSTODY_CONTROL:
                    rows[name]['identityBinding'] = 'source-fields-match'
            except (ValueError, AttributeError):
                pass
        identities[name] = identity
    return rows, identities


def failed_custody_sources(parent, systemd, deadline):
    rows = {name: None for name in (*FAILED_CUSTODY_SOURCE, 'sharedWrapper', 'releaseTemplate', 'intakeTemplate', 'pathTemplate')}
    originals = {}
    generation = ('engine-control-generations', FAILED_CUSTODY_CONTROL)
    for name, digest in FAILED_CUSTODY_SOURCE.items():
        row, raw, identity = intake_record(parent, generation + (name,), False, deadline)
        rows[name] = row['sha256'] == digest if raw is not None else None
        originals[name] = (raw, identity)
    qualified = all(rows[k] is True for k in FAILED_CUSTODY_SOURCE)
    if qualified:
        wrapper, _, wrapper_identity = intake_record(parent, ('engine-release-unit-wrapper-v1.sh',), False, deadline)
        rows['sharedWrapper'] = wrapper['sha256'] == FAILED_CUSTODY_SOURCE['engine-release-unit-wrapper.sh'] if wrapper['sha256'] else None
        qualified = rows['sharedWrapper'] is True
        originals['sharedWrapper'] = (wrapper['sha256'], wrapper_identity)
    # Compare actual fixed template bytes with the exact original installer
    # heredocs. No shell expansion, imports or caller-selected source.
    if qualified:
        for label, source, marker, template in (
            ('releaseTemplate', 'install-engine-supervisor.sh', 'cat > "$UNIT_STAGE/club-arena-engine-release-v1@.service" <<UNIT\n', 'club-arena-engine-release-v1@.service'),
            ('intakeTemplate', 'install-engine-intake.sh', 'cat > "$UNIT_STAGE" <<\'UNIT\'\n', 'club-arena-engine-intake-v1@.service'),
            ('pathTemplate', 'install-engine-intake.sh', 'cat > "$PATH_STAGE" <<\'UNIT\'\n', 'club-arena-engine-intake-v1@.path')):
            content = originals[source][0].decode('utf8').split(marker, 1)[1].split('\nUNIT\n', 1)[0] + '\n'
            if label == 'releaseTemplate':
                content = content.replace('$UNIT_WRAPPER_V1', '/usr/local/lib/club-arena/engine-release-unit-wrapper-v1.sh').replace('\\$', '$')
            row, raw, identity = intake_record(systemd, (template,), False, deadline)
            rows[label] = raw == content.encode() if raw is not None else None
            originals[label] = (raw, identity)
        qualified = all(v is True for v in rows.values())
    return qualified, rows, originals


FAILED_CUSTODY_UNIT_REASONS = {
    'source': {'source_unproved'},
    'metadata_read': {'command_deadline', 'command_size', 'command_nonzero', 'native_unavailable'},
    'metadata_decode': {'decode_refused'},
    'metadata_fields': {'fields_refused'},
    'metadata_state': {'value_refused'},
    'metadata_source': {'source_refused'},
    'metadata_pids': {'value_refused'},
    'process_read': {'command_deadline', 'command_size', 'command_nonzero', 'native_unavailable'},
    'process_decode': {'decode_refused'},
    'process_shape': {'shape_refused'},
    'complete': {'observed'},
}


def failed_custody_unit(unit, deadline):
    """Only fixed systemd metadata and its existing typed process enumeration."""
    routine_require(unit in FAILED_CUSTODY_UNITS.values())
    unknown = {'status': 'unknown', 'inactive': None, 'noJob': None, 'disabled': None,
               'noMainOrControlPid': None, 'processEnumerationEmpty': None, 'cgroup': 'unknown'}
    phase, reason = 'metadata_read', 'native_unavailable'
    path = unit.endswith('.path')
    props = ['LoadState', 'ActiveState', 'SubState', 'UnitFileState', 'Job', 'FragmentPath', 'DropInPaths']
    args = ['systemctl', 'show', unit, '--no-pager', '--all', '--property=LoadState,ActiveState,SubState,UnitFileState,Job,MainPID,ControlPID,ControlGroup,FragmentPath,DropInPaths']
    if path:
        args = ['systemctl', 'show', unit, '--no-pager', '--all', '--property=LoadState,ActiveState,SubState,UnitFileState,Job,FragmentPath,DropInPaths']
    else:
        props += ['MainPID', 'ControlPID', 'ControlGroup']
    try:
        raw = inspector_command(args, min(deadline, time.monotonic() + 2), limit=4096)
        phase, reason = 'metadata_decode', 'decode_refused'
        text = raw.decode('ascii')
        phase, reason = 'metadata_fields', 'fields_refused'
        d = unique_object([line.split('=', 1) for line in text.splitlines()])
        routine_require(set(d) == set(props))
        phase, reason = 'metadata_state', 'value_refused'
        routine_require(d['LoadState'] in {'loaded', 'not-found'} and
                        d['ActiveState'] in {'active', 'activating', 'reloading', 'inactive', 'failed', 'deactivating'} and
                        d['SubState'] in {'running', 'start', 'start-pre', 'start-post', 'exited', 'dead', 'failed', 'auto-restart', 'stop', 'stop-sigterm', 'stop-sigkill', 'stop-post', 'final-sigterm', 'final-sigkill', 'waiting'} and
                        d['UnitFileState'] in {'', 'disabled', 'static', 'enabled', 'enabled-runtime', 'indirect'} and
                        re.fullmatch(r'[0-9]*', d['Job']))
        phase, reason = 'metadata_source', 'source_refused'
        routine_require(d['FragmentPath'] == '/etc/systemd/system/' + unit.split('@', 1)[0] + '@.' + unit.rsplit('.', 1)[1] and d['DropInPaths'] == '')
        if not path:
            phase, reason = 'metadata_pids', 'value_refused'
            routine_require(all(re.fullmatch(r'[0-9]*', d[k]) for k in ('MainPID', 'ControlPID')))
        # Path units have no service PIDs. Empty is inapplicable, never zero.
        path = unit.endswith('.path')
        pid_clear = None if path else d['MainPID'] == d['ControlPID'] == '0'
        empty, cgroup = None, 'not-applicable'
        if not path:
            phase, reason = 'process_read', 'native_unavailable'
            processes = inspector_command(['busctl', '--system', '--timeout=1s', 'call', 'org.freedesktop.systemd1',
                '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager', 'GetUnitProcesses', 's', unit],
                min(deadline, time.monotonic() + 2), limit=4096)
            phase, reason = 'process_decode', 'decode_refused'
            processes = processes.decode('ascii').strip()
            phase, reason = 'process_shape', 'shape_refused'
            fields = shlex.split(processes)
            routine_require(len(fields) >= 2 and fields[0] == 'a(sus)' and re.fullmatch('0|[1-9][0-9]{0,2}', fields[1]))
            count = int(fields[1])
            routine_require(count <= 128 and len(fields) == 2 + 3 * count and
                            all(fields[2 + 3 * i].startswith('/') and re.fullmatch('[1-9][0-9]*', fields[3 + 3 * i]) for i in range(count)))
            empty = count == 0
            # The exact manager enumeration covers this unit's descendants;
            # arbitrary filesystem paths are never followed.
            cgroup = 'manager-empty' if empty and d['ControlGroup'] in {'', '/system.slice/' + unit} else 'unproved'
        result = {'status': 'observed', 'phase': 'complete', 'reason': 'observed', 'inactive': d['ActiveState'] in {'inactive', 'failed'} and d['SubState'] in {'dead', 'failed'},
                  'noJob': d['Job'] in {'', '0'}, 'disabled': d['UnitFileState'] in {'', 'disabled', 'static'},
                  'noMainOrControlPid': pid_clear, 'processEnumerationEmpty': empty, 'cgroup': cgroup}
        return result, hashlib.sha256(raw).hexdigest()
    except (OSError, ValueError, UnicodeError, subprocess.SubprocessError) as error:
        if phase in {'metadata_read', 'process_read'}:
            reason = INSPECTOR_COMMAND_ERRORS.get(str(error), 'native_unavailable')
        return {**unknown, 'phase': phase, 'reason': reason}, None


FAILED_CUSTODY_TRANSACTION_SHA256 = '3b3c60aef43e521d886a6de04b0e9022e66fc66d6af5822f2b56af0a11214c39'
FAILED_CUSTODY_REFUSAL = '[engine-release-transaction] FATAL: Phase1 requires the full retained-owner checkpoint; an age-only drained boundary is not qualified'


def failed_custody_transaction(parent, deadline):
    """One fixed original source only; the common 64KiB reader is unchanged."""
    fds = []
    try:
        current = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW); fds.append(current)
        for part in ('engine-control-generations', FAILED_CUSTODY_CONTROL):
            info = os.fstat(current)
            routine_require(info.st_uid == os.geteuid() and not info.st_mode & 0o022 and time.monotonic() < deadline)
            current = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current); fds.append(current)
        info = os.fstat(current)
        routine_require(info.st_uid == os.geteuid() and not info.st_mode & 0o022)
        fd = os.open('engine-release-transaction.sh', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=current); fds.append(fd)
        before = os.fstat(fd)
        routine_require(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid() and
                        not before.st_mode & 0o022 and before.st_size <= 512 * 1024)
        raw = bytearray()
        while len(raw) <= 512 * 1024:
            routine_require(time.monotonic() < deadline)
            part = os.read(fd, min(4096, 512 * 1024 + 1 - len(raw)))
            if not part: break
            raw.extend(part)
        routine_require(len(raw) == before.st_size and intake_identity(before) == intake_identity(os.fstat(fd)))
        return hashlib.sha256(raw).hexdigest(), tuple(intake_identity(os.fstat(item)) for item in fds)
    except (OSError, ValueError):
        return None
    finally:
        for fd in reversed(fds): os.close(fd)


def failed_custody_history_inputs(root_fd, parent, deadline):
    source = failed_custody_transaction(parent, deadline)
    failure = None
    try:
        result_fd = os.open('engine-release-results', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        try:
            info = os.fstat(result_fd)
            routine_require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700)
            name = '41349091113-1.json'
            before = os.stat(name, dir_fd=result_fd, follow_symlinks=False)
            value, raw = read_json(result_fd, name, private=True, with_bytes=True)
            fields = {'schema', 'runId', 'result', 'sha', 'controlSha', 'invocationId', 'transactionExitStatus',
                      'recoveredDesiredSha', 'recoveredDesiredImageId', 'completedAt'}
            routine_require(set(value) == fields and type(value['schema']) is int and value['schema'] == 1 and
                value['runId'] == FAILED_CUSTODY_REQUEST['runKey'] and value['result'] == 'failed' and
                value['sha'] == value['controlSha'] == FAILED_CUSTODY_CONTROL and
                isinstance(value['invocationId'], str) and re.fullmatch('[0-9a-f]{32}', value['invocationId']) and
                type(value['transactionExitStatus']) is int and 1 <= value['transactionExitStatus'] <= 255 and value['transactionExitStatus'] != 75 and
                value['recoveredDesiredSha'] == EED and value['recoveredDesiredImageId'] == FAILED_CUSTODY_IMAGE and
                type(value['completedAt']) is int and value['completedAt'] == 1793569102 and
                routine_digest(value) == FAILED_CUSTODY_FAILURE and
                intake_identity(before) == intake_identity(os.stat(name, dir_fd=result_fd, follow_symlinks=False)))
            failure = (value['invocationId'], value['completedAt'], hashlib.sha256(raw).hexdigest(), intake_identity(before))
        finally:
            os.close(result_fd)
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return source, failure


def failed_custody_historical(inputs, deadline):
    source, failure = inputs
    answer = {'status': 'unknown', 'reason': 'source_unproved', 'observedAtMicros': None,
              'journalSha256': None, 'literalSha256': None, 'sourceMatches': None,
              'failureMatches': None, 'unitMatches': None, 'invocationMatches': None,
              'literalMatches': None, 'beforeFirstNotice': None}
    if source is None: return answer
    answer['sourceMatches'] = source[0] == FAILED_CUSTODY_TRANSACTION_SHA256
    if not answer['sourceMatches']: return answer
    answer.update(failureMatches=failure is not None, reason='failure_unproved')
    if failure is None: return answer
    answer['reason'] = 'journal_unavailable'
    # Existing bounded_journal owns at most five seconds plus two for drainage.
    # Preserve its bounds and the outer eighteen-second custody deadline.
    if deadline - time.monotonic() < 8: return answer
    unit = FAILED_CUSTODY_UNITS['releaseService']
    try:
        reply = bounded_journal(['journalctl', '--unit=' + unit, '_SYSTEMD_INVOCATION_ID=' + failure[0],
            '--no-pager', '--output=json', '--output-fields=MESSAGE,_SYSTEMD_UNIT,_SYSTEMD_INVOCATION_ID,__REALTIME_TIMESTAMP',
            '--lines=2', '--grep=^' + re.escape(FAILED_CUSTODY_REFUSAL) + '$'])
        if reply.returncode or len(reply.stdout) > 8192 or time.monotonic() >= deadline: return answer
        rows = [json.loads(line, object_pairs_hook=unique_object) for line in reply.stdout.decode('utf8').splitlines() if line.strip()]
        answer['reason'] = 'missing_or_ambiguous'
        if len(rows) != 1: return answer
        row = rows[0]
        allowed = {'MESSAGE', '_SYSTEMD_UNIT', '_SYSTEMD_INVOCATION_ID', '__REALTIME_TIMESTAMP',
                   '__CURSOR', '__MONOTONIC_TIMESTAMP', '_BOOT_ID', '__SEQNUM', '__SEQNUM_ID'}
        required = {'MESSAGE', '_SYSTEMD_UNIT', '_SYSTEMD_INVOCATION_ID', '__REALTIME_TIMESTAMP'}
        routine_require(isinstance(row, dict) and required <= set(row) <= allowed and all(isinstance(v, str) for v in row.values()))
        answer['reason'] = 'binding_or_time_unproved'
        routine_require(row['MESSAGE'] == FAILED_CUSTODY_REFUSAL and row['_SYSTEMD_UNIT'] == unit and
                        row['_SYSTEMD_INVOCATION_ID'] == failure[0] and re.fullmatch('[1-9][0-9]{14,15}', row['__REALTIME_TIMESTAMP']))
        for key in ('__MONOTONIC_TIMESTAMP', '__SEQNUM'):
            if key in row: routine_require(re.fullmatch('[0-9]{1,20}', row[key]))
        for key in ('_BOOT_ID', '__SEQNUM_ID'):
            if key in row: routine_require(re.fullmatch('[0-9a-f]{32}', row[key]))
        if '__CURSOR' in row: routine_require(re.fullmatch('[A-Za-z0-9;=._:-]{1,1024}', row['__CURSOR']))
        stamp = int(row['__REALTIME_TIMESTAMP'])
        routine_require(946684800000000 <= stamp <= failure[1] * 1000000 + 999999 and stamp < (1793570400 - 120) * 1000000)
        answer.update(status='observed', reason='observed', observedAtMicros=stamp,
            journalSha256=hashlib.sha256(reply.stdout).hexdigest(), literalSha256=hashlib.sha256(FAILED_CUSTODY_REFUSAL.encode()).hexdigest(),
            unitMatches=True, invocationMatches=True, literalMatches=True, beforeFirstNotice=True)
    except (OSError, ValueError, UnicodeError, subprocess.SubprocessError):
        pass
    return answer


def validate_failed_custody_historical(row):
    fields = {'status', 'reason', 'observedAtMicros', 'journalSha256', 'literalSha256', 'sourceMatches',
              'failureMatches', 'unitMatches', 'invocationMatches', 'literalMatches', 'beforeFirstNotice'}
    routine_require(isinstance(row, dict) and set(row) == fields and row['status'] in {'observed', 'unknown'} and
        row['reason'] in {'source_unproved', 'failure_unproved', 'journal_unavailable', 'missing_or_ambiguous', 'binding_or_time_unproved', 'observed'} and
        all(row[k] is None or type(row[k]) is bool for k in ('sourceMatches', 'failureMatches', 'unitMatches', 'invocationMatches', 'literalMatches', 'beforeFirstNotice')))
    if row['status'] == 'observed':
        routine_require(row['reason'] == 'observed' and type(row['observedAtMicros']) is int and
            946684800000000 <= row['observedAtMicros'] <= 1793569102999999 and row['observedAtMicros'] < (1793570400 - 120) * 1000000 and
            isinstance(row['journalSha256'], str) and re.fullmatch('[0-9a-f]{64}', row['journalSha256']) and
            row['literalSha256'] == hashlib.sha256(FAILED_CUSTODY_REFUSAL.encode()).hexdigest() and
            all(row[k] is True for k in ('sourceMatches', 'failureMatches', 'unitMatches', 'invocationMatches', 'literalMatches', 'beforeFirstNotice')))
    else:
        routine_require(row['reason'] != 'observed' and all(row[k] is None for k in ('observedAtMicros', 'journalSha256', 'literalSha256', 'unitMatches', 'invocationMatches', 'literalMatches', 'beforeFirstNotice')))
    return row


def failed_custody_remote(request, root_fd, *, state_root=STATE_ROOT,
                          control_parent=Path('/usr/local/lib/club-arena'), systemd=Path('/etc/systemd/system')):
    routine_require(selection(request) == FAILED_CUSTODY_REQUEST)
    deadline = time.monotonic() + 18
    before = failed_custody_canonical(root_fd)
    sources = failed_custody_sources(control_parent, systemd, deadline)
    history_inputs = failed_custody_history_inputs(root_fd, control_parent, deadline)
    historical = failed_custody_historical(history_inputs, deadline)
    records = failed_custody_files(state_root, deadline)
    units, bindings = {}, {}
    for label, unit in FAILED_CUSTODY_UNITS.items():
        if sources[0]:
            units[label], bindings[label] = failed_custody_unit(unit, deadline)
        else:
            units[label], bindings[label] = ({'status': 'unknown', 'phase': 'source', 'reason': 'source_unproved', 'inactive': None, 'noJob': None, 'disabled': None,
                'noMainOrControlPid': None, 'processEnumerationEmpty': None, 'cgroup': 'unknown'}, None)
    runtime = {'status': 'unknown', 'desiredImageMatches': None, 'localHealthSourceMatches': None}
    runtime_before = None
    if sources[0]:
        try:
            container = inspector_identity(min(deadline, time.monotonic() + 3))
            health = pending_tcp_health(min(deadline, time.monotonic() + 3))
            runtime_before = (container, health)
            runtime = {'status': 'observed', 'desiredImageMatches': container['image'] == FAILED_CUSTODY_IMAGE,
                       'localHealthSourceMatches': health['source'] == EED}
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    for label, unit in FAILED_CUSTODY_UNITS.items():
        if sources[0] and (units[label], bindings[label]) != failed_custody_unit(unit, deadline):
            raise ValueError('Failed routine custody changed')
    if runtime_before is not None:
        routine_require(runtime_before == (inspector_identity(min(deadline, time.monotonic() + 3)),
                                           pending_tcp_health(min(deadline, time.monotonic() + 3))))
    routine_require(records == failed_custody_files(state_root, deadline) and
                    sources == failed_custody_sources(control_parent, systemd, deadline) and
                    history_inputs == failed_custody_history_inputs(root_fd, control_parent, deadline) and
                    before == failed_custody_canonical(root_fd) and time.monotonic() < deadline)
    return validate_failed_custody_reply({'schema': FAILED_CUSTODY_SCHEMA, 'readOnly': True, **request,
        'canonicalSealSha256': before['sealSha256'], 'sourceQualified': sources[0], 'sourceMatches': sources[1],
        'records': records[0], 'units': units, 'runtime': runtime, 'historicalRefusal': historical, 'databaseFreezeThaw': 'not_observed',
        'retryAllowed': False, 'limitation': FAILED_CUSTODY_LIMITATION}, request)


def validate_failed_custody_reply(v, request):
    routine_require(selection(request) == FAILED_CUSTODY_REQUEST and isinstance(v, dict) and
        set(v) == {'schema', 'readOnly', 'mode', 'runKey', 'releaseSha', 'canonicalSealSha256', 'sourceQualified', 'sourceMatches',
                   'records', 'units', 'runtime', 'historicalRefusal', 'databaseFreezeThaw', 'retryAllowed', 'limitation'} and
        v['schema'] == FAILED_CUSTODY_SCHEMA and v['readOnly'] is True and all(v.get(k) == x for k, x in request.items()) and
        re.fullmatch('[0-9a-f]{64}', v['canonicalSealSha256']) and type(v['sourceQualified']) is bool and
        v['databaseFreezeThaw'] == 'not_observed' and v['retryAllowed'] is False and v['limitation'] == FAILED_CUSTODY_LIMITATION and
        isinstance(v['sourceMatches'], dict) and set(v['sourceMatches']) == set(FAILED_CUSTODY_SOURCE) | {'sharedWrapper', 'releaseTemplate', 'intakeTemplate', 'pathTemplate'} and
        all(x is None or type(x) is bool for x in v['sourceMatches'].values()) and
        isinstance(v['records'], dict) and set(v['records']) == set(FAILED_CUSTODY_FILES) and
        isinstance(v['units'], dict) and set(v['units']) == set(FAILED_CUSTODY_UNITS))
    if v['sourceQualified']: routine_require(all(x is True for x in v['sourceMatches'].values()) and 'releaseTemplate' in v['sourceMatches'])
    for name, row in v['records'].items():
        routine_require(isinstance(row, dict) and set(row) == {'presence', 'sha256', 'identityBinding'} and
            row['presence'] in {'present', 'absent', 'unknown'} and row['identityBinding'] in {'unproved', 'source-fields-match', 'original-request-bound'} and
            (isinstance(row['sha256'], str) and re.fullmatch('[0-9a-f]{64}', row['sha256']) if row['presence'] == 'present' else row['sha256'] is None) and
            (row['identityBinding'] == 'unproved' or row['presence'] == 'present'))
        routine_require(row['identityBinding'] != 'original-request-bound' or name in {'request', 'intent'})
    for label, row in v['units'].items():
        routine_require(isinstance(row, dict) and set(row) == {'status', 'phase', 'reason', 'inactive', 'noJob', 'disabled', 'noMainOrControlPid', 'processEnumerationEmpty', 'cgroup'} and
            isinstance(row['phase'], str) and row['phase'] in FAILED_CUSTODY_UNIT_REASONS and
            isinstance(row['reason'], str) and row['reason'] in FAILED_CUSTODY_UNIT_REASONS[row['phase']] and
            (row['phase'] == 'source') == (not v['sourceQualified']) and
            (label != 'intakePath' or not row['phase'].startswith('process_')) and
            row['status'] in {'observed', 'unknown'} and row['cgroup'] in {'unknown', 'unproved', 'manager-empty', 'not-applicable'} and
            all(row[k] is None or type(row[k]) is bool for k in ('inactive', 'noJob', 'disabled', 'noMainOrControlPid', 'processEnumerationEmpty')))
        if row['status'] == 'unknown': routine_require(row['phase'] != 'complete' and row['cgroup'] == 'unknown' and all(row[k] is None for k in ('inactive', 'noJob', 'disabled', 'noMainOrControlPid', 'processEnumerationEmpty')))
        else:
            routine_require(row['phase'] == 'complete' and row['reason'] == 'observed' and v['sourceQualified'] and all(type(row[k]) is bool for k in ('inactive', 'noJob', 'disabled')) and
                            ((row['noMainOrControlPid'] is None and row['processEnumerationEmpty'] is None and row['cgroup'] == 'not-applicable') if label == 'intakePath' else
                             type(row['noMainOrControlPid']) is bool and type(row['processEnumerationEmpty']) is bool and row['cgroup'] != 'not-applicable') and
                            (row['cgroup'] != 'manager-empty' or row['processEnumerationEmpty'] is True))
    validate_failed_custody_historical(v['historicalRefusal'])
    runtime = v['runtime']
    routine_require(isinstance(runtime, dict) and set(runtime) == {'status', 'desiredImageMatches', 'localHealthSourceMatches'} and runtime['status'] in {'unknown', 'observed'})
    if runtime['status'] == 'unknown': routine_require(runtime['desiredImageMatches'] is runtime['localHealthSourceMatches'] is None)
    else: routine_require(v['sourceQualified'] and type(runtime['desiredImageMatches']) is type(runtime['localHealthSourceMatches']) is bool)
    return v


ORIGINAL_ANNOUNCEMENT_REQUEST = {'mode':'original_announcement_cause',
    'runKey':'41469215622-1', 'releaseSha':'26aaaa3f350ca063caed717b5fcbbcf34b5ae702'}
ORIGINAL_ANNOUNCEMENT_CONTROL = 'fffcb62ea1f114322da964f9e580f8be3b3e3383'
ORIGINAL_ANNOUNCEMENT_GENERATION = '/usr/local/lib/club-arena/engine-control-generations/' + ORIGINAL_ANNOUNCEMENT_CONTROL
ORIGINAL_ANNOUNCEMENT_STAMP = 1793635085893
ORIGINAL_ANNOUNCEMENT_SOURCES = {
    'engine-release-transaction.sh':'0a78bdb9e5b3ba761ea1daf4bbec55c42b2ee654a98d71a5850a46ef313a5abe',
    'engine-release-seal.py':'990d562162089464377994decf576892ab9b23d8defca0a18389992842745fff',
    'engine-release-activation-floor.py':'62394346e0010c650298775c5e9f32eded44c7935d054dd5017fdad4d088695e',
}
ORIGINAL_CAUSE_LIMITATION = 'observation-only-original-exit-cleanup-and-retry-authority-unknown'
ORIGINAL_CAUSE_REASONS = {'cause_observed','announcement_not_retained','ambiguous_announcement',
    'cause_not_retained','journal_unavailable','journal_bound','journal_identity_unproved',
    'binding_unproved','binding_changed','deadline_exhausted','journal_truncated','unclassified_original_refusal'}


def validate_original_announcement(value, request):
    fields = {'schema','readOnly','mode','runKey','releaseSha','controlSha','status','reason',
              'announcementAtMs','announcementObservedAtMs','originalInvocationSha256','bindingSha256',
              'causes','exit','unclassifiedMessageSha256','limitation'}
    v2=isinstance(value,dict) and value.get('schema')=='original-announcement-cause/v2'
    if v2:fields|={'unclassifiedRefusals','transactionExitCause'}
    if (selection(request) != ORIGINAL_ANNOUNCEMENT_REQUEST or not isinstance(value,dict) or set(value)!=fields
        or value['schema'] not in {'original-announcement-cause/v1','original-announcement-cause/v2'} or value['readOnly'] is not True
        or any(value.get(k)!=v for k,v in request.items())
        or value['controlSha']!=ORIGINAL_ANNOUNCEMENT_CONTROL
        or value['status'] not in {'observed','unknown'} or value['reason'] not in ORIGINAL_CAUSE_REASONS
        or value['announcementAtMs']!=ORIGINAL_ANNOUNCEMENT_STAMP
        or type(value['announcementAtMs']) is not int
        or value['limitation']!=ORIGINAL_CAUSE_LIMITATION):
        raise ValueError('Original announcement export refused')
    for name in ('originalInvocationSha256','bindingSha256','unclassifiedMessageSha256'):
        if value[name] is not None and (not isinstance(value[name],str) or not re.fullmatch('[0-9a-f]{64}',value[name])):
            raise ValueError('Original announcement digest refused')
    at=value['announcementObservedAtMs']
    if at is not None and (type(at) is not int or not ORIGINAL_ANNOUNCEMENT_STAMP <= at <= ORIGINAL_ANNOUNCEMENT_STAMP+120000):
        raise ValueError('Original announcement time refused')
    if (at is None)!=(value['originalInvocationSha256'] is None):
        raise ValueError('Original announcement identity refused')
    if not isinstance(value['causes'],list) or len(value['causes'])>16:
        raise ValueError('Original announcement causes refused')
    for row in value['causes']:
        if (not isinstance(row,dict) or set(row)!={'category','observedAtMs','messageSha256','sourceFile','sourceLine','refusalCode'}
            or row['category'] not in {'transaction_fatal','control_fatal'}
            or row['sourceFile'] not in {'engine-release-transaction.sh','engine-release-seal.py'}
            or type(row['sourceLine']) is not int or not 1<=row['sourceLine']<=10000
            or row['refusalCode']!=('transaction_die_line_' if row['sourceFile']=='engine-release-transaction.sh' else 'seal_die_line_')+str(row['sourceLine'])
            or type(row['observedAtMs']) is not int
            or not ORIGINAL_ANNOUNCEMENT_STAMP<=row['observedAtMs']<=ORIGINAL_ANNOUNCEMENT_STAMP+420000
            or not isinstance(row['messageSha256'],str) or not re.fullmatch('[0-9a-f]{64}',row['messageSha256'])):
            raise ValueError('Original announcement cause refused')
    exit_value=value['exit']
    if exit_value is not None and (not isinstance(exit_value,dict) or set(exit_value)!={'code','status','observedAtMs'}
        or exit_value['code'] not in {'exited','killed','dumped'} or type(exit_value['status']) is not int
        or not 0<=exit_value['status']<=255 or type(exit_value['observedAtMs']) is not int
        or not ORIGINAL_ANNOUNCEMENT_STAMP<=exit_value['observedAtMs']<=ORIGINAL_ANNOUNCEMENT_STAMP+420000):
        raise ValueError('Original announcement exit refused')
    if value['status']=='observed':
        if (value['reason']!='cause_observed' or value['bindingSha256'] is None or at is None
                or not 1<=len(value['causes'])<=(16 if v2 else 1) or (not v2 and value['unclassifiedMessageSha256'] is not None)):
            raise ValueError('Original announcement positive export refused')
    elif value['reason']=='cause_observed' or value['causes'] or exit_value is not None:
        raise ValueError('Original announcement unknown export refused')
    if v2:
        unknown=value['unclassifiedRefusals']
        if value['transactionExitCause']!='UNKNOWN' or not isinstance(unknown,list) or len(unknown)+len(value['causes'])>16:
            raise ValueError('Original refusal sequence authority refused')
        for row in unknown:
            if (not isinstance(row,dict) or set(row)!={'observedAtMs','messageSha256'}
                    or type(row['observedAtMs']) is not int or not ORIGINAL_ANNOUNCEMENT_STAMP<=row['observedAtMs']<=ORIGINAL_ANNOUNCEMENT_STAMP+420000
                    or not re.fullmatch('[0-9a-f]{64}',str(row['messageSha256']))):
                raise ValueError('Unclassified refusal export refused')
        if any(rows!=sorted(rows,key=lambda row:row['observedAtMs']) for rows in (value['causes'],unknown)):
            raise ValueError('Original refusal chronology refused')
        if value['unclassifiedMessageSha256']!=(unknown[0]['messageSha256'] if len(unknown)==1 else None):
            raise ValueError('Legacy unknown digest refused')
    return value


def original_refusal_literals(records):
    candidates={}
    def add(message,name,line,kind):
        candidates.setdefault(message,[]).append({'category':kind,'sourceFile':name,'sourceLine':line,
            'refusalCode':('transaction_die_line_' if kind=='transaction_fatal' else 'seal_die_line_')+str(line)})
    name='engine-release-transaction.sh'
    for line,text in enumerate(records[name][0].decode('utf8').splitlines(),1):
        if text.lstrip().startswith('#'):continue
        for match in re.finditer(r"\bdie\s+(['\"])([^'\"$`\\]+)\1",text):
            add('[engine-release-transaction] FATAL: '+match.group(2),name,line,'transaction_fatal')
    name='engine-release-seal.py'
    for node in ast.walk(ast.parse(records[name][0].decode('utf8'))):
        if (isinstance(node,ast.Call) and isinstance(node.func,ast.Name) and node.func.id=='die'
            and len(node.args)==1 and isinstance(node.args[0],ast.Constant) and isinstance(node.args[0].value,str)):
            add('[engine-release-seal] FATAL: '+node.args[0].value,name,node.lineno,'control_fatal')
    # Repeated identical source literals do not locate a unique source line.
    return {message:rows[0] for message,rows in candidates.items() if len(rows)==1}


def original_announcement_evidence(request, root_fd, control_fd):
    """Two finite original-invocation reads; no listener, state or release action."""
    if selection(request)!=ORIGINAL_ANNOUNCEMENT_REQUEST: raise ValueError('Original announcement selection refused')
    until=time.monotonic()+5
    answer={'schema':'original-announcement-cause/v2','readOnly':True,**request,
        'controlSha':ORIGINAL_ANNOUNCEMENT_CONTROL,'status':'unknown','reason':'binding_unproved',
        'announcementAtMs':ORIGINAL_ANNOUNCEMENT_STAMP,'announcementObservedAtMs':None,
        'originalInvocationSha256':None,'bindingSha256':None,'causes':[],'exit':None,'unclassifiedMessageSha256':None,
        'limitation':ORIGINAL_CAUSE_LIMITATION,'unclassifiedRefusals':[],'transactionExitCause':'UNKNOWN'}
    def remaining():
        if time.monotonic()>=until: raise TimeoutError('original_deadline')
    def exact_bytes(fd,name,limit,private):
        remaining(); opened=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
        try:
            before=os.fstat(opened)
            if (not stat.S_ISREG(before.st_mode) or before.st_uid!=os.geteuid()
                or before.st_size>limit or (stat.S_IMODE(before.st_mode)!=0o600 if private else before.st_mode&0o022)):
                raise ValueError('original_binding')
            data=os.read(opened,limit+1);after=os.fstat(opened)
            identity=lambda v:(v.st_dev,v.st_ino,v.st_size,v.st_mtime_ns,v.st_ctime_ns,v.st_uid,v.st_mode)
            if identity(before)!=identity(after) or len(data)!=before.st_size or len(data)>limit:
                raise ValueError('original_binding')
            return data,identity(after)
        finally:os.close(opened)
    opened=[]
    try:
        for name in ('engine-release-requests','engine-release-generation-pins'):
            fd=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=root_fd);opened.append(fd)
        request_fd,pin_fd=opened
        def snapshot():
            run=request['runKey']; records={}
            for name in (run+'.request',run+'.intent',run+'.activation-entry'):
                records[name]=exact_bytes(request_fd,name,65536,True)
            records['reservation']=exact_bytes(root_fd,'engine-recovery-window-'+run+'.json',65536,True)
            records['pin']=exact_bytes(pin_fd,run+'.generation',4096,True)
            records['control']=exact_bytes(control_fd,'control-sha',128,False)
            for name,digest in ORIGINAL_ANNOUNCEMENT_SOURCES.items():
                records[name]=exact_bytes(control_fd,name,262144,False)
                if hashlib.sha256(records[name][0]).hexdigest()!=digest:raise ValueError('original_binding')
            rows=records[run+'.request'][0].decode().splitlines()
            pending_metadata(request,rows,records[run+'.intent'][0].decode().splitlines(),None,None)
            if rows[4]!=ORIGINAL_ANNOUNCEMENT_CONTROL or records['pin'][0].decode().splitlines()!=[ORIGINAL_ANNOUNCEMENT_GENERATION,ORIGINAL_ANNOUNCEMENT_CONTROL] or records['control'][0].decode().strip()!=ORIGINAL_ANNOUNCEMENT_CONTROL:
                raise ValueError('original_binding')
            reservation=json.loads(records['reservation'][0],object_pairs_hook=unique_object)
            if reservation!={'runId':run,'sha':request['releaseSha'],'announcedAt':ORIGINAL_ANNOUNCEMENT_STAMP,'cause':'urgent'} or type(reservation.get('announcedAt')) is not int:
                raise ValueError('original_binding')
            entry=json.loads(records[run+'.activation-entry'][0],object_pairs_hook=unique_object)
            if (set(entry)!={'schema','runId','targetSha','controlSha','manifestSha256','phase'}
                or entry['schema']!='engine-release-activation-floor/v3-phase1' or entry['runId']!=run
                or entry['targetSha']!=request['releaseSha'] or entry['controlSha']!=ORIGINAL_ANNOUNCEMENT_CONTROL
                or entry['phase']!='announcement' or not isinstance(entry['manifestSha256'],str)
                or not re.fullmatch('[0-9a-f]{64}',entry['manifestSha256'])):raise ValueError('original_binding')
            return records
        before=snapshot()
        literals=original_refusal_literals(before)
        answer['bindingSha256']=routine_digest({name:hashlib.sha256(value[0]).hexdigest() for name,value in before.items()})
        unit='club-arena-engine-release-v1@'+request['runKey']+'.service';stamp=ORIGINAL_ANNOUNCEMENT_STAMP
        fields='MESSAGE,_SYSTEMD_INVOCATION_ID,_SYSTEMD_UNIT,__REALTIME_TIMESTAMP,EXIT_CODE,EXIT_STATUS'
        common=['journalctl','--no-pager','--output=json','--output-fields='+fields,'_SYSTEMD_UNIT='+unit,
                '--since=@'+str(stamp//1000),'--until=@'+str((stamp+420000)//1000+1)]
        used=0
        def journal(args,rows):
            nonlocal used
            remaining();reply=bounded_journal(args,absolute_deadline=until,byte_limit=8192-used)
            if reply.returncode:raise ValueError('original_journal')
            raw=reply.stdout;used+=len(raw)
            if used>8192 or len(raw.splitlines())>rows:raise ValueError('original_bound')
            output=[]
            for line in raw.splitlines():
                row=json.loads(line,object_pairs_hook=unique_object)
                if (not isinstance(row,dict) or row.get('_SYSTEMD_UNIT')!=unit
                    or not isinstance(row.get('_SYSTEMD_INVOCATION_ID'),str) or not INVOCATION.fullmatch(row['_SYSTEMD_INVOCATION_ID'])
                    or not isinstance(row.get('MESSAGE'),str) or len(row['MESSAGE'].encode())>2048
                    or not isinstance(row.get('__REALTIME_TIMESTAMP'),str) or not re.fullmatch('[0-9]{16}',row['__REALTIME_TIMESTAMP'])):
                    raise ValueError('original_identity')
                at=int(row['__REALTIME_TIMESTAMP'])//1000
                if not stamp<=at<=stamp+420000:raise ValueError('original_identity')
                output.append((row,at))
            remaining();return output
        literal='[engine-release-transaction] fixed recovery announcement '+str(stamp)+': '
        pattern='^'+re.escape(literal)+'(accepted|active|pending|unknown); existing certificate and rollback budget remain required$'
        announcements=journal(common+['--lines=3','--grep='+pattern],3)
        candidates={}
        for row,at in announcements:
            if not re.fullmatch(pattern,row['MESSAGE']) or at>stamp+120000:raise ValueError('original_identity')
            candidates.setdefault(row['_SYSTEMD_INVOCATION_ID'],[]).append(at)
        if len(announcements)>=3:
            answer['reason']='journal_truncated'
        elif len(candidates)!=1:
            answer['reason']='ambiguous_announcement' if candidates else 'announcement_not_retained'
        else:
            invocation=next(iter(candidates));answer['originalInvocationSha256']=hashlib.sha256(invocation.encode()).hexdigest()
            answer['announcementObservedAtMs']=min(candidates[invocation])
            causes=journal(common+['_SYSTEMD_INVOCATION_ID='+invocation,'--lines=17',
                r'--grep=^(\[engine-release-[a-z-]+\] FATAL: |.*: line [0-9]+: |Traceback \(most recent call last\):)'],17)
            if len(causes)>=17:
                answer['reason']='journal_truncated'
            elif not causes:
                answer['reason']='cause_not_retained'
            else:
                for row,_ in causes:
                    if row['_SYSTEMD_INVOCATION_ID']!=invocation:raise ValueError('original_identity')
                # Export every complete filtered refusal in chronological order.
                # A handled seal probe is an observed refusal, never proof that
                # its calling transaction exited. No journal literal grants that.
                exits=[]
                for row,at in sorted(causes,key=lambda pair:pair[1]):
                    message=row['MESSAGE'];digest=hashlib.sha256(message.encode()).hexdigest()
                    mapped=literals.get(message)
                    if mapped is None:
                        answer['unclassifiedRefusals'].append({'observedAtMs':at,'messageSha256':digest})
                    else:
                        answer['causes'].append({**mapped,'observedAtMs':at,'messageSha256':digest})
                    if 'EXIT_CODE' in row or 'EXIT_STATUS' in row:
                        if row.get('EXIT_CODE') not in {'exited','killed','dumped'} or not isinstance(row.get('EXIT_STATUS'),str) or not re.fullmatch('[0-9]{1,3}',row['EXIT_STATUS']) or not 0<=int(row['EXIT_STATUS'])<=255:raise ValueError('original_identity')
                        exits.append({'code':row['EXIT_CODE'],'status':int(row['EXIT_STATUS']),'observedAtMs':at})
                if answer['causes']:
                    answer.update(status='observed',reason='cause_observed')
                else:answer['reason']='unclassified_original_refusal'
                unknown=answer['unclassifiedRefusals']
                answer['unclassifiedMessageSha256']=unknown[0]['messageSha256'] if len(unknown)==1 else None
                # Preserve the legacy scalar only when it is unambiguous; it
                # does not establish which refusal caused transaction exit.
                if len(exits)==1 and answer['causes']:answer['exit']=exits[0]
        if snapshot()!=before:raise ValueError('original_changed')
        remaining()
    except (OSError,ValueError,TypeError,KeyError,UnicodeError,subprocess.SubprocessError) as error:
        reason={'original_identity':'journal_identity_unproved','original_bound':'journal_bound',
                'original_journal':'journal_unavailable','original_changed':'binding_changed',
                'Recovery witness output refused':'journal_bound'}.get(str(error),'binding_changed' if answer['bindingSha256'] else 'binding_unproved')
        if isinstance(error,(TimeoutError,subprocess.TimeoutExpired)):reason='deadline_exhausted'
        answer.update(status='unknown',reason=reason,causes=[],exit=None,unclassifiedRefusals=[],unclassifiedMessageSha256=None)
    finally:
        for fd in opened:os.close(fd)
    if len(json.dumps(answer).encode())>8192:
        answer.update(status='unknown',reason='journal_bound',causes=[],exit=None,unclassifiedRefusals=[],unclassifiedMessageSha256=None)
    return validate_original_announcement(answer,request)


def original_announcement_remote(request, root_fd):
    if os.geteuid()!=0:raise ValueError('Root read custody required')
    fd=os.open(ORIGINAL_ANNOUNCEMENT_GENERATION,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:return original_announcement_evidence(request,root_fd,fd)
    finally:os.close(fd)


RETAINED_REFUSAL_GENERATIONS = Path('/usr/local/lib/club-arena/engine-control-generations')
RETAINED_REFUSAL_SOURCES = {'engine-release-seal.py': 'a2b0ade844ea99a5ff67cdb423470fe7788f345ea572a422a385d8946079bed1', 'engine-release-transaction.sh': 'ada7432a5e441ed622307194ca82144324b9ab268e75c1f1aeb9b01bd7c90ac2'}
# Earlier exact producer pairs whose generations may still hold retained receipts.
RETAINED_REFUSAL_PRIOR_SOURCES = ({'engine-release-seal.py': '6d9486c9a2878d35a34b6e85486f0de98c316eef7fe435e7c6b187762654722a', 'engine-release-transaction.sh': 'ea68ac095c770b6b68bc1497b671aa2a07d6758a8600cbbe6cfd6b2afdcf68d8'}, {'engine-release-seal.py': '6d9486c9a2878d35a34b6e85486f0de98c316eef7fe435e7c6b187762654722a', 'engine-release-transaction.sh': '6f8f97ec738ec390a1dfe43d3259f7eba372f45a94c4c1f7c6e10bac7441a8ff'}, {'engine-release-seal.py': 'f0b2eccc5d959775c6e7a31f343e34784b19dd226403f077f69a6ce7742b0dca', 'engine-release-transaction.sh': 'ea68ac095c770b6b68bc1497b671aa2a07d6758a8600cbbe6cfd6b2afdcf68d8'}, {'engine-release-seal.py': 'f0b2eccc5d959775c6e7a31f343e34784b19dd226403f077f69a6ce7742b0dca', 'engine-release-transaction.sh': '6f8f97ec738ec390a1dfe43d3259f7eba372f45a94c4c1f7c6e10bac7441a8ff'}, {'engine-release-seal.py': '9549707d94830466e5692195dc5fb13bc8ce6bc74cd907def05b4ce56de352a0', 'engine-release-transaction.sh': '6f8f97ec738ec390a1dfe43d3259f7eba372f45a94c4c1f7c6e10bac7441a8ff'}, {'engine-release-seal.py': '9549707d94830466e5692195dc5fb13bc8ce6bc74cd907def05b4ce56de352a0', 'engine-release-transaction.sh': '2e554293f754a6ccfe25d3837eb3126300cfe3b02813fd8b853cf6ee24bd4a3d'}, {'engine-release-seal.py': 'ce0c52cd371fbdcaf5a4cf517c842785a2c2c510219eb41768b3cd20f96a0629', 'engine-release-transaction.sh': 'ae99d03b5a5a49dbfc2752b83a888b9023426bcabd17953a5513a61b7cb574b3'}, {'engine-release-seal.py': '6d9486c9a2878d35a34b6e85486f0de98c316eef7fe435e7c6b187762654722a', 'engine-release-transaction.sh': '8fd8b95c6a7f82c13188d8f5a138232311a63877d2dc7926b46697c80ba007a8'}, {'engine-release-seal.py': 'cb4ed66a84137a27d2bc60c881cd93c2d66a2e1d0fe8e1418f5e85444a5aad8d', 'engine-release-transaction.sh': 'd37a9841525cec1988776d7fd58a8a0e202cf2169c5dc5bdba54247a28fcbe54'}, {'engine-release-seal.py': 'ce5adc8a00d88fa7bfe9c920fa159d856b167cb5970bf87894c9343bc47026df', 'engine-release-transaction.sh': '62db8761bc19e02679a0e9ff5ed0f7546a1ef6b7dc0a25c1fe265676a8d0c55f'}, {'engine-release-seal.py': '3d274baa02daf0f712adb58fd07e6af5c2b20c95935f6d5267bbe96cd51d5fc9', 'engine-release-transaction.sh': 'b45578d56e64f88ef049fa67ae42a991f99f3fc2fc57ac1ea118964900c413f2'}, {'engine-release-seal.py': '3d274baa02daf0f712adb58fd07e6af5c2b20c95935f6d5267bbe96cd51d5fc9', 'engine-release-transaction.sh': 'b2fdc84cc055d1748ea60fa98c4499df6be902c852f0a2047d3f57db91540f51'}, {'engine-release-seal.py': '77cbdeb026226f81bf08c89ba6e3155a19732b41d4f2c6266a2edd8ac4b87b65', 'engine-release-transaction.sh': '5ce8139229cfc1f21ee8021443544620ff5e5a4b9bad596ce1ed258e665dd72a'}, {'engine-release-seal.py': '77cbdeb026226f81bf08c89ba6e3155a19732b41d4f2c6266a2edd8ac4b87b65', 'engine-release-transaction.sh': 'c24856a454b6e2dd5b4cd4e2ee64d4e63aa3a9e17e5bc01f8d3b48acd63c38fa'}, {'engine-release-seal.py': '9398a7f6405155c51c8c186a3ea1511df3b23a2eb5eab0582503bf10bb959c39', 'engine-release-transaction.sh': 'f1761406a70cc4cf33a9af5ad442cd6bebdc8013c8c0ed6da02abf0609bdb43c'}, {'engine-release-seal.py': '866fb5768ca4601ede835dbb00eb4e0201c7b8600a0aff1ada2e3e47d499af31', 'engine-release-transaction.sh': '8bee89606d740fb70c2f0497129a778c1d416e6845900a2c4bb98f367bcd2459'}, {'engine-release-seal.py': '866fb5768ca4601ede835dbb00eb4e0201c7b8600a0aff1ada2e3e47d499af31', 'engine-release-transaction.sh': '5030242fc9316e95f131e48e1f54065a1d9ea8b2b98bbe1b7fc0f0cd94011023'}, {'engine-release-seal.py': '97f431290609ecd8bc98365106e4305b3126d6b4d5d66bdb8ffdd8fc5afd6fd3', 'engine-release-transaction.sh': '3f89c21a745fc3e8e67a665bd5a59dd233e1658c0134a124116f2ad129edb19f'}, {'engine-release-seal.py': '19dd08a79ee7a901a480c1be7186696945d16968269479145af9c54a714b3767', 'engine-release-transaction.sh': '3f89c21a745fc3e8e67a665bd5a59dd233e1658c0134a124116f2ad129edb19f'}, {'engine-release-seal.py': 'b84df4915135fc92f5274ea30f736645b5f92d5917b277a8c23d8374255c8b65', 'engine-release-transaction.sh': 'a08d7524f56122d8791f3644d073eb8561460de2bb5be834aaaf79f64bf19b38'}, {'engine-release-seal.py': 'b84df4915135fc92f5274ea30f736645b5f92d5917b277a8c23d8374255c8b65', 'engine-release-transaction.sh': 'f56dabab5c9c0759cd8bee5f853e1ee9ae11d2881c30b64f27743e0f20d327a2'}, {'engine-release-seal.py': 'b84df4915135fc92f5274ea30f736645b5f92d5917b277a8c23d8374255c8b65', 'engine-release-transaction.sh': '3bd36c65b0cb781c98b78cb0cf7ef6649f4ad96f465f51b274f82b071ce724f8'}, {'engine-release-seal.py': 'a3717bfc44fb34be9f51e63aed7811f9f088682ad281b5a68233c0fec6eaac6b', 'engine-release-transaction.sh': 'db4d35dd199fb158d45eb0dba8ed59196f01fc2d773d4491d6ea2545f53b5de7'}, {'engine-release-seal.py': 'a3717bfc44fb34be9f51e63aed7811f9f088682ad281b5a68233c0fec6eaac6b', 'engine-release-transaction.sh': 'b0a4d874ac09d8cbfc62f76363fecf51f30fea9776882018bdfd5439477ac321'}, {'engine-release-seal.py': 'b84df4915135fc92f5274ea30f736645b5f92d5917b277a8c23d8374255c8b65', 'engine-release-transaction.sh': '649bf9be5dc2d9faefff0246c5d02697553dae15fbaab9007a0cf9809f196569'}, {'engine-release-seal.py': '3d3df8c1bdde2fcab57244ef96b22f3142a6d5de6b1de0a21127603e82955893', 'engine-release-transaction.sh': 'b0a4d874ac09d8cbfc62f76363fecf51f30fea9776882018bdfd5439477ac321'}, {'engine-release-seal.py': '3d3df8c1bdde2fcab57244ef96b22f3142a6d5de6b1de0a21127603e82955893', 'engine-release-transaction.sh': '4a010b80f0cae83debbee369818547b5b71c6b51257c982ab013326e024317b7'}, {'engine-release-seal.py': '8f86d5e9110680bd7249ec42ebe7804cf335538a0deb61cf27f16ce15881ed25', 'engine-release-transaction.sh': '1d447cf5b97ae75c882393f9eecd27bff3e6170aaa158dd7b6b62e44abf4a82e'}, {'engine-release-seal.py': '8f86d5e9110680bd7249ec42ebe7804cf335538a0deb61cf27f16ce15881ed25', 'engine-release-transaction.sh': 'e091deaf259b14942eae4b38474d176bcf1a6390b43bcf8298e1b3afa7fdcd2d'}, {'engine-release-seal.py': 'e1c55ba89ec422c7c5d4e12fb7e85a7c4e72c93a05055bec3d8953a209b3b4a8', 'engine-release-transaction.sh': '5f2cc4ce2b4cc30e20a8de1a3009edd9fc84820c96b4c43b9c966ac900a09ae4'}, {'engine-release-seal.py': '96246b6746ba08679976d6e58d0d85371b852bda1e953b5205b0c34685c17320', 'engine-release-transaction.sh': '02072ebfd4033e95d5f508d9fc0889c3173b946f5cb609673f93105df1ab9372'}, {'engine-release-seal.py': '30ed56ff28837bf00241068832f3a5523d47934fb4ad6a3d65d181496eb6a6b2', 'engine-release-transaction.sh': 'f9da5c30b6410c443e003dffd8ec19fbb51107c3f3f094532bd07739303acc30'}, {'engine-release-seal.py': 'f3f600898a9a5f65ea91ac98541dc96fd894601549eb2f0c307702ba8a4af416', 'engine-release-transaction.sh': 'f9da5c30b6410c443e003dffd8ec19fbb51107c3f3f094532bd07739303acc30'}, {'engine-release-seal.py': 'a251962cfe34185e77129d26616fe8388de325be5c1749d3525afe024740105d', 'engine-release-transaction.sh': '32e7eafc93ccb8cfc004f9500e1672037d984cccd5261cd78a5fd30717574fd4'}, {'engine-release-seal.py': '03f157461531022cabcc8d4717471e9eb390d9aaefcfbbf8c22fcbfbc485f98f', 'engine-release-transaction.sh': 'b20b26de91f036f6c489e6c8f4f81188f6f7372225da59ef63f670da8ad3e79f'}, {'engine-release-seal.py': 'e87f4a57560c3fbaa91e8140765a48a8e1d20b664e4c398f51dd115680e5269a', 'engine-release-transaction.sh': 'b20b26de91f036f6c489e6c8f4f81188f6f7372225da59ef63f670da8ad3e79f'}, {'engine-release-seal.py': '025bdf3449641efc8ba4dc39eb630bdc0514eeca30c641656006de0ff846ddcf', 'engine-release-transaction.sh': '445e1cef986d2263a14c43bbac4c27324ed4b92efa9a26dac1228cbbfb09b1d7'}, {'engine-release-seal.py': '4c7813f94ca1841fcb7b578e5bceef2f60eab4a0b8f5071b9e20a1bfd1280baf', 'engine-release-transaction.sh': '29706387141140b0fa0e50660c71bf39acfdc8a26cc8a0a1eddd301843990a16'}, {'engine-release-seal.py': '19f778cc22a726a9dbefa5b3335d2d5c4c8afac6331f37b1e642d7ec7b99e3b0', 'engine-release-transaction.sh': '1d3bf99dd5af2f2d17538d531e5e9a93833f0dab84d1befb16264b0f7351585f'}, {'engine-release-seal.py': 'dabf92dee1f94ab913d8a0256c908b3b08afa932ec6b16eb7159293ec891c83e', 'engine-release-transaction.sh': 'a7d1f08ae6100bb8bfccf3e909c9b5f3bee6f06b79a9c2e8aa4d8e0ce43d7b4d'}, {'engine-release-seal.py': '7488417f35c516553f7043bf2f2232e8451aec616f51164bb0891640a137f854', 'engine-release-transaction.sh': '8d59fad03e9b91022e5fc7e6f34f2c075d4fd04523a7788932dad4abd27571c9'}, {'engine-release-seal.py': 'fbdf248655b9e667c533fd66530b2cc5dd2ff60b358abba25e8c5d799b92ecdb', 'engine-release-transaction.sh': '91d81ff1727e97e6af019a567928003c656660c03639922af66c2b33cf6b9942'}, {'engine-release-seal.py': '75a25c53109a0fdf90f099ff557b0085c291f34bce14098b8067be0be55aa539', 'engine-release-transaction.sh': '6df9bd032fb98cf4b545c55ce0b977f6a60dcefc30942c311f6c213629befeb3'}, {'engine-release-seal.py': '1b7e9b3fd4bc0ab6e4a4f7c637d64b4a1baec85a1aa3282738f468949e1d324b', 'engine-release-transaction.sh': '7166ae49b5af375d345133c21fa799bc39564ecba9a841a2e422d9d1eca559c9'}, {'engine-release-seal.py': 'd6e05e44bd74b0dd8a8ea48b1450bf9e5f9ac126bf41ec73704f49fddf9b7238', 'engine-release-transaction.sh': '250019330356d1f9f6c281f6ca0710105386117dfecb4e08ae594e825f1e2df0'}, {'engine-release-seal.py': '99016f6fef2648e6b1305ca3268505bc28e27158bbce5d1ff3c164cc5d6d47bd', 'engine-release-transaction.sh': '443ad06819c0640930984de8f02250a86315512c266d8fa5af62ead710cb3ad0'}, {'engine-release-seal.py': '705a8205c199927ad8740db59ab65440697ab62f33a69ce814f04a230a41599d', 'engine-release-transaction.sh': '2fb85fe48d598c108509aec346b30fb16741fa5680e42f8241db684f8992ef57'}, {'engine-release-seal.py': '8e1b00a89bfa31ba3adf9349d1991bb2a42662dcd26d36b1cb7857271722ffa4', 'engine-release-transaction.sh': '49174d703271b34f3cc6fe41c447034969354765eb90121ced43f552140750d7'}, {'engine-release-seal.py': 'f15f35fdf3d52faf5db4ca29fa2837aad55850913db96b66033b253d51994fea', 'engine-release-transaction.sh': '7201c5c286706bc26a91bfae7b5da78653fe11d909e88e21238488b276dcf4f5'}, {'engine-release-seal.py': '3d8db8cdbcc05eca50c35066de46e7be1b7891b40e38de50beb864d52264123a', 'engine-release-transaction.sh': '27f510d16e86643c3eaabc76b4770d4dce9c29affedb2ab3c758c2287d60e9d2'}, {'engine-release-seal.py': '1f35d61c952c407f772c130a88efad9389d38005408bfd1cec8622ee1f599a26', 'engine-release-transaction.sh': 'b46647d251b9b09bea5f9f43b7afee5c206d4e7302dde524717c3fb2a642cd74'}, {'engine-release-seal.py': '84367bbf78549393f93acde213205e890e48a6261d9f5aff2ce00b1989bc14eb', 'engine-release-transaction.sh': '15ba929d92ccdb41387a26f071e555297b0e3bc541dbb15fa8a7f983fd02b98d'}, {'engine-release-seal.py': '87b2d16baec8baec4bb6021585187e9ddd56a1bdc0693880cc41f36a1c71071c', 'engine-release-transaction.sh': 'b4a2df9b78e761af33213beec5a5bd92efc232af588e77ba606e22b2d0898598'}, {'engine-release-seal.py': 'e8ffdfdf13a3f0561b6e88cf257a816fe04099d9a2607d3bd5820958e433e74d', 'engine-release-transaction.sh': 'b4a2df9b78e761af33213beec5a5bd92efc232af588e77ba606e22b2d0898598'}, {'engine-release-seal.py': '9dd5af7d2ca439123ef544d5dbbed2371217ba68d2f73583495d8beda412836a', 'engine-release-transaction.sh': 'b4a2df9b78e761af33213beec5a5bd92efc232af588e77ba606e22b2d0898598'}, {'engine-release-seal.py': 'fba911defc4333ef1174d476d4d8ee5a4ab59f387da5cd509d9f06bc7dff1e6e', 'engine-release-transaction.sh': 'b4a2df9b78e761af33213beec5a5bd92efc232af588e77ba606e22b2d0898598'}, {'engine-release-seal.py': '7eaf13546f34662811b30f79ba0a13064152b9dd2e8cec55781c911aa55bd406', 'engine-release-transaction.sh': 'b4a2df9b78e761af33213beec5a5bd92efc232af588e77ba606e22b2d0898598'}, {'engine-release-seal.py': '16f0362fe3c1f98cda43fda79c95f3da44a5730603308bcacd6af5cf61959b36', 'engine-release-transaction.sh': 'deca228b0efb68f7fe77392a5687ae32cf98be90ec149ae2122dd8e708c23ef7'}, {'engine-release-seal.py': 'aef80b431c43323aef11b49b935868b36a50559239b8431516a4921c66abf020', 'engine-release-transaction.sh': '4fcd917118ae8c713841486d259fdb078f8507570d3d9269f39779ee8a76bcce'}, {'engine-release-seal.py': 'c28ef0e19f4800486aa62c872888bfb188edb536a150d53ddee3d889259a3880', 'engine-release-transaction.sh': '782488ebc82534f9969475f8011cc0c9a6cc0d52af0037da561b86e4ff5ae7b2'}, {'engine-release-seal.py': '9581d18bfa9239e60a3e56006e0fc98d5cec7330cad470206dd5be9e90c09945', 'engine-release-transaction.sh': '1f94edc134460b2e5f8c39efae9ad7874ee34c1987bb623172b63495bbe7da20'}, {'engine-release-seal.py': 'cfbbda54abfe076d84311d1abe13312389a9fe04073d08eeca1c289ddc21391c', 'engine-release-transaction.sh': 'b93772401547b0c3f507e877c9d0a1dc2003538a2c0ca7dfa0c6f3114300b0d4'}, {'engine-release-seal.py': 'ca61422f49711b2ebc52d5bb7a89436549f3407042bdd8398da5ad5ae2c69e7a', 'engine-release-transaction.sh': 'dc109af56ee97342fa4b875b9286cf451cbfada423cf07bbc6682310a7b30919'}, {'engine-release-seal.py': 'c77cab71aa057c1eb8fef394fd8ab8019a6c9afc5e584ea9363b0c427d7276a6', 'engine-release-transaction.sh': '3d3971417b5b2448861d5bee1fe73ad56fceaf5b79330f3ce73547eb3822edb4'}, {'engine-release-seal.py': '33e121d205b9b2fd93ddd568864023186b4f3f3aea5ffab7d07cbd8e38f7ca48', 'engine-release-transaction.sh': 'ba0b05d3f2e538bbf8c50da7302dd2207b3295fa8009b3652cb7a3c18e62c3a5'}, {'engine-release-seal.py': 'f79e8facae0a669e133db36c4fe1ef66fa1af77afed290e225d1dbbbaaab7eeb', 'engine-release-transaction.sh': '3a154ce91c69db0793a849f2fab3a49dad155953ef8a01d12d96adb31a39d4bf'}, {'engine-release-seal.py': '0f8c6e686e06f1b7ea804751c76f7ca41bf24bb1db62fb6ed7ad4095001b6057', 'engine-release-transaction.sh': '40a3062e60aa1fa77229d39d1df5b82654bc509181ab1d2a93126d8ad6994dc0'}, {'engine-release-seal.py': '5e45d6c8220fa8eaa8ee78e33a1f3d460196e2c33add4117b8c64a267f6ea2b0', 'engine-release-transaction.sh': 'ba6be214988e5b4b3017dc18aa5790b2982c2607818b417c814d66bc9e2d4ef1'}, {'engine-release-seal.py': '71c005a7c35436c1b2dc06e792ba416c5193ae5da9a1e8ceeea2751fb1e69e38', 'engine-release-transaction.sh': 'dc170a69df90bc679d8d7287f9cc1f1b7e91f8adc3ec1205f7cd6a10b01c2be0'}, {'engine-release-seal.py': 'e190831c6f16e9a65a4015c3d0b7ce24a92ffa4f0a150b035cd612b7ea814001', 'engine-release-transaction.sh': 'bdb9a9e3b20e1f413350b302d8310c60a39e928a30f61070f0098e388249080f'}, {'engine-release-seal.py': 'e190831c6f16e9a65a4015c3d0b7ce24a92ffa4f0a150b035cd612b7ea814001', 'engine-release-transaction.sh': '730c8b6b0d281010ff37ece866891c753eec4b4e3e8de18f6da53e8f2f33f8b5'}, {'engine-release-seal.py': 'd60a35f850fb4401d6026d6de3eaf25f6253fbed2ca5bc0f20eb1b51d8f8a6d1', 'engine-release-transaction.sh': '42d98124311abd2620eb8f59fcec4583ef7825e99904b74135c561ff998b47da'}, {'engine-release-seal.py': 'eb546c790504d1fd35f740dba75324a9a674b7f87c9f47e453882bcecc6f46a5', 'engine-release-transaction.sh': '68df2b71546fc1ab8664b79b3062841a02d0ee185ca4e756bdd9d44abff4599a'}, {'engine-release-seal.py': '23a7026fb510d68e4a888196d46a51f5e962555a6cc3353ff7eef89cf1c85c30', 'engine-release-transaction.sh': '50b2540ef2d1027f1f0cde6775e155a0af4a3eab04c462f76c236385ad2cadea'}, {'engine-release-seal.py': '23a7026fb510d68e4a888196d46a51f5e962555a6cc3353ff7eef89cf1c85c30', 'engine-release-transaction.sh': '3d63b32e58ec5105f629fa757747902b6c1541380dcdd523eb454ec6c04789d4'}, {'engine-release-seal.py': 'a2b0ade844ea99a5ff67cdb423470fe7788f345ea572a422a385d8946079bed1', 'engine-release-transaction.sh': '1c311a5970ee967ff75920e779da8d23363979542ed1ec87d0f4b035dc647289'}, {'engine-release-seal.py': 'a2b0ade844ea99a5ff67cdb423470fe7788f345ea572a422a385d8946079bed1', 'engine-release-transaction.sh': '27800ea9a17943dbf18c4c1321e5f65ea653cee8047ae63d4e40803fd8ffcb19'}, {'engine-release-seal.py': 'a2b0ade844ea99a5ff67cdb423470fe7788f345ea572a422a385d8946079bed1', 'engine-release-transaction.sh': '460ef02c69ad9e8bb9d45a6c7b6810037ce32c4bdfb951a8e8c3e71f0b7bd3c4'}, {'engine-release-seal.py': 'a2b0ade844ea99a5ff67cdb423470fe7788f345ea572a422a385d8946079bed1', 'engine-release-transaction.sh': '710e0ea92f2ae3182d35d6e859470f87352de5316007f7bb7ed533829f81726b'}, {'engine-release-seal.py': 'a2b0ade844ea99a5ff67cdb423470fe7788f345ea572a422a385d8946079bed1', 'engine-release-transaction.sh': '5471174adf29400ae4e9c9f834bbb40c749bd0748db6eb339599cd488c734cf7'})
RETAINED_REFUSAL_SCHEMA = 'retained-first-refusal-observation/v1'


def retained_refusal_profile(source_fd):
    """Select one exact known producer pair; any other bytes refuse as before."""
    def digest(name):
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=source_fd)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 1048576:
                raise ValueError('retained diagnostic source metadata')
            return hashlib.sha256(os.read(fd, 1048577)).hexdigest()
        finally:
            os.close(fd)
    actual = {name: digest(name) for name in RETAINED_REFUSAL_SOURCES}
    for profile in (RETAINED_REFUSAL_SOURCES,) + RETAINED_REFUSAL_PRIOR_SOURCES:
        if actual == profile:
            return profile
    raise ValueError('retained diagnostic source changed')

def diagnostic_read(path: Path, *, private: bool = True) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & (0o077 if private else 0o022) or info.st_size > 1048576):
            raise ValueError("unsafe diagnostic input")
        data = os.read(fd, 1048577)
        after = os.fstat(fd)
        stamp = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
        if len(data) != info.st_size or stamp(info) != stamp(after):
            raise ValueError("diagnostic input changed")
        return data
    finally:
        os.close(fd)


def diagnostic_json(data: bytes) -> Any:
    def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError("duplicate diagnostic JSON key")
            value[key] = item
        return value
    def nonfinite(value: str) -> NoReturn:
        raise ValueError("nonfinite diagnostic JSON")
    return json.loads(data, object_pairs_hook=unique, parse_constant=nonfinite)


def diagnostic_shell_state(raw: dict[str, Any]) -> dict[str, Any]:
    bounds = {"checkpointRequired": 1, "drainedCutover": 1, "prepared": 1,
              "mutationStarted": 1, "lockHeld": 1, "checkpointBudgetSeconds": 300,
              "checkpointWorkMs": 300000, "certificateExitStatus": 255,
              "breakEndEpoch": 9999999999}
    if raw.get("checkpointProfile") == "eed-240s-certified-release-v1":
        if raw.get("predecessorSha") != EED:
            raise ValueError("certified diagnostic predecessor differs")
        bounds.update(checkpointBudgetSeconds=320, checkpointWorkMs=260000)
    if set(raw) != set(bounds) | {"checkpointProfile", "predecessorSha"}:
        raise ValueError("invalid diagnostic shell state fields")
    result = {}
    for key, bound in bounds.items():
        value = raw[key]
        if value == "UNKNOWN":
            result[key] = value
        elif (type(value) is int or isinstance(value, str) and value.isdecimal()) and 0 <= int(value) <= bound:
            result[key] = int(value)
        else:
            raise ValueError("invalid bounded diagnostic shell state")
    if raw["checkpointProfile"] not in ("UNKNOWN", "legacy-40s-v1", "eed-80s-v1", "eed-240s-certified-release-v1"):
        raise ValueError("invalid checkpoint profile")
    if raw["predecessorSha"] != "UNKNOWN" and not SHA.fullmatch(str(raw["predecessorSha"])):
        raise ValueError("invalid diagnostic predecessor")
    return {**result, "checkpointProfile": raw["checkpointProfile"], "predecessorSha": raw["predecessorSha"]}


def diagnostic_validate(existing: Any, value: dict[str, Any]) -> dict[str, Any]:
    if (not isinstance(existing, dict) or set(existing) != set(value)
            or existing.get("schema") != value["schema"]
            or existing.get("diagnosticOnly") is not True
            or existing.get("binding") != value["binding"]):
        raise ValueError("conflicting or unreadable original diagnostic")
    if (not re.fullmatch(r"[0-9a-f]{32}", str(existing.get("invocationId", "")))
            or not isinstance(existing.get("observedAt"), str)):
        raise ValueError("invalid existing diagnostic envelope")
    if datetime.datetime.fromisoformat(existing["observedAt"]).utcoffset() is None or datetime.datetime.fromisoformat(existing["observedAt"]).utcoffset().total_seconds() != 0:
        raise ValueError("diagnostic timestamp has no zone")
    if value["schema"] == "engine-release-first-refusal/v1":
        if (existing.get("origin") not in ("die", "err", "exit")
                or type(existing.get("exitCode")) is not int or not 1 <= existing["exitCode"] <= 255
                or existing.get("signal") != "UNKNOWN"
                or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}|UNKNOWN", str(existing.get("stage", "")))
                or type(existing.get("sourceLine")) is not int
                or existing["sourceLine"] < 0
                or (existing["sourceLine"] == 0 and existing.get("sourceLineSha256") is not None)
                or (existing["sourceLine"] > 0 and not re.fullmatch(r"[0-9a-f]{64}", str(existing.get("sourceLineSha256", ""))))
                or existing.get("command") != "SOURCE_LINE_ONLY_NOT_ARGV"
                or not isinstance(existing.get("knownStateDigests"), dict)
                or set(existing["knownStateDigests"]) != {"seal", "checkpointIntent", "breakDeadline", "awaitingCertificate"}
                or any(v is not None and v != "UNKNOWN" and not re.fullmatch(r"[0-9a-f]{64}", str(v)) for v in existing["knownStateDigests"].values())
                or existing.get("checkpointPath") != value["checkpointPath"]
                or not isinstance(existing.get("shellState"), dict)
                or not isinstance(existing.get("predecessor"), dict)
                or not isinstance(existing.get("certificate"), dict)):
            raise ValueError("invalid original diagnostic schema")
        shell_state = diagnostic_shell_state(existing["shellState"])
        source = diagnostic_read(Path(value["binding"]["generation"]) / "engine-release-transaction.sh", private=False)
        source_lines = source.splitlines()
        line = existing["sourceLine"]
        if (hashlib.sha256(source).hexdigest() != value["binding"]["transactionSha256"]
                or line > len(source_lines)
                or line > 0 and existing["sourceLineSha256"] != hashlib.sha256(source_lines[line - 1]).hexdigest()
                or existing["shellState"] != shell_state):
            raise ValueError("retained refusal source or state mismatch")
        if (existing["predecessor"] != {"selectedSha": shell_state["predecessorSha"], "sealSha256": existing["knownStateDigests"]["seal"]}
                or existing["certificate"] != {"exitStatus": shell_state["certificateExitStatus"], "breakEndEpoch": shell_state["breakEndEpoch"],
                   "deadlineSha256": existing["knownStateDigests"]["breakDeadline"], "awaitingMarkerSha256": existing["knownStateDigests"]["awaitingCertificate"]}):
            raise ValueError("invalid original diagnostic schema")
    elif (existing.get("terminalObservation") != value["terminalObservation"]
          or existing.get("invocationId") != value["invocationId"]):
        raise ValueError("invalid attempt diagnostic schema")
    return existing


def retained_refusal_remote(request, root_fd):
    deadline = time.monotonic() + 5
    def check():
        if time.monotonic() >= deadline:
            raise ValueError('retained diagnostic deadline')
    identity = lambda x: (x.st_dev,x.st_ino,x.st_size,x.st_mtime_ns,x.st_ctime_ns,x.st_uid,x.st_mode)
    generation = RETAINED_REFUSAL_GENERATIONS / request['controlSha']
    parent_fd = os.open(RETAINED_REFUSAL_GENERATIONS,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    parent_stat = os.fstat(parent_fd)
    if parent_stat.st_uid != os.geteuid() or parent_stat.st_mode&0o022:
        os.close(parent_fd);raise ValueError('retained generation parent custody')
    source_fd = os.open(request['controlSha'],os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent_fd)
    source_directory_stat = os.fstat(source_fd)
    directory_fd = os.open('engine-release-diagnostics',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=root_fd)
    try:
        directory = os.fstat(directory_fd)
        if source_directory_stat.st_uid != os.geteuid() or source_directory_stat.st_mode&0o022:
            raise ValueError('retained generation custody')
        if directory.st_uid != os.geteuid() or stat.S_IMODE(directory.st_mode) != 0o700:
            raise ValueError('retained diagnostic private directory')
        sources = {}
        source_stats = {}
        profile = retained_refusal_profile(source_fd)
        for name, expected in profile.items():
            check()
            fd = os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=source_fd)
            try:
                before = os.fstat(fd)
                if not stat.S_ISREG(before.st_mode) or before.st_uid != os.geteuid() or before.st_mode&0o022 or before.st_size>1048576:
                    raise ValueError('retained diagnostic source metadata')
                raw = os.read(fd,1048577)
                if len(raw)!=before.st_size or identity(before)!=identity(os.fstat(fd)) or hashlib.sha256(raw).hexdigest()!=expected:
                    raise ValueError('retained diagnostic source changed')
                sources[name]=raw;source_stats[name]=identity(before)
            finally:os.close(fd)
        receipt_bytes=0
        def read(name,schema):
            nonlocal receipt_bytes
            check()
            value,raw=read_json(directory_fd,name,private=True,with_bytes=True,limit=8192)
            receipt_bytes+=len(raw)
            if receipt_bytes>8192:raise ValueError('retained combined receipt bound')
            expected_binding={'runId':request['runKey'],'targetSha':request['releaseSha'],'controlSha':request['controlSha'],
                'generation':str(generation),'transactionSha256':profile['engine-release-transaction.sh'],
                'producerSha256':profile['engine-release-seal.py']}
            binding=value.get('binding')
            if not isinstance(binding,dict) or set(binding)!=set(expected_binding)|{'requestSha256','pinSha256'} or any(binding.get(k)!=v for k,v in expected_binding.items()) or any(not re.fullmatch('[0-9a-f]{64}',str(binding[k])) for k in ('requestSha256','pinSha256')):
                raise ValueError('retained diagnostic binding')
            if schema=='engine-release-first-refusal/v1':
                fields={'schema','diagnosticOnly','binding','invocationId','observedAt','origin','stage','exitCode','signal','sourceLine','sourceLineSha256','command','knownStateDigests','checkpointPath','shellState','predecessor','certificate'}
                if value.get('checkpointPath')!=str(STATE_ROOT/'engine-release-requests'/(request['runKey']+'.legacy-checkpoint-intent')):
                    raise ValueError('retained diagnostic checkpoint binding')
            else:fields={'schema','diagnosticOnly','binding','invocationId','observedAt','terminalObservation'}
            if set(value)!=fields:raise ValueError('retained diagnostic fields')
            expected={**value,'schema':schema,'diagnosticOnly':True,'binding':expected_binding|{k:binding[k] for k in ('requestSha256','pinSha256')}}
            if schema=='engine-release-attempt/v1':expected['terminalObservation']='UNKNOWN_UNTIL_FIRST_REFUSAL_OR_CANONICAL_RESULT'
            diagnostic_validate(value,expected)
            return value,hashlib.sha256(raw).hexdigest()
        try:first,first_digest=read(request['runKey']+'.first-refusal.json','engine-release-first-refusal/v1')
        except FileNotFoundError:first,first_digest=None,None
        attempts=[]
        if first:
            attempt,digest=read(request['runKey']+'.attempt-'+first['invocationId']+'.json','engine-release-attempt/v1')
            if attempt['invocationId']!=first['invocationId'] or attempt['binding']!=first['binding']:
                raise ValueError('retained original attempt binding')
            attempts=[(attempt,digest)]
        for name in profile:
            check()
            if identity(os.stat(name,dir_fd=source_fd,follow_symlinks=False))!=source_stats[name]:raise ValueError('retained source bookend changed')
        if identity(os.fstat(directory_fd))!=identity(directory):raise ValueError('retained directory changed')
        if (identity(os.fstat(parent_fd))!=identity(parent_stat) or identity(os.fstat(source_fd))!=identity(source_directory_stat)
                or identity(os.stat(request['controlSha'],dir_fd=parent_fd,follow_symlinks=False))!=identity(source_directory_stat)):
            raise ValueError('retained generation directory changed')
        answer={'schema':RETAINED_REFUSAL_SCHEMA,'readOnly':True,**request,'diagnosticOnly':True,
            'observation':'first_refusal_observed' if first else 'unknown_no_first_refusal',
            'refusalObservedAtMs':int(datetime.datetime.fromisoformat(first['observedAt']).timestamp()*1000) if first else None,
            'firstRefusalSha256':first_digest,'attemptCount':len(attempts),'attemptDigests':[digest for _,digest in attempts],
            'bindingSha256':routine_digest(first['binding']) if first else None,
            'invocationSha256':hashlib.sha256(first['invocationId'].encode()).hexdigest() if first else None,
            'origin':first['origin'] if first else None,'stage':first['stage'] if first else None,
            'exitCode':first['exitCode'] if first else None,'signal':'UNKNOWN',
            'sourceLine':first['sourceLine'] if first else None,'sourceLineSha256':first['sourceLineSha256'] if first else None,
            'shellState':first['shellState'] if first else None,'knownStateDigests':first['knownStateDigests'] if first else None,
            'predecessor':first['predecessor'] if first else None,'certificate':first['certificate'] if first else None,
            'absenceMeans':'UNKNOWN; diagnostic evidence never supplies release authority'}
        check()
        if len(json.dumps(answer).encode())>8192:raise ValueError('retained diagnostic export bound')
        return validate_retained_refusal(answer,request)
    finally:
        os.close(directory_fd);os.close(source_fd);os.close(parent_fd)


def validate_retained_refusal(value,request):
    fields={'schema','readOnly','mode','runKey','releaseSha','controlSha','diagnosticOnly','observation','refusalObservedAtMs','firstRefusalSha256','attemptCount','attemptDigests','bindingSha256','invocationSha256','origin','stage','exitCode','signal','sourceLine','sourceLineSha256','shellState','knownStateDigests','predecessor','certificate','absenceMeans'}
    if not isinstance(value,dict) or set(value)!=fields or value['schema']!=RETAINED_REFUSAL_SCHEMA or value['readOnly'] is not True or value['diagnosticOnly'] is not True or any(value[k]!=v for k,v in request.items()) or value['signal']!='UNKNOWN' or value['absenceMeans']!='UNKNOWN; diagnostic evidence never supplies release authority':raise ValueError('retained diagnostic export')
    if type(value['attemptCount']) is not int or not 0<=value['attemptCount']<=1 or not isinstance(value['attemptDigests'],list) or len(value['attemptDigests'])!=value['attemptCount'] or any(not re.fullmatch('[0-9a-f]{64}',str(x)) for x in value['attemptDigests']):raise ValueError('retained attempt export')
    if value['observation']=='unknown_no_first_refusal':
        if any(value[k] is not None for k in ('refusalObservedAtMs','firstRefusalSha256','bindingSha256','invocationSha256','origin','stage','exitCode','sourceLine','sourceLineSha256','shellState','knownStateDigests','predecessor','certificate')):raise ValueError('retained unknown export')
    elif value['observation']=='first_refusal_observed':
        timestamp(value['refusalObservedAtMs'])
        if value['attemptCount']<1 or any(not re.fullmatch('[0-9a-f]{64}',str(value[k])) for k in ('firstRefusalSha256','bindingSha256','invocationSha256')) or value['origin'] not in ('die','err','exit') or type(value['exitCode']) is not int or not 1<=value['exitCode']<=255 or not re.fullmatch('[A-Za-z_][A-Za-z0-9_]{0,127}|UNKNOWN',str(value['stage'])) or type(value['sourceLine']) is not int or not 0<=value['sourceLine']<=100000:raise ValueError('retained observed export')
        if value['sourceLine']==0 and value['sourceLineSha256'] is not None or value['sourceLine']>0 and not re.fullmatch('[0-9a-f]{64}',str(value['sourceLineSha256'])):raise ValueError('retained source export')
        if diagnostic_shell_state(value['shellState'])!=value['shellState']:raise ValueError('retained state export')
        digests=value['knownStateDigests']
        if not isinstance(digests,dict) or set(digests)!={'seal','checkpointIntent','breakDeadline','awaitingCertificate'} or any(x is not None and x!='UNKNOWN' and not re.fullmatch('[0-9a-f]{64}',str(x)) for x in digests.values()):raise ValueError('retained digest export')
        if value['predecessor']!={'selectedSha':value['shellState']['predecessorSha'],'sealSha256':digests['seal']} or value['certificate']!={'exitStatus':value['shellState']['certificateExitStatus'],'breakEndEpoch':value['shellState']['breakEndEpoch'],'deadlineSha256':digests['breakDeadline'],'awaitingMarkerSha256':digests['awaitingCertificate']}:raise ValueError('retained trace export')
    else:raise ValueError('retained observation export')
    return value


def selection(value):
    if isinstance(value,dict) and value.get('mode')=='retained_first_refusal':
        if set(value)!={'mode','runKey','releaseSha','controlSha'} or not isinstance(value['runKey'],str) or not RUN.fullmatch(value['runKey']) or any(not isinstance(value[k],str) or not SHA.fullmatch(value[k]) for k in ('releaseSha','controlSha')):
            raise ValueError('Exact retained diagnostic binding required')
        return dict(value)
    if isinstance(value,dict) and value.get("mode")=="original_announcement_cause":
        if value!=ORIGINAL_ANNOUNCEMENT_REQUEST:raise ValueError("Exact original announcement required")
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'failed_routine_custody':
        if value != FAILED_CUSTODY_REQUEST: raise ValueError('Exact failed routine custody required')
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'canonical_routine_owner':
        if value != ROUTINE_REQUEST: raise ValueError('Exact failed routine owner read required')
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'intake_staging_records':
        if value != INTAKE_REQUEST: raise ValueError('Exact failed intake required')
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'active_control_inventory':
        if value != CONTROL_REQUEST: raise ValueError('Exact failed intake required')
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'native_scale_composition_records':
        if value != COMPOSITION_SCALE_REQUEST: raise ValueError('Exact failed composition operation required')
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'native_scale_records':
        if value != SCALE_REQUEST:
            raise ValueError('Exact original scale operation required')
        return dict(value)
    if isinstance(value, dict) and value.get('mode') == 'current_serving_inspector_role':
        if (set(value) != {'mode', 'releaseSha', 'instanceId'}
                or value['releaseSha'] != EED
                or not isinstance(value['instanceId'], str)
                or not re.fullmatch(r'1-[0-9a-f]{8}', value['instanceId'])):
            raise ValueError('Exact current serving identity required')
        return dict(value)
    if (not isinstance(value, dict) or set(value) not in ({'runKey', 'releaseSha'}, {'runKey', 'releaseSha', 'mode'})
            or ('mode' in value and value['mode'] not in {'pending_transaction', 'legacy_checkpoint_inspector', 'main_inspector_retirement', 'cancellation_records'})):
        raise ValueError('Exact existing release identity required')
    if not isinstance(value['runKey'], str) or not RUN.fullmatch(value['runKey']):
        raise ValueError('Invalid run key')
    if not isinstance(value['releaseSha'], str) or not SHA.fullmatch(value['releaseSha']):
        raise ValueError('Invalid release SHA')
    return dict(value)


def timestamp(value):
    if type(value) is not int or not 946684800000 <= value < 4102444800000:
        raise ValueError('Invalid persisted timestamp')
    return value


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate persisted field')
        result[key] = value
    return result


def read_json(directory_fd, name, private=False, with_bytes=False, limit=MAX_BYTES):
    """Fixed relative file, no links, bounded bytes, unchanged inode/time/size."""
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    try:
        before = os.fstat(fd)
        if before.st_size > limit:
            raise ValueError('Persisted evidence file size refused')
        if (not stat.S_ISREG(before.st_mode)
                or (private and (before.st_uid != os.geteuid() or stat.S_IMODE(before.st_mode) != 0o600))):
            raise ValueError('Persisted evidence file refused')
        chunks, size = [], 0
        while size <= limit:
            part = os.read(fd, min(65536, limit + 1 - size))
            if not part:
                break
            chunks.append(part); size += len(part)
        raw = b''.join(chunks)
        after = os.fstat(fd)
        identity = lambda row: (row.st_dev, row.st_ino, row.st_size, row.st_mtime_ns, row.st_ctime_ns, row.st_uid, row.st_mode)
        if identity(before) != identity(after) or len(raw) != before.st_size or len(raw) > limit:
            raise ValueError('Persisted evidence changed')
        value = json.loads(raw, object_pairs_hook=unique_object)
        if not isinstance(value, dict):
            raise ValueError('Persisted evidence is not an object')
        return (value, raw) if with_bytes else value
    finally:
        os.close(fd)


def observation(request, window, result):
    request = selection(request)
    if not isinstance(window, dict) or set(window) != {'runId', 'sha', 'announcedAt', 'cause'}:
        raise ValueError('Recovery reservation fields refused')
    if window['runId'] != request['runKey'] or window['sha'] != request['releaseSha']:
        raise ValueError('Recovery reservation identity differs')
    if not isinstance(window['cause'], str) or window['cause'] not in CAUSES:
        raise ValueError('Unqualified recovery cause')
    announced = timestamp(window['announcedAt'])
    if not isinstance(result, dict) or type(result.get('schema')) is not int or result['schema'] != 1:
        raise ValueError('Completed release schema differs')
    if result.get('runId') != request['runKey'] or result.get('sha') != request['releaseSha']:
        raise ValueError('Completed release identity differs')
    if result.get('result') != 'sealed':
        raise ValueError('Recovery requires this run to have sealed its release')
    # engine-release-seal.py stores completedAt in epoch SECONDS, whereas
    # reserve-recovery-window stores announcedAt in epoch MILLISECONDS.
    completed_seconds = result.get('completedAt')
    if type(completed_seconds) is not int or not 946684800 <= completed_seconds < 4102444800:
        raise ValueError('Invalid sealed-result timestamp')
    completed = completed_seconds * 1000
    # A reservation alone is not consumed admission. Require this exact run's
    # seal inside its two-minute lead plus five-minute recovery countdown.
    if not announced + 120000 <= completed <= announced + 420000:
        raise ValueError('Seal did not complete inside this recovery window')
    return {
        'schema': SCHEMA, 'readOnly': True, **request,
        'cause': window['cause'], 'announcedAtMs': announced,
        'freezeAtMs': announced + 120000, 'windowEndsAtMs': announced + 420000,
        'sealedAtMs': completed,
        'evidenceBasis': 'exact_run_sealed_inside_its_existing_reserved_window',
        # The reservation records a class, not the health/deadline witness
        # which selected it. Never turn that class into policy-admission proof.
        'emergencyBasisStatus': 'unknown_not_retained_in_selected_receipts',
        'emergencyBasis': None,
    }



INVOCATION = re.compile(r'^[0-9a-f]{32}$')
REASON_PREFIX = '[engine-release-transaction] off-cycle recovery window reason: '


def validated_basis(value, request, window, result):
    """Only the original completion invocation, not later replays or another run."""
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {'invocationId', 'observedAtMs', 'signs'}:
        raise ValueError('Recovery witness fields refused')
    original = result.get('completionRuntime')
    invocations = result.get('invocationIds')
    invocation = value['invocationId']
    if (not isinstance(original, dict) or original.get('invocationId') != invocation
            or not isinstance(invocations, list) or not 1 <= len(invocations) <= 8
            or any(not isinstance(item, str) or not INVOCATION.fullmatch(item) for item in invocations)
            or len(set(invocations)) != len(invocations) or invocation not in invocations):
        raise ValueError('Recovery witness invocation differs')
    observed = timestamp(value['observedAtMs'])
    # The producer logs immediately after its fsynced reservation and before
    # the two-minute announcement lead ends. No hour-wide journal selection.
    if not window['announcedAt'] <= observed <= window['announcedAt'] + 120000:
        raise ValueError('Recovery witness time differs')
    signs = value['signs']
    allowed = {'breaksSinceRestartCertified', 'liveness', 'wholeFleetStalled',
               'tournamentManagersQuarantined'}
    if window['cause'] != 'engine-degraded' or not isinstance(signs, dict) or not signs or not set(signs) <= allowed:
        raise ValueError('Recovery witness cause differs')
    for key, item in signs.items():
        if key == 'liveness':
            valid = item == 'dead'
        elif key == 'wholeFleetStalled':
            valid = item is True
        else:
            minimum = 1 if key == 'breaksSinceRestartCertified' else 100
            valid = type(item) is int and minimum <= item <= 2147483647
        if not valid:
            raise ValueError('Recovery witness sign refused')
    return dict(value)


def reason_from_rows(raw, request, window, result):
    if len(raw) > 8192:
        raise ValueError('Recovery witness output refused')
    lines = raw.splitlines()
    if not lines:
        return None
    if len(lines) != 1:
        raise ValueError('Ambiguous recovery witness')
    row = json.loads(lines[0], object_pairs_hook=unique_object)
    fields = {'MESSAGE', '_SYSTEMD_INVOCATION_ID', '_SYSTEMD_UNIT', '__REALTIME_TIMESTAMP',
              '__CURSOR', '__MONOTONIC_TIMESTAMP', '_BOOT_ID'}
    sequence_fields = {'__SEQNUM', '__SEQNUM_ID'}
    if not isinstance(row, dict) or set(row) not in (fields, fields | sequence_fields):
        raise ValueError('Recovery journal fields refused')
    # systemd v254+ adds this PAIR even with --output-fields. Admit only its
    # exact native profile, validate uint64/ID, then discard it with metadata.
    if sequence_fields <= set(row):
        if (not isinstance(row['__SEQNUM'], str)
                or not re.fullmatch(r'[1-9][0-9]{0,19}', row['__SEQNUM'])
                or int(row['__SEQNUM']) > 18446744073709551615
                or not isinstance(row['__SEQNUM_ID'], str)
                or not INVOCATION.fullmatch(row['__SEQNUM_ID'])):
            raise ValueError('Recovery journal sequence metadata refused')
    # Both native profiles add these fields; never export native metadata.
    if (not isinstance(row['_BOOT_ID'], str) or not INVOCATION.fullmatch(row['_BOOT_ID'])
            or not isinstance(row['__MONOTONIC_TIMESTAMP'], str)
            or not re.fullmatch(r'[0-9]{1,20}', row['__MONOTONIC_TIMESTAMP'])
            or not isinstance(row['__CURSOR'], str)
            or not re.fullmatch(r'[a-z]=[0-9a-f]+(?:;[a-z]=[0-9a-f]+){1,9}', row['__CURSOR'])
            or len(row['__CURSOR']) > 512):
        raise ValueError('Recovery journal metadata refused')
    invocation = result['completionRuntime']['invocationId']
    if row['_SYSTEMD_INVOCATION_ID'] != invocation or row['_SYSTEMD_UNIT'] != 'club-arena-engine-release-v1@' + request['runKey'] + '.service':
        raise ValueError('Recovery journal ownership differs')
    stamp = row['__REALTIME_TIMESTAMP']
    if not isinstance(stamp, str) or not re.fullmatch(r'[0-9]{16}', stamp):
        raise ValueError('Recovery journal timestamp refused')
    message = row['MESSAGE']
    prefix = REASON_PREFIX + 'engine-degraded '
    if not isinstance(message, str) or not message.startswith(prefix) or len(message) > 400:
        raise ValueError('Recovery journal literal differs')
    signs = {}
    for token in message[len(prefix):].split(','):
        if token == 'wholeFleetStalled':
            key, value = token, True
        elif token == 'liveness=dead':
            key, value = 'liveness', 'dead'
        else:
            match = re.fullmatch(r'(breaksSinceRestartCertified|tournamentManagersQuarantined)=([1-9][0-9]{0,9})', token)
            if not match:
                raise ValueError('Recovery journal sign refused')
            key, value = match[1], int(match[2])
        if key in signs:
            raise ValueError('Duplicate recovery witness sign')
        signs[key] = value
    return validated_basis({'invocationId': invocation, 'observedAtMs': int(stamp) // 1000,
                            'signs': signs}, request, window, result)



def bounded_journal(args, *, absolute_deadline=None, byte_limit=8192):
    # Finite native read: max 8KiB plus sentinel, five seconds, no raw file.
    process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    raw = b''
    deadline = time.monotonic() + 5
    if absolute_deadline is not None:
        deadline = min(deadline, absolute_deadline)
    if type(byte_limit) is not int or not 0 <= byte_limit <= 8192:
        process.kill(); process.wait(timeout=2); process.stdout.close()
        raise ValueError('Recovery witness output refused')
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not selector.select(remaining):
                    raise subprocess.TimeoutExpired(args, 5)
                part = os.read(process.stdout.fileno(), min(4096, byte_limit + 1 - len(raw)))
                if not part:
                    break
                raw += part
                if len(raw) > byte_limit:
                    raise ValueError('Recovery witness output refused')
        returncode = process.wait(timeout=max(0.001, deadline - time.monotonic()))
        return subprocess.CompletedProcess(args, returncode, stdout=raw)
    finally:
        if process.poll() is None:
            process.kill()
        process.wait(timeout=2)
        process.stdout.close()


def retained_reason(request, window, result):
    original = result.get('completionRuntime')
    invocations = result.get('invocationIds')
    if window['cause'] != 'engine-degraded' or not isinstance(original, dict) or not isinstance(invocations, list):
        return None
    invocation = original.get('invocationId')
    if not isinstance(invocation, str) or not INVOCATION.fullmatch(invocation):
        raise ValueError('Original recovery invocation refused')
    # Validate membership before calling any host process.
    validated_basis({'invocationId': invocation, 'observedAtMs': window['announcedAt'],
                     'signs': {'liveness': 'dead'}}, request, window, result)
    args = ['journalctl', '--no-pager', '--output=json',
            '--output-fields=MESSAGE,_SYSTEMD_INVOCATION_ID,_SYSTEMD_UNIT,__REALTIME_TIMESTAMP',
            '--lines=2', '--grep=^\\[engine-release-transaction\\] off-cycle recovery window reason: ',
            '--since=@' + str(window['announcedAt'] // 1000),
            '--until=@' + str((window['announcedAt'] + 120000) // 1000 + 1),
            '_SYSTEMD_INVOCATION_ID=' + invocation,
            '_SYSTEMD_UNIT=club-arena-engine-release-v1@' + request['runKey'] + '.service']
    try:
        # Fixed two-row/8KiB protocol; never export journal stderr or raw rows.
        reply = bounded_journal(args)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if reply.returncode:
        return None
    return reason_from_rows(reply.stdout, request, window, result)



PENDING_SCHEMA = 'existing-release-pending-observation/v7'
PENDING_RECOVERY_STATUSES = ('accepted', 'active', 'pending', 'busy', 'expired',
                             'use_hourly', 'unavailable', 'unknown')
PENDING_RECOVERY_CATEGORIES = {
    'recovery_newer_owner', 'recovery_inspector_unproved',
    'recovery_reservation_unestablished', 'recovery_rate_limited',
} | {'recovery_announcement_' + status for status in PENDING_RECOVERY_STATUSES}
PENDING_ENTRY_CATEGORIES = {'lightning_hold_recorded', 'lightning_hold_released', 'lightning_hold_unknown', 'lightning_hold_timeout', 'lightning_hold_helper_unavailable',
    'legacy_entry_admitted', 'legacy_entry_locked', 'legacy_entry_checkpoint',
    'legacy_entry_completed', 'legacy_entry_countdown_refused', 'legacy_entry_checkpoint_refused'}
PENDING_CATEGORIES = {'certificate_shut', 'candidate_budget_missed',
                      'locked_budget_missed', 'legacy_entry_deferred',
                      'certificate_also_shut', 'rollback_readiness_completed',
                      'rollback_certificate_lost', 'weekly_owner_active',
                      'inflight_evidence_unavailable', 'mutation_lock_unavailable',
                      'mutation_lock_deadline', 'hands_in_air', 'expired_announced_runtime_refused',
                      'announcement_only_recovery_retained', 'immutable_request_expired'} | PENDING_RECOVERY_CATEGORIES | PENDING_ENTRY_CATEGORIES
# Compact, closed v3 certificate tuple: [remainingMs, unparkedTables,
# handsInFlightTotal, reasonCounts]. reasonCounts follows this order, with
# one final count of UNRECOGNIZED KEYS; private/future names never leave host.
# None retains original None/absent fields. A None details tuple means the
# literal's details could not be qualified, never an empty or quiet gate.
PENDING_REASON_ORDER = (
    'f06_preparation_unresolved', 'f06_preparation_stuck', 'cards_in_air',
    'accounting_unconfirmed', 'accounting_pending', 'bank_park_write_incomplete',
    'stopped_bank_custody_unreadable', 'stopped_bank_custody_unwritten',
    'stopped_bank_custody_unconfirmed', 'stopped_bank_custody_stuck', 'unknown',
    'time_bank_accounting_pending', 'time_bank_accounting_unconfirmed',
    'live_time_banks_retained', 'hand_preparation_pending',
)


def pending_integer(value):
    return type(value) is int and 0 <= value <= 9007199254740991


def pending_reason_counts(text):
    tree = ast.parse(text, mode='eval').body
    if isinstance(tree, ast.Constant) and tree.value is None:
        return None
    if not isinstance(tree, ast.Dict) or len(tree.keys) > 32:
        raise ValueError('Pending literal reasons refused')
    keys = [ast.literal_eval(key) for key in tree.keys]
    values = [ast.literal_eval(value) for value in tree.values]
    if (any(type(key) is not str for key in keys) or len(set(keys)) != len(keys)
            or any(not pending_integer(value) for value in values)):
        raise ValueError('Pending literal reasons refused')
    counts = dict(zip(keys, values))
    return [counts.get(key, 0) for key in PENDING_REASON_ORDER] + [
        sum(key not in PENDING_REASON_ORDER for key in keys)]


def pending_certificate_details(message, also=False):
    prefix = r'\[engine-release-transaction\] the restart certificate is '
    pattern = (prefix + r'also shut: unparkedTables=(None|[0-9]+) unparkedReasons=(.+)'
               if also else prefix + r'shut with ([0-9]+)ms of the break left: '
               r'unparkedTables=(None|[0-9]+) unparkedReasons=(.+) handsInFlightTotal=(None|[0-9]+)')
    match = re.fullmatch(pattern, message)
    if not match:
        return None
    try:
        remaining, unparked, reasons, hands = ((None, *match.groups(), None)
                                              if also else match.groups())
        scalar = lambda value: None if value in (None, 'None') else int(value)
        result = [scalar(remaining), scalar(unparked), scalar(hands), pending_reason_counts(reasons)]
        validate_pending_details('certificate_also_shut' if also else 'certificate_shut', result)
        return result
    except (SyntaxError, ValueError, TypeError, RecursionError):
        return None


def pending_recovery_category(message):
    # Existing producer literals only. Validate, then discard every source,
    # run, cause and announcement timestamp. These signs grant no authority.
    prefix = r'\[engine-release-transaction\] '
    if re.fullmatch(prefix + r'newer release [0-9a-f]{40} \(run [1-9][0-9]{0,19}(?:-[1-9][0-9]{0,3})?\) is in flight and owns any off-cycle window; this release waits for the scheduled break', message):
        return 'recovery_newer_owner'
    fixed = {
        '[engine-release-transaction] legacy inspector absence is not proved; no recovery window requested and no inspector was touched': 'recovery_inspector_unproved',
        '[engine-release-transaction] recovery announcement reservation could not be established; no window was announced, waiting for the scheduled break': 'recovery_reservation_unestablished',
    }
    if message in fixed:
        return fixed[message]
    cause = (r'(?:owner-ordered [a-z0-9][a-z0-9-]{0,63}|engine-degraded '
             r'(?:liveness=dead(?:,wholeFleetStalled)?(?:,tournamentManagersQuarantined=[1-9][0-9]*)?'
             r'|wholeFleetStalled(?:,tournamentManagersQuarantined=[1-9][0-9]*)?'
             r'|tournamentManagersQuarantined=[1-9][0-9]*))')
    if re.fullmatch(prefix + r'off-cycle window wanted \(' + cause + r'\) but one was already announced in the last hour; waiting for the scheduled break', message):
        return 'recovery_rate_limited'
    match = re.fullmatch(prefix + r'fixed recovery announcement ([1-9][0-9]{12}): ('
                         + '|'.join(PENDING_RECOVERY_STATUSES)
                         + r'); existing certificate and rollback budget remain required', message)
    if match:
        try:
            timestamp(int(match.group(1)))
        except ValueError:
            return None
        return 'recovery_announcement_' + match.group(2)
    return None


def pending_entry_category(message):
    # Existing producers only. Numeric values and transport errors stay private;
    # the exact invocation-bound journal timestamp is the ordering witness.
    if re.fullmatch(r'\[engine-release-lightning-hold\] Lightning hold recorded: [0-9]+ owned, [0-9]+ foreign, [0-9]+ refused', message):
        return 'lightning_hold_recorded'
    if re.fullmatch(r'\[engine-release-lightning-hold\] Lightning hold released: [0-9]+ owned Cluster\(s\)', message):
        return 'lightning_hold_released'
    if message.startswith('[engine-release-lightning-hold] UNKNOWN: '):
        return 'lightning_hold_unknown'
    if re.fullmatch(r'\[engine-release-transaction\] WARN: the Lightning hold answered UNKNOWN \(exit (124|137)\); it is retried on the next pass', message):
        return 'lightning_hold_timeout'
    if re.fullmatch(r'\[engine-release-transaction\] WARN: the Lightning hold answered UNKNOWN \(exit [0-9]+\); it is retried on the next pass', message):
        return 'lightning_hold_unknown'
    if re.fullmatch(r'\[engine-release-transaction\] WARN: the Lightning hold helper could not run \(exit (126|127)\); Lightning was NEVER ASKED to pause this pass and the census guard decides on its own', message):
        return 'lightning_hold_helper_unavailable'
    match = re.fullmatch(r'\[engine-release-transaction\] legacy entry phase=(admitted|locked|checkpoint|completed|refused) reason=(verified|countdown_refused|checkpoint_refused) elapsedEntryMs=[0-9]+ remainingEntryMs=-?[0-9]+ remainingWindowMs=-?[0-9]+', message)
    if match:
        phase, reason = match.groups()
        if phase == 'refused' and reason in {'countdown_refused', 'checkpoint_refused'}:
            return 'legacy_entry_' + reason
        if phase != 'refused' and reason == 'verified':
            return 'legacy_entry_' + phase
    return None


def validate_pending_details(category, details):
    if details is None:
        return
    if not isinstance(details, list):
        raise ValueError('Pending details refused')
    if category in {'certificate_shut', 'certificate_also_shut'}:
        if (len(details) != 4 or any(value is not None and not pending_integer(value) for value in details[:3])
                or (category == 'certificate_shut' and details[0] is None)
                or (category == 'certificate_also_shut' and (details[0] is not None or details[2] is not None))):
            raise ValueError('Pending certificate details refused')
        reasons = details[3]
        if reasons is not None and (not isinstance(reasons, list)
                or len(reasons) != len(PENDING_REASON_ORDER) + 1
                or any(not pending_integer(value) for value in reasons)):
            raise ValueError('Pending reason counts refused')
        return
    lengths = {'candidate_budget_missed': 2, 'locked_budget_missed': 2,
               'rollback_readiness_completed': 3, 'rollback_certificate_lost': 3,
               'hands_in_air': 2}
    if category not in lengths or len(details) != lengths[category] or any(not pending_integer(value) for value in details):
        raise ValueError('Pending numeric details refused')


def pending_legacy_intent(request, directory, control):
    # Only an exact-file ENOENT is absence AT THESE READS. Never permission to
    # retry a one-shot or proof that it did not exist earlier. No native probe.
    try:
        value = inspector_intent(request, directory)
    except FileNotFoundError:
        return {'status': 'absent_at_read', 'code': None}, None
    except (OSError, ValueError, UnicodeError):
        return {'status': 'unknown', 'code': 'evidence_unavailable'}, None
    if value['controlSha'] != control:
        return {'status': 'unknown', 'code': 'binding_refused'}, None
    return {'status': 'bound_at_read', 'code': None}, json.dumps(value, sort_keys=True)


def validate_pending_intent(value):
    if (not isinstance(value, dict) or set(value) != {'status', 'code'}
            or not isinstance(value['status'], str)
            or (value['code'] is not None and not isinstance(value['code'], str))
            or (value['status'], value['code']) not in {
                ('absent_at_read', None), ('bound_at_read', None),
                ('unknown', 'not_read'), ('unknown', 'evidence_unavailable'),
                ('unknown', 'binding_refused'), ('unknown', 'changed_during_read')}):
        raise ValueError('Pending intent export refused')


def read_lines(directory_fd, name, optional=False):
    """Same bounded immutable-file protocol as JSON, without exporting raw text."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    except FileNotFoundError:
        if optional:
            return None
        raise
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_size > 4096
                or before.st_uid != os.geteuid() or stat.S_IMODE(before.st_mode) != 0o600):
            raise ValueError('Pending metadata refused')
        raw = os.read(fd, 4097)
        after = os.fstat(fd)
        identity = lambda row: (row.st_dev, row.st_ino, row.st_size, row.st_mtime_ns, row.st_ctime_ns, row.st_uid, row.st_gid, row.st_mode)
        if identity(before) != identity(after) or len(raw) != before.st_size:
            raise ValueError('Pending metadata changed')
        return raw.decode('utf-8').splitlines()
    finally:
        os.close(fd)


def pending_unit(request):
    unit = 'club-arena-engine-release-v1@' + request['runKey'] + '.service'
    reply = bounded_journal(['systemctl', 'show', unit, '--no-pager',
        '--property=ActiveState,SubState,InvocationID'])
    if reply.returncode:
        raise ValueError('Pending unit unavailable')
    rows = reply.stdout.decode('ascii').splitlines()
    pairs = [row.split('=', 1) for row in rows]
    if len(pairs) != 3 or any(len(pair) != 2 for pair in pairs):
        raise ValueError('Pending unit refused')
    values = unique_object(pairs)
    if set(values) != {'ActiveState', 'SubState', 'InvocationID'}:
        raise ValueError('Pending unit fields refused')
    answer = {'activeState': values['ActiveState'], 'subState': values['SubState'],
              'invocationId': values['InvocationID']}
    validate_pending_unit(answer)
    return answer


def validate_pending_unit(value):
    if (not isinstance(value, dict) or set(value) != {'activeState', 'subState', 'invocationId'}
            or value['activeState'] not in {'active', 'activating', 'reloading', 'inactive', 'failed', 'deactivating'}
            or value['subState'] not in {'running', 'start', 'start-pre', 'start-post', 'exited',
                'dead', 'failed', 'auto-restart', 'stop', 'stop-sigterm', 'stop-sigkill', 'stop-post', 'final-sigterm', 'final-sigkill'}
            or not isinstance(value['invocationId'], str) or not INVOCATION.fullmatch(value['invocationId'])):
        raise ValueError('Pending unit identity refused')


def validate_pending_child(value):
    if (not isinstance(value, dict) or set(value) != {'status', 'processClass', 'argvSha256'}
            or value['status'] not in {'matched', 'unproven'}
            or (value['status'] == 'matched' and (value['processClass'] not in
                {'pinned_transaction', 'pinned_announcement_recovery'}
                or not isinstance(value['argvSha256'], str)
                or not re.fullmatch(r'[0-9a-f]{64}', value['argvSha256'])))
            or (value['status'] == 'unproven' and (value['processClass'] != 'unknown' or value['argvSha256'] is not None))):
        raise ValueError('Pending child export refused')


def pending_child(request, unit, control):
    """Bounded procfs identity read; no signal, command-line or path export."""
    unknown = {'status': 'unproven', 'processClass': 'unknown', 'argvSha256': None}
    try:
        deadline = time.monotonic() + 2
        name = 'club-arena-engine-release-v1@' + request['runKey'] + '.service'
        reply = inspector_command(['systemctl', 'show', name, '--no-pager',
            '--property=MainPID,ControlGroup,InvocationID'], deadline)
        values = unique_object([line.split('=', 1) for line in reply.decode('ascii').splitlines()])
        if set(values) != {'MainPID', 'ControlGroup', 'InvocationID'} or values['InvocationID'] != unit['invocationId']:
            return unknown
        pid = values['MainPID']; group = values['ControlGroup']
        if (not re.fullmatch(r'[1-9][0-9]{0,9}', pid) or int(pid) <= 1
                or not group.startswith('/system.slice/') or not group.endswith('/'+name)):
            return unknown
        def read(selected, field, limit=8192):
            return _kernel_read(KERNEL_PROC_ROOT / selected / field, limit, deadline)
        def identity(selected):
            text = read(selected, 'stat', 4096).decode('ascii')
            tail = text[text.rfind(')')+2:].split()
            return tail[1], tail[19]
        def argv(selected):
            raw = read(selected, 'cmdline')
            return raw, raw.rstrip(b'\0').decode('utf8').split('\0')
        def bash(args, wanted):
            return len(args) == len(wanted)+1 and args[0] in {'bash', '/bin/bash', '/usr/bin/bash'} and args[1:] == wanted
        parent_before = identity(pid)
        _, parent_args = argv(pid)
        if (not bash(parent_args, ['/usr/local/lib/club-arena/engine-release-unit-wrapper-v1.sh', 'start', request['runKey']])
                or read(pid, 'cgroup').decode().strip() != '0::'+group):
            return unknown
        children = read(pid, 'task/'+pid+'/children').decode('ascii').split()
        if len(children) != 1 or not re.fullmatch(r'[1-9][0-9]{0,9}', children[0]): return unknown
        child = children[0]; child_before = identity(child); raw, args = argv(child)
        if child_before[0] != pid or read(child, 'cgroup').decode().strip() != '0::'+group: return unknown
        generation = '/usr/local/lib/club-arena/engine-control-generations/'+control
        role = ('pinned_transaction' if bash(args, [generation+'/engine-release-transaction.sh', '--run-id', request['runKey']])
                else 'pinned_announcement_recovery' if bash(args, [generation+'/engine-release-recover.sh', '--run-id', request['runKey'], '--mode', 'retryable']) else None)
        if (not role or identity(pid) != parent_before or identity(child) != child_before
                or argv(child)[0] != raw or argv(pid)[1] != parent_args
                or read(pid, 'task/'+pid+'/children').decode('ascii').split() != children): return unknown
        return {'status': 'matched', 'processClass': role, 'argvSha256': hashlib.sha256(raw).hexdigest()}
    except (OSError, ValueError, IndexError, UnicodeError, subprocess.SubprocessError):
        return unknown


def pending_journal(request, unit):
    invocation = unit['invocationId']
    name = 'club-arena-engine-release-v1@' + request['runKey'] + '.service'
    reply = bounded_journal(['journalctl', '--no-pager', '--output=json', '--lines=12',
        '--output-fields=MESSAGE,_SYSTEMD_INVOCATION_ID,_SYSTEMD_UNIT,__REALTIME_TIMESTAMP',
        # Below-budget "also shut" chatter must not evict the early causal
        # refusal from the existing twelve-row selection. Absence stays unknown.
        '--grep=^(\\[engine-release-recover\\] announcement-only owner retained; no runtime restoration or terminal certification$|\\[engine-release-transaction\\] FATAL: (this run announced inside an owner window that has since expired; its runtime entry is refused|immutable release not-after epoch expired before new release mutation)$|\\[engine-release-lightning-hold\\] (Lightning hold recorded: |Lightning hold released: |UNKNOWN: )|\\[engine-release-transaction\\] (WARN: the Lightning hold |legacy entry phase=|the restart certificate is shut with |the durable table break has |the locked table break has |the legacy checkpoint entry did not fit|newer release [0-9a-f]{40} \\(run [1-9][0-9]*(-[1-9][0-9]*)?\\) is in flight and owns any off-cycle window; |legacy inspector absence is not proved; |recovery announcement reservation could not be established; |off-cycle window wanted \\(|fixed recovery announcement [1-9][0-9]{12}: |prove_rollback_readiness took |FATAL: (legacy checkpoint did not retain |could not acquire the engine mutation lock for maintenance cutover|deadline expired before maintenance cutover))|\\[engine-release-inflight-hands\\] (weekly payout owns the boundary; refusing cutover|UNKNOWN:|[0-9]+ hand\\(s\\) in the air within ))',
        '_SYSTEMD_INVOCATION_ID=' + invocation, '_SYSTEMD_UNIT=' + name])
    if reply.returncode:
        raise ValueError('Pending journal unavailable')
    signs = []
    for line in reply.stdout.splitlines():
        row = json.loads(line, object_pairs_hook=unique_object)
        if (not isinstance(row, dict) or row.get('_SYSTEMD_INVOCATION_ID') != invocation
                or row.get('_SYSTEMD_UNIT') != name):
            raise ValueError('Pending journal ownership refused')
        stamp = row.get('__REALTIME_TIMESTAMP')
        message = row.get('MESSAGE')
        if (not isinstance(stamp, str) or not re.fullmatch(r'[0-9]{16}', stamp)
                or not isinstance(message, str) or len(message) > 2048):
            raise ValueError('Pending journal shape refused')
        category = {'[engine-release-recover] announcement-only owner retained; no runtime restoration or terminal certification': 'announcement_only_recovery_retained',
                    '[engine-release-transaction] FATAL: this run announced inside an owner window that has since expired; its runtime entry is refused': 'expired_announced_runtime_refused',
                    '[engine-release-transaction] FATAL: immutable release not-after epoch expired before new release mutation': 'immutable_request_expired'}.get(message) or pending_recovery_category(message) or pending_entry_category(message)
        details = None
        # Literal producer prefixes in engine-release-transaction.sh. Unknown
        # messages remain unknown; their text never leaves the host.
        if message.startswith('[engine-release-transaction] the restart certificate is shut with '):
            category = 'certificate_shut'
            details = pending_certificate_details(message)
        elif message.startswith('[engine-release-transaction] the restart certificate is also shut: '):
            category = 'certificate_also_shut'
            details = pending_certificate_details(message, also=True)
        elif (message.startswith('[engine-release-transaction] the durable table break has ')
              and message.endswith('candidate-and-recovery budget; refusing before mutation and waiting for a later certificate')):
            category = 'candidate_budget_missed'
        elif (message.startswith('[engine-release-transaction] the locked table break has ')
              and message.endswith('candidate-and-recovery budget; waiting for a later certificate')):
            category = 'locked_budget_missed'
        elif message == '[engine-release-transaction] the legacy checkpoint entry did not fit inside this break and nothing was attempted; waiting for a later certificate':
            category = 'legacy_entry_deferred'
        elif message == '[engine-release-inflight-hands] weekly payout owns the boundary; refusing cutover':
            category = 'weekly_owner_active'
        elif message.startswith('[engine-release-inflight-hands] UNKNOWN: '):
            category = 'inflight_evidence_unavailable'
        elif message == '[engine-release-transaction] FATAL: could not acquire the engine mutation lock for maintenance cutover':
            category = 'mutation_lock_unavailable'
        elif message == '[engine-release-transaction] FATAL: deadline expired before maintenance cutover':
            category = 'mutation_lock_deadline'
        numeric = [
            ('candidate_budget_missed', r'\[engine-release-transaction\] the durable table break has ([0-9]+)ms remaining, below the ([0-9]+)ms candidate-and-recovery budget; refusing before mutation and waiting for a later certificate'),
            ('locked_budget_missed', r'\[engine-release-transaction\] the locked table break has ([0-9]+)ms remaining, below the ([0-9]+)ms candidate-and-recovery budget; waiting for a later certificate'),
            ('rollback_readiness_completed', r'\[engine-release-transaction\] prove_rollback_readiness took ([0-9]+)ms of the ([0-9]+)ms entry allowance inside the ([0-9]+)s legacy checkpoint budget'),
            ('rollback_certificate_lost', r'\[engine-release-transaction\] FATAL: legacy checkpoint did not retain the full restart certificate and ([0-9]+)ms legacy reserve \(([0-9]+)ms remaining, certificate rc ([0-9]+)\)'),
            ('hands_in_air', r'\[engine-release-inflight-hands\] ([0-9]+) hand\(s\) in the air within ([0-9]+)s - refusing the cutover:'),
        ]
        for candidate, pattern in numeric:
            match = re.fullmatch(pattern, message)
            if match:
                category = candidate
                details = [int(value) for value in match.groups()]
                try:
                    validate_pending_details(category, details)
                except ValueError:
                    details = None
                break
        if category:
            sign = {'category': category, 'observedAtMs': int(stamp) // 1000, 'details': details}
            timestamp(sign['observedAtMs'])
            signs.append(sign)
    return signs


def pending_metadata(request, rows, intent, marker, deadline):
    if (not isinstance(rows, list) or len(rows) != 6 or rows != intent
            or rows[0] != request['releaseSha']
            or rows[1] not in {
                'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/' + request['runKey'].split('-')[0],
                'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/' + request['runKey'].split('-')[0]}
            or not SHA.fullmatch(rows[4])
            or not re.fullmatch(r'[1-9][0-9]{8,9}', rows[5])):
        raise ValueError('Pending request identity refused')
    # Validate generation ownership without exporting an internal filesystem path.
    if not re.fullmatch(r'/usr/local/lib/club-arena/engine-control-generations/' + rows[4], rows[3]):
        raise ValueError('Pending generation refused')
    stamp = int(rows[5])
    timestamp(stamp * 1000)
    if marker is not None and marker != [request['releaseSha']]:
        raise ValueError('Pending marker identity refused')
    if deadline is not None and (len(deadline) != 1 or not re.fullmatch(r'[1-9][0-9]{8,9}', deadline[0])):
        raise ValueError('Pending deadline refused')
    break_deadline = int(deadline[0]) if deadline else None
    if break_deadline is not None:
        timestamp(break_deadline * 1000)
    return rows[4], stamp, break_deadline


def validate_pending_tcp(value):
    unknown_codes = {'not_read', 'command_deadline', 'command_size', 'command_nonzero',
                     'container_unproved', 'health_unproved', 'image_unproved',
                     'identity_changed', 'probe_unproved', 'evidence_unavailable'}
    if (not isinstance(value, dict) or set(value) != {'state', 'binding', 'code'}
            or any(not isinstance(value[key], str) for key in value)):
        raise ValueError('Pending TCP export refused')
    if ((value['state'], value['binding'], value['code']) not in {
            ('closed', 'matched', 'connection_refused'),
            ('listening', 'matched', 'connection_established')}
            and not (value['state'] == 'unknown' and value['binding'] == 'unproved'
                     and value['code'] in unknown_codes)):
        raise ValueError('Pending TCP export refused')


def validate_pending_owner(value, tcp):
    if (not isinstance(value, str) or value not in {'main', 'other_container_process', 'unknown'}
            or (value != 'unknown' and tcp != {'state': 'listening', 'binding': 'matched', 'code': 'connection_established'})):
        raise ValueError('Pending socket owner refused')


def validate_kernel_owner_evidence(value, owner, *, allow_not_observed=False):
    if (not isinstance(value, dict) or set(value) != {'stage', 'code'}
            or not isinstance(value['stage'], str) or value['stage'] not in KERNEL_OWNER_STAGES
            or not isinstance(value['code'], str) or value['code'] not in KERNEL_OWNER_CODES):
        raise ValueError('Kernel owner evidence refused')
    if ((value['stage'] == 'complete' or value['code'] == 'exclusive')
            != (owner != 'unknown')
            or (owner != 'unknown' and value != {'stage': 'complete', 'code': 'exclusive'})
            or (value['stage'] == 'not_observed' and (not allow_not_observed
                or value['code'] not in {'not_read', 'not_listening', 'tcp_unproved'}))
            or (value['stage'] != 'not_observed'
                and value['code'] in {'not_read', 'not_listening', 'tcp_unproved'})):
        raise ValueError('Kernel owner evidence refused')
    return value


def pending_observation(request, rows, intent, marker, deadline, unit, signs, journal_failure=None, legacy_intent=None, inspector_tcp=None, inspector_owner=None, inspector_owner_evidence=None, child=None):
    control, stamp, break_deadline = pending_metadata(request, rows, intent, marker, deadline)
    validate_pending_unit(unit)
    validate_pending_journal(signs, journal_failure)
    legacy_intent = legacy_intent if legacy_intent is not None else {'status': 'unknown', 'code': 'not_read'}
    validate_pending_intent(legacy_intent)
    inspector_tcp = inspector_tcp if inspector_tcp is not None else {'state': 'unknown', 'binding': 'unproved', 'code': 'not_read'}
    validate_pending_tcp(inspector_tcp)
    inspector_owner = inspector_owner if inspector_owner is not None else 'unknown'
    validate_pending_owner(inspector_owner, inspector_tcp)
    inspector_owner_evidence = (inspector_owner_evidence if inspector_owner_evidence is not None
                               else {'stage': 'not_observed', 'code': 'not_read'})
    validate_kernel_owner_evidence(inspector_owner_evidence, inspector_owner, allow_not_observed=True)
    child = child or {'status': 'unproven', 'processClass': 'unknown', 'argvSha256': None}
    validate_pending_child(child)
    return {'schema': PENDING_SCHEMA, 'readOnly': True, **request, 'controlSha': control,
        'requestDeadlineEpoch': stamp, 'breakDeadlineEpoch': break_deadline,
        'stage': 'awaiting_certificate_marker_retained' if marker else 'unknown_not_retained',
        'unit': unit, 'child': child, 'journalSigns': signs,
        'legacyIntent': legacy_intent,
        'inspectorTcp': inspector_tcp,
        'inspectorOwner': inspector_owner,
        'inspectorOwnerEvidence': inspector_owner_evidence,
        'journalStatus': 'unavailable' if journal_failure else 'observed',
        'journalFailure': journal_failure,
        'absenceMeans': 'unknown; bounded latest journal rows do not prove absence'}


def validate_pending_journal(signs, failure):
    if failure is None:
        validate_pending_signs(signs)
        return
    if (signs is not None or not isinstance(failure, dict)
            or set(failure) != {'phase', 'code'}
            or failure['phase'] != 'pending_journal' or not isinstance(failure['code'], str)
            or (failure['phase'], failure['code']) not in REFUSAL_CODES):
        raise ValueError('Pending journal unknown export refused')


def validate_pending_signs(signs):
    if not isinstance(signs, list) or len(signs) > 12:
        raise ValueError('Pending signs refused')
    for sign in signs:
        if (not isinstance(sign, dict) or set(sign) != {'category', 'observedAtMs', 'details'}
                or not isinstance(sign['category'], str)
                or sign['category'] not in PENDING_CATEGORIES):
            raise ValueError('Pending sign refused')
        timestamp(sign['observedAtMs'])
        validate_pending_details(sign['category'], sign['details'])


def pending_stage(stage, read):
    if stage not in PENDING_READ_STAGES:
        raise ValueError('Unqualified pending read stage')
    try:
        return read()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        if isinstance(error, ScopedRefusal):
            raise
        if stage == 'journal':
            code = ('command_deadline' if isinstance(error, subprocess.TimeoutExpired) else
                    'command_unavailable' if isinstance(error, OSError) else
                    'json_refused' if isinstance(error, json.JSONDecodeError) else
                    PENDING_JOURNAL_ERRORS.get(str(error), 'evidence_unavailable'))
            raise ScopedRefusal('pending_journal', code) from None
        absent = isinstance(error, FileNotFoundError) and stage in {
            'directory', 'request_read', 'recheck_requests'}
        raise ScopedRefusal('pending_' + stage,
                            'records_absent' if absent else 'evidence_unavailable') from None


def pending_remote(request, root_fd):
    directory = pending_stage('directory', lambda: os.open(
        'engine-release-requests', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd))
    try:
        names = [request['runKey'] + suffix for suffix in
                 ('.request', '.intent', '.awaiting-certificate', '.break-deadline')]
        read = lambda: [read_lines(directory, name, optional=index > 1) for index, name in enumerate(names)]
        before = pending_stage('request_read', read)
        pending_stage('request_binding', lambda: pending_metadata(request, *before))
        unit = pending_stage('unit', lambda: pending_unit(request))
        legacy_intent, legacy_binding = pending_legacy_intent(request, directory, before[0][4])
        child = pending_child(request, unit, before[0][4])
        journal_failure = None
        try:
            signs = pending_stage('journal', lambda: pending_journal(request, unit))
        except ScopedRefusal as error:
            if error.phase != 'pending_journal':
                raise
            signs = None
            journal_failure = {'phase': error.phase, 'code': error.code}
        # Supplemental current TCP presence needs no historical checkpoint
        # intent. Its unknown outcome never bypasses the mandatory rechecks.
        try:
            inspector_tcp, inspector_owner, inspector_owner_evidence = pending_tcp_presence(include_owner_evidence=True)
            validate_pending_tcp(inspector_tcp)
            validate_pending_owner(inspector_owner, inspector_tcp)
            validate_kernel_owner_evidence(inspector_owner_evidence, inspector_owner, allow_not_observed=True)
        except (OSError, ValueError, subprocess.SubprocessError):
            inspector_tcp = {'state': 'unknown', 'binding': 'unproved', 'code': 'evidence_unavailable'}
            inspector_owner = 'unknown'
            inspector_owner_evidence = {'stage': 'not_observed', 'code': 'tcp_unproved'}
        if (legacy_intent, legacy_binding) != pending_legacy_intent(request, directory, before[0][4]):
            legacy_intent = {'status': 'unknown', 'code': 'changed_during_read'}
        if before != pending_stage('recheck_requests', read):
            raise ScopedRefusal('pending_recheck_requests', 'evidence_unavailable')
        if unit != pending_stage('recheck_unit', lambda: pending_unit(request)):
            raise ScopedRefusal('pending_recheck_unit', 'evidence_unavailable')
        return pending_observation(request, *before, unit, signs, journal_failure, legacy_intent, inspector_tcp, inspector_owner, inspector_owner_evidence, child)
    finally:
        os.close(directory)


# Fixed TCP-only presence: one connection, no bytes sent, HTTP, WebSocket,
# evaluation, process signals or inspector lifecycle calls. The child destroys
# only its own socket. Python binds this scalar to the current stable runtime.
TCP_PRESENCE_NODE = r"""
import net from 'node:net';
let socket, timer, finished=false;
const done=(state,code)=>{
 if(finished)return;finished=true;clearTimeout(timer);
 if(socket)socket.destroy();
 console.log(JSON.stringify({state,code}));
};
timer=setTimeout(()=>done('unknown','probe_unproved'),1500);
try{
 socket=net.createConnection({host:'127.0.0.1',port:9229});
 socket.setTimeout(1000,()=>done('unknown','probe_unproved'));
 socket.once('connect',()=>done('listening','connection_established'));
 socket.once('error',error=>error.code==='ECONNREFUSED'
  ?done('closed','connection_refused'):done('unknown','probe_unproved'));
}catch{done('unknown','probe_unproved');}
"""


def pending_tcp_health(deadline):
    raw = inspector_command(['curl', '--noproxy', '*', '--silent', '--show-error', '--fail',
        '--max-time', '2', 'http://127.0.0.1:8080/health'], deadline, limit=262144)
    value = json.loads(raw, object_pairs_hook=unique_object)
    source = value.get('releaseSha') if isinstance(value, dict) else None
    if (not isinstance(value, dict) or value.get('running') is not True
            or value.get('status') != 'ok' or not isinstance(source, str)
            or not SHA.fullmatch(source) or value.get('version') != source[:8]
            or not isinstance(value.get('instanceId'), str)
            or not re.fullmatch('1-[0-9a-f]{8}', value['instanceId'])):
        raise ValueError('Pending TCP health unproved')
    return {'source': source, 'instance': value['instanceId']}


KERNEL_PROC_ROOT = Path('/proc')
KERNEL_INSPECTOR_PORT = 9229
KERNEL_OWNER_STAGES = {'not_observed', 'identity', 'members', 'process_stat', 'namespace',
    'listeners', 'descriptors', 'recheck_process', 'recheck_members', 'recheck_listeners',
    'snapshot', 'complete'}
KERNEL_OWNER_CODES = {'not_read', 'not_listening', 'tcp_unproved', 'unsupported',
    'unproved', 'unavailable', 'permission_denied', 'changed', 'ambiguous', 'bound',
    'deadline', 'command_failed', 'invalid_encoding', 'exclusive'}


class KernelOwnerFailure(ValueError):
    def __init__(self, stage, code):
        if stage not in KERNEL_OWNER_STAGES or code not in KERNEL_OWNER_CODES:
            raise ValueError('Kernel owner evidence refused')
        self.evidence = {'stage': stage, 'code': code}
        super().__init__('Kernel owner observation unproved')


def _kernel_error_code(error):
    # Project a closed vocabulary only. Native messages, paths and process
    # names never become exported diagnostic text.
    if isinstance(error, subprocess.TimeoutExpired):
        return 'deadline'
    if isinstance(error, PermissionError):
        return 'permission_denied'
    if isinstance(error, FileNotFoundError):
        return 'changed'
    if isinstance(error, UnicodeError):
        return 'invalid_encoding'
    if isinstance(error, ScopedRefusal):
        return {'command_deadline': 'deadline', 'command_size': 'bound',
                'command_nonzero': 'command_failed'}.get(error.code, 'unavailable')
    if isinstance(error, OSError):
        return 'unavailable'
    return {
        'Inspector native unavailable': 'command_failed',
        'Inspector read deadline': 'deadline',
        'Inspector read size': 'bound',
        'Kernel owner deadline': 'deadline',
        'Kernel owner file bound': 'bound',
        'Kernel owner socket bound': 'bound',
        'Kernel owner descriptor bound': 'bound',
        'Kernel owner listener ambiguous': 'ambiguous',
        'Kernel owner descriptor ambiguous': 'ambiguous',
        'Kernel owner namespace differs': 'changed',
        'Kernel owner process changed': 'changed',
        'Kernel owner snapshot changed': 'changed',
    }.get(str(error), 'unproved')


def _kernel_observe(stage, operation):
    try:
        return operation()
    except KernelOwnerFailure:
        raise
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise KernelOwnerFailure(stage, _kernel_error_code(error)) from None


def _kernel_deadline(deadline):
    if time.monotonic() >= deadline:
        raise ValueError('Kernel owner deadline')


def _kernel_read(path, limit, deadline):
    _kernel_deadline(deadline)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        chunks = bytearray()
        while True:
            _kernel_deadline(deadline)
            part = os.read(fd, min(4096, limit + 1 - len(chunks)))
            if not part:
                return bytes(chunks)
            chunks.extend(part)
            if len(chunks) > limit:
                raise ValueError('Kernel owner file bound')
    finally:
        os.close(fd)


def _kernel_members(identity, deadline):
    _kernel_deadline(deadline)
    raw = inspector_command(['docker', 'top', identity['container'], '-eo', 'pid'],
                            deadline, limit=4096).decode('ascii').splitlines()
    if (not raw or raw[0].strip() != 'PID' or not 1 <= len(raw) - 1 <= 256):
        raise ValueError('Kernel owner members unproved')
    members = tuple(line.strip() for line in raw[1:])
    if (any(not re.fullmatch(r'[1-9][0-9]{0,9}', pid) for pid in members)
            or len(set(members)) != len(members) or identity['hostPid'] not in members):
        raise ValueError('Kernel owner members unproved')
    return tuple(sorted(members, key=int))


def _kernel_pid_stat(pid, deadline):
    if not isinstance(pid, str) or not re.fullmatch(r'[1-9][0-9]{0,9}', pid):
        raise ValueError('Kernel owner process unproved')
    raw = _kernel_read(KERNEL_PROC_ROOT / pid / 'stat', 4096, deadline)
    prefix, separator, tail = raw.rpartition(b')')
    fields = tail.split()
    # Field22 is starttime; the private comm field can itself contain spaces
    # or parentheses, so never split the whole proc record on whitespace.
    if (not separator or not prefix.startswith(pid.encode('ascii') + b' (') or len(fields) < 20
            or not re.fullmatch(rb'[0-9]{1,20}', fields[19])):
        raise ValueError('Kernel owner process unproved')
    return fields[19].decode('ascii')


def _kernel_listeners(main_pid, deadline):
    selected = set()
    for family in ('tcp', 'tcp6'):
        raw = _kernel_read(KERNEL_PROC_ROOT / main_pid / 'net' / family,
                           131072, deadline).decode('ascii')
        lines = raw.splitlines()
        if not lines or 'inode' not in lines[0]:
            raise ValueError('Kernel owner sockets unproved')
        for line in lines[1:]:
            _kernel_deadline(deadline)
            fields = line.split()
            if len(fields) < 10:
                raise ValueError('Kernel owner sockets unproved')
            endpoint = fields[1].split(':')
            if (len(endpoint) != 2 or not re.fullmatch(r'[0-9A-Fa-f]{4}', endpoint[1])
                    or not re.fullmatch(r'[0-9A-Fa-f]{2}', fields[3])):
                raise ValueError('Kernel owner sockets unproved')
            if int(endpoint[1], 16) == KERNEL_INSPECTOR_PORT and fields[3].upper() == '0A':
                if not re.fullmatch(r'[1-9][0-9]{0,19}', fields[9]):
                    raise ValueError('Kernel owner sockets unproved')
                selected.add(fields[9])
                if len(selected) > 8:
                    raise ValueError('Kernel owner socket bound')
    if len(selected) != 1:
        raise ValueError('Kernel owner listener ambiguous')
    return next(iter(selected))


def _socket_owner_snapshot(identity, deadline, budget=None):
    budget = budget if budget is not None else {'fds': 0}
    stage = 'members'
    try:
        members = _kernel_members(identity, deadline)
        main = identity['hostPid']
        processes = []
        namespace = None
        for pid in members:
            stage = 'process_stat'
            _kernel_deadline(deadline)
            started = _kernel_pid_stat(pid, deadline)
            stage = 'namespace'
            network = os.readlink(KERNEL_PROC_ROOT / pid / 'ns' / 'net')
            if not re.fullmatch(r'net:\[[1-9][0-9]{0,19}\]', network):
                raise ValueError('Kernel owner namespace unproved')
            if namespace is None:
                namespace = network
            if network != namespace:
                raise ValueError('Kernel owner namespace differs')
            processes.append((pid, started))
        stage = 'listeners'
        inode = _kernel_listeners(main, deadline)
        owners = set()
        stage = 'descriptors'
        for pid in members:
            with os.scandir(KERNEL_PROC_ROOT / pid / 'fd') as entries:
                for entry in entries:
                    _kernel_deadline(deadline)
                    budget['fds'] += 1
                    if budget['fds'] > 16384 or not re.fullmatch(r'[0-9]{1,10}', entry.name):
                        raise ValueError('Kernel owner descriptor bound')
                    target = os.readlink(entry.path)
                    if len(target) > 4096:
                        raise ValueError('Kernel owner descriptor bound')
                    if target == 'socket:[' + inode + ']':
                        owners.add(pid)
        # Shared descriptors and unmapped listeners are not exclusive ownership.
        if len(owners) != 1:
            raise ValueError('Kernel owner descriptor ambiguous')
        stage = 'recheck_process'
        for pid, started in processes:
            if (_kernel_pid_stat(pid, deadline) != started
                    or os.readlink(KERNEL_PROC_ROOT / pid / 'ns' / 'net') != namespace):
                raise ValueError('Kernel owner process changed')
        stage = 'recheck_members'
        if _kernel_members(identity, deadline) != members:
            raise ValueError('Kernel owner snapshot changed')
        stage = 'recheck_listeners'
        if _kernel_listeners(main, deadline) != inode:
            raise ValueError('Kernel owner snapshot changed')
        return {'members': members, 'processes': tuple(processes), 'namespace': namespace,
                'inode': inode, 'owners': tuple(sorted(owners, key=int))}
    except KernelOwnerFailure:
        raise
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise KernelOwnerFailure(stage, _kernel_error_code(error)) from None


def pending_socket_owner_details(identity, deadline):
    # The reason is a closed stage/code pair, never native exception text.
    # Two equal complete snapshots and one shared FD/deadline budget remain
    # mandatory. Partial ownership never becomes a positive observation.
    if sys.platform != 'linux':
        return 'unknown', {'stage': 'identity', 'code': 'unsupported'}
    if (not isinstance(identity, dict) or not isinstance(identity.get('container'), str)
            or not re.fullmatch('[0-9a-f]{64}', identity['container'])
            or not isinstance(identity.get('hostPid'), str)
            or not re.fullmatch(r'[1-9][0-9]{0,9}', identity['hostPid'])):
        return 'unknown', {'stage': 'identity', 'code': 'unproved'}
    try:
        budget = {'fds': 0}
        before = _kernel_observe('snapshot', lambda: _socket_owner_snapshot(identity, deadline, budget))
        after = _kernel_observe('snapshot', lambda: _socket_owner_snapshot(identity, deadline, budget))
        _kernel_observe('snapshot', lambda: _kernel_deadline(deadline))
        if before != after:
            return 'unknown', {'stage': 'snapshot', 'code': 'changed'}
        owner = 'main' if before['owners'] == (identity['hostPid'],) else 'other_container_process'
        return owner, {'stage': 'complete', 'code': 'exclusive'}
    except KernelOwnerFailure as error:
        return 'unknown', error.evidence


def pending_socket_owner(identity, deadline):
    return pending_socket_owner_details(identity, deadline)[0]


def pending_tcp_presence(*, include_owner_evidence=False):
    # One shared supplemental deadline, not eight seconds per native command.
    # No identities or native exception text leave this helper.
    deadline = time.monotonic() + 8
    unknown = lambda code: {'state': 'unknown', 'binding': 'unproved', 'code': code}
    def result(tcp, owner='unknown', evidence=None):
        evidence = evidence if evidence is not None else {'stage': 'not_observed', 'code': 'tcp_unproved'}
        validate_kernel_owner_evidence(evidence, owner, allow_not_observed=True)
        return (tcp, owner, evidence) if include_owner_evidence else (tcp, owner)
    failure = 'container_unproved'
    try:
        before = inspector_identity(deadline)
        failure = 'health_unproved'
        health = pending_tcp_health(deadline)
        failure = 'image_unproved'
        label = inspector_command(['docker', 'image', 'inspect', '--format',
            '{{index .Config.Labels "org.opencontainers.image.revision"}}', before['image']],
            deadline, limit=256).decode().strip()
        if label != health['source']:
            return result(unknown('image_unproved'))
        failure = 'probe_unproved'
        # Match the original gate's three-second native child ceiling; the
        # eight-second envelope also includes identity/health binding reads.
        probe_deadline = min(deadline, time.monotonic() + 3)
        # Isolate only this reader child: inherited inspector flags or preloads
        # must not create the very listener whose prior presence we observe.
        raw = inspector_command(['docker', 'exec', '-i', '-e', 'NODE_OPTIONS=',
            before['container'], 'node', '--no-inspect', '--input-type=module', '-'],
            probe_deadline, input_bytes=TCP_PRESENCE_NODE.encode(), limit=1024)
        probe = json.loads(raw, object_pairs_hook=unique_object)
        if (not isinstance(probe, dict) or set(probe) != {'state', 'code'}
                or any(not isinstance(probe[key], str) for key in probe)
                or (probe.get('state'), probe.get('code')) not in {
                    ('closed', 'connection_refused'), ('listening', 'connection_established'),
                    ('unknown', 'probe_unproved')}):
            return result(unknown('probe_unproved'))
        owner = 'unknown'
        owner_evidence = {'stage': 'not_observed', 'code': 'not_listening' if probe['state'] == 'closed' else 'tcp_unproved'}
        if probe['state'] == 'listening':
            try:
                owner, owner_evidence = pending_socket_owner_details(before, deadline)
                if not isinstance(owner, str) or owner not in {'main', 'other_container_process', 'unknown'}:
                    raise ValueError('Kernel owner evidence refused')
                validate_kernel_owner_evidence(owner_evidence, owner)
            except (OSError, ValueError, subprocess.SubprocessError):
                # An optional kernel read failure alone cannot erase an
                # independently rebound TCP result; exhausted binding time can.
                owner = 'unknown'
                owner_evidence = {'stage': 'snapshot', 'code': 'unavailable'}
        failure = 'container_unproved'
        after = inspector_identity(deadline, stage='recheck_container')
        failure = 'health_unproved'
        after_health = pending_tcp_health(deadline)
        if before != after or health != after_health:
            return result(unknown('identity_changed'))
        answer = ({**probe, 'binding': 'matched'} if probe['state'] != 'unknown'
                  else unknown('probe_unproved'))
        validate_pending_tcp(answer)
        return result(answer, owner, owner_evidence)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        code = ('command_deadline' if isinstance(error, subprocess.TimeoutExpired)
                else error.code if isinstance(error, ScopedRefusal)
                else INSPECTOR_COMMAND_ERRORS.get(str(error)))
        return result(unknown(code if code in {'command_deadline', 'command_size', 'command_nonzero'}
                       else failure))


# This mode observes the original one-shot checkpoint only. It never opens or
# closes an inspector, signals PID 1, or enumerates application objects.
INSPECTOR_SCHEMA = 'existing-legacy-checkpoint-inspector-observation/v1'
EED = 'eed06fe51dea622069c661a6213d5b031ff3a9e3'
DIGEST = re.compile(r'^[0-9a-f]{64}$')
ENDPOINT = re.compile(r'^ws://127\.0\.0\.1:9229/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
# One native helper; fixed loopback HTTP first, no proxy environment, redirects,
# application imports, environment/cmdline reads or inspector lifecycle calls.
INSPECTOR_NODE = r"""
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
const phase=process.argv[2], expected=process.argv[3];
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const endpoint=/^ws:\/\/127\.0\.0\.1:9229\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const target=()=>new Promise((resolve,reject)=>{
 const req=http.get({hostname:'127.0.0.1',port:9229,path:'/json/list',agent:false,timeout:1000},res=>{
  if(res.statusCode!==200){res.resume();reject(Error('http'));return;}
  let n=0;const chunks=[];res.on('data',b=>{n+=b.length;if(n>16384){req.destroy();reject(Error('size'));}else chunks.push(b)});
  res.on('end',()=>{try{const rows=JSON.parse(Buffer.concat(chunks));if(!Array.isArray(rows)||rows.length!==1||!endpoint.test(rows[0]?.webSocketDebuggerUrl))throw Error('shape');resolve(rows[0].webSocketDebuggerUrl)}catch{reject(Error('shape'))}});
 });req.on('timeout',()=>req.destroy(Error('deadline')));req.on('error',e=>e.code==='ECONNREFUSED'?resolve(null):reject(Error('http')));
});
const connections=()=>{
 let count=0;
 for(const path of ['/proc/net/tcp','/proc/net/tcp6']){
  const raw=fs.readFileSync(path,'utf8');if(raw.length>1048576)throw Error('socket_bound');
  for(const line of raw.trim().split('\n').slice(1)){const x=line.trim().split(/\s+/);if(x.length<10)throw Error('socket_shape');if(x[1].split(':')[1]==='240D'&&x[3]==='01')count++;}
 }return count;
};
const evaluate="(() => { const v=process.getBuiltinModule('node:v8').getHeapStatistics(); return {pid:process.pid,usedHeapBytes:v.used_heap_size,availableHeapBytes:v.total_available_size,heapLimitBytes:v.heap_size_limit,availableProcessBytes:typeof process.availableMemory==='function'?process.availableMemory():null}; })()";
let socket;
try{
 const url=await target();
 if(url===null){console.log(JSON.stringify({state:'closed',endpointSha256:null}));}
 else if(phase==='probe'){console.log(JSON.stringify({state:'open',endpointSha256:hash(url)}));}
 else{
  if(phase!=='read'||!expected||hash(url)!==expected)throw Error('identity');
  if(connections()!==0){console.log(JSON.stringify({state:'foreign',endpointSha256:hash(url)}));}
  else{
   const value=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('deadline')),1500);
    const done=(fn,v)=>{clearTimeout(timer);fn(v)};
    socket=new WebSocket(url);
    socket.addEventListener('error',()=>done(reject,Error('socket')),{once:true});
    socket.addEventListener('open',()=>{try{if(connections()!==1)throw Error('foreign');socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:evaluate,returnByValue:true,timeout:500}}))}catch{done(reject,Error('foreign'))}},{once:true});
    socket.addEventListener('message',event=>{try{if(typeof event.data!=='string'||Buffer.byteLength(event.data)>4096)throw Error('frame');const row=JSON.parse(event.data);if(row.id!==1||row.error||row.result?.exceptionDetails)throw Error('response');const v=row.result?.result?.value;if(v?.pid!==1||Object.keys(v).length!==5)throw Error('pid');done(resolve,v)}catch{done(reject,Error('response'))}},{once:true});
   });
   if(await target()!==url||connections()!==1)throw Error('identity');
   console.log(JSON.stringify({state:'owned',endpointSha256:hash(url),native:value}));
  }
 }
}catch{console.log(JSON.stringify({state:'unproved',endpointSha256:null}));}
finally{
 // Disconnect THIS client only. Never call node:inspector.close or signal.
 if(socket){socket.close();const timer=setTimeout(()=>process.exit(0),250);socket.addEventListener('close',()=>clearTimeout(timer),{once:true});}
}
"""


def inspector_command(args, deadline, *, stderr=False, input_bytes=None, limit=65536, stage=None):
    if stage is not None and stage not in INSPECTOR_COMMAND_STAGES:
        raise ValueError('Unqualified inspector command stage')
    try:
        return _inspector_command(args, deadline, stderr=stderr, input_bytes=input_bytes, limit=limit)
    except ValueError as error:
        code = INSPECTOR_COMMAND_ERRORS.get(str(error))
        if stage is not None and code is not None:
            raise ScopedRefusal('inspector_' + stage, code) from None
        raise


def _inspector_command(args, deadline, *, stderr=False, input_bytes=None, limit=65536, return_result=False):
    """Fixed native child reads, one overall budget, bounded pipes and stderr."""
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError('Inspector read deadline')
    child = subprocess.Popen(args, stdin=subprocess.PIPE if input_bytes is not None else subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if input_bytes is not None:
        child.stdin.write(input_bytes)
        child.stdin.close()
    chunks = {False: bytearray(), True: bytearray()}
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ, False)
            selector.register(child.stderr, selectors.EVENT_READ, True)
            while selector.get_map():
                left = deadline - time.monotonic()
                if left <= 0:
                    raise ValueError('Inspector read deadline')
                ready = selector.select(min(left, 3))
                if not ready:
                    continue
                for key, _ in ready:
                    part = os.read(key.fileobj.fileno(), 4096)
                    if not part:
                        selector.unregister(key.fileobj)
                    else:
                        chunks[key.data].extend(part)
                        if len(chunks[key.data]) > limit:
                            raise ValueError('Inspector read size')
        code = child.wait(timeout=max(.001, deadline-time.monotonic()))
        if return_result:
            return subprocess.CompletedProcess(args, code, bytes(chunks[False]), bytes(chunks[True]))
        if code:
            raise ValueError('Inspector native unavailable')
        return bytes(chunks[stderr])
    finally:
        if child.poll() is None:
            child.kill()  # Only the owned reader, never the engine/container.
        child.wait(timeout=1)
        child.stdout.close()
        child.stderr.close()


# Closed evidence for one permanently failed, pre-handoff intake. No actions.
INTAKE_REQUEST = {'mode':'intake_staging_records','runKey':'41339482095-1',
                  'releaseSha':'0045d4c8a536c2b43259b3f400b5a8e7b0f8a33d'}
INTAKE_SCHEMA = 'failed-intake-custody/v1'
INTAKE_LIMITATION = 'Point-in-time custody only; no cleanup, retry, release, runtime or business authority.'
INTAKE_FILES = {
    'engine-release-intake.sh':'b78e3de906d645173a28a89db76b16b0f68c5c0e3042ffd2f0e3e5a05c333abf',
    'install-engine-intake.sh':'5476d126add86e299728488c97eb0f47c2bdeddb3b0b28d680db6535eea47f1b',
    'install-engine-supervisor.sh':'b47aaaca69f749a60e72ef983719b4d18c00b75d7c1d19958508a45930d0fa96',
    'quarantine-generated-control-cache.py':'fd35b78cd3d15c5222d7a80e0bd5c2a655c2980b2adbe0efb8aa21b3c81e77a4',
}
INTAKE_RECORDS = ('request','intent','releaseResult','activationEntry')
INTAKE_UNITS = ('intakeService','intakePath','releaseService')


def intake_identity(info):
    return (info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns,info.st_uid,info.st_mode)


def intake_record(root, components, private, deadline):
    """Fixed no-follow components; unsafe staged modes disclose metadata only."""
    fds=[];staged=components[0]=='control-staging';unsafe=False;owner=True
    try:
        current=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);fds.append(current)
        for index,part in enumerate(components[:-1]):
            if time.monotonic()>=deadline: raise ValueError('deadline')
            info=os.fstat(current)
            # root/control-staging and the exact private stage are custody roots.
            if not staged or index<=2:
                if info.st_uid!=os.geteuid() or info.st_mode&0o022 or staged and index==2 and stat.S_IMODE(info.st_mode)!=0o700: raise ValueError('custody')
            owner=owner and info.st_uid==os.geteuid();unsafe=unsafe or bool(info.st_mode&0o022)
            current=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=current);fds.append(current)
        info=os.fstat(current)
        if not staged and (info.st_uid!=os.geteuid() or info.st_mode&0o022): raise ValueError('custody')
        owner=owner and info.st_uid==os.geteuid();unsafe=unsafe or bool(info.st_mode&0o022)
        fd=os.open(components[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=current);fds.append(fd)
        before=os.fstat(fd)
        if not stat.S_ISREG(before.st_mode): raise ValueError('custody')
        owner=owner and before.st_uid==os.geteuid();unsafe=unsafe or bool(before.st_mode&0o022)
        directories=[stat.S_IMODE(os.fstat(item).st_mode) for item in fds[:-1]]
        if staged and (not owner or unsafe or before.st_size>65536):
            row={'status':'metadata_only','code':'owner_unproved' if not owner else 'unsafe_mode' if unsafe else 'size_bound',
                 'sha256':None,'mode':stat.S_IMODE(before.st_mode),'directoryModes':directories,'ownerQualified':owner}
            after=tuple(intake_identity(os.fstat(item)) for item in fds)
            if intake_identity(before)!=after[-1]: raise ValueError('changed')
            return row,None,after
        if (not owner or unsafe or before.st_size>65536 or private and stat.S_IMODE(before.st_mode)!=0o600): raise ValueError('custody')
        raw=b''
        while len(raw)<=65536:
            if time.monotonic()>=deadline: raise ValueError('deadline')
            chunk=os.read(fd,min(4096,65537-len(raw)))
            if not chunk: break
            raw+=chunk
        if intake_identity(before)!=intake_identity(os.fstat(fd)) or len(raw)!=before.st_size: raise ValueError('changed')
        return {'status':'present','code':'observed','sha256':hashlib.sha256(raw).hexdigest(),
                'mode':stat.S_IMODE(before.st_mode),'directoryModes':directories,
                **({'ownerQualified':True} if staged else {})},raw,tuple(intake_identity(os.fstat(item)) for item in fds)
    except FileNotFoundError:
        return {'status':'absent','code':'not_found','sha256':None,'mode':None,'directoryModes':None,**({'ownerQualified':None} if staged else {})},None,None
    except (OSError,ValueError):
        return {'status':'unknown','code':'unproved','sha256':None,'mode':None,'directoryModes':None,**({'ownerQualified':None} if staged else {})},None,None
    finally:
        for fd in reversed(fds): os.close(fd)


def validate_intake_unit_properties(d, path_unit=False):
    fields={'LoadState','ActiveState','SubState','UnitFileState','InvocationID'}
    if not path_unit: fields|={'Result','ExecMainStatus','MainPID'}
    if not isinstance(d,dict) or set(d)!=fields or any(not isinstance(v,str) for v in d.values()): raise ValueError('Intake unit shape refused')
    if (d['LoadState'] not in {'loaded','not-found','masked','error','bad-setting','stub','merged'}
                or d['ActiveState'] not in {'active','activating','reloading','inactive','failed','deactivating'}
                or d['SubState'] not in {'running','start','start-pre','start-post','exited','dead','failed','auto-restart','stop','stop-sigterm','stop-sigkill','stop-post','final-sigterm','final-sigkill','waiting'}
                or d['UnitFileState'] not in {'enabled','enabled-runtime','disabled','static','indirect','masked','masked-runtime','generated','transient','linked','linked-runtime','alias',''}
                or not path_unit and (d['Result'] not in {'success','exit-code','signal','core-dump','timeout','watchdog','start-limit-hit','resources','protocol','dependency','oom-kill',''}
                or not re.fullmatch('[0-9]{1,10}',d['MainPID']) or not re.fullmatch('[0-9]{1,3}',d['ExecMainStatus']))
                or not (d['InvocationID']=='' or re.fullmatch('[0-9a-f]{32}',d['InvocationID']))): raise ValueError('Intake unit values refused')


def intake_unit(unit, deadline):
    """Fixed systemctl show only: one second and 2KiB, including drainage."""
    args=['systemctl','show',unit,'--no-pager',
          '--property=LoadState,ActiveState,SubState,UnitFileState,Result,ExecMainStatus,MainPID,InvocationID']
    if unit.endswith('.path'):
        args=['systemctl','show',unit,'--no-pager',
              '--property=LoadState,ActiveState,SubState,UnitFileState,InvocationID']
    process=None
    try:
        if deadline-time.monotonic()<2: raise ValueError('deadline')
        process=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        raw=b'';end=min(deadline,time.monotonic()+1)
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout,selectors.EVENT_READ)
            while True:
                if time.monotonic()>=end or not selector.select(max(0,end-time.monotonic())): raise ValueError('deadline')
                chunk=os.read(process.stdout.fileno(),min(2049-len(raw),1024))
                if not chunk: break
                raw+=chunk
                if len(raw)>2048: raise ValueError('size')
        if process.wait(timeout=max(.001,end-time.monotonic()))!=0: raise ValueError('command')
        d=unique_object([line.split('=',1) for line in raw.decode('ascii').splitlines()])
        validate_intake_unit_properties(d,path_unit=unit.endswith('.path'))
        return {'status':'observed','properties':d}
    except (OSError,ValueError,subprocess.SubprocessError):
        return {'status':'unknown','properties':None}
    finally:
        if process is not None:
            if process.poll() is None: process.kill()
            process.wait(timeout=1);process.stdout.close()


def intake_snapshot(root, deadline):
    key=INTAKE_REQUEST['runKey'];sha=INTAKE_REQUEST['releaseSha']
    rows={};raws={};stable={}
    paths={'request':('engine-intake-requests',key+'.request'),
           'intent':('engine-intake-requests',key+'.intent'),
           'releaseResult':('engine-release-results',key+'.json'),
           'activationEntry':('engine-release-requests',key+'.activation-entry')}
    for name,path in paths.items():
        rows[name],raws[name],stable[name]=intake_record(root,path,True,deadline)
    binding='unavailable';deadline_epoch=None
    present=[raws[x] for x in ('request','intent') if raws[x] is not None]
    if present:
        lines=present[0].decode('utf8').splitlines()
        if (len(lines)!=5 or lines[:2]!=[sha,sha]
                or lines[2]!='https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/41339482095'
                or not lines[3] or len(lines[3])>128 or any(ord(c)<32 or ord(c)==127 for c in lines[3])
                or not re.fullmatch('[1-9][0-9]{8,9}',lines[4]) or any(raw!=present[0] for raw in present)):
            raise ValueError('Intake request binding refused')
        binding='matched';deadline_epoch=int(lines[4])
    entry=None
    if raws['activationEntry'] is not None:
        v=json.loads(raws['activationEntry'],object_pairs_hook=unique_object)
        base={'schema','runId','targetSha','controlSha','manifestSha256'}
        schemas={'engine-release-activation-floor/v1','engine-release-activation-floor/v2-owner-window','engine-release-activation-floor/v3-phase1'}
        if (not isinstance(v,dict) or v.get('schema') not in schemas
                or set(v)!=(base if v['schema']=='engine-release-activation-floor/v1' else base|{'phase'})
                or v['runId']!=key or v['targetSha']!=sha or v['controlSha']!=sha
                or not re.fullmatch('[0-9a-f]{64}',v.get('manifestSha256',''))
                or 'phase' in v and v['phase'] not in {'announcement','runtime'}): raise ValueError('Intake entry binding refused')
        entry={'schema':v['schema'],'phase':v.get('phase'),'manifestSha256':v['manifestSha256']}
    result=None
    if raws['releaseResult'] is not None:
        v=json.loads(raws['releaseResult'],object_pairs_hook=unique_object)
        # There is no intake-result producer. This is only the later transaction's
        # existing result identity; other result fields never leave the host.
        if (not isinstance(v,dict) or v.get('runId')!=key or v.get('sha')!=sha
                or v.get('controlSha')!=sha or v.get('schema')!=1 or v.get('result') not in {'failed','sealed','already-released'}): raise ValueError('Intake release result unbound')
        exit_status=v.get('transactionExitStatus')
        if v['result']=='failed' and (type(exit_status) is not int or not 1<=exit_status<=255 or exit_status==75 or not isinstance(v.get('invocationId'),str) or not re.fullmatch('[0-9a-f]{32}',v['invocationId'])): raise ValueError('Intake failure result refused')
        if type(v.get('completedAt')) is not int or v['completedAt']<1: raise ValueError('Intake result timestamp refused')
        result={'result':v['result'],'transactionExitStatus':exit_status if v['result']=='failed' else None}
    stage={}
    for name in INTAKE_FILES:
        path=('control-staging',key,'server','scripts',name)
        row,raw,identity=intake_record(root,path,False,deadline)
        row['sourceMatches']=row['sha256']==INTAKE_FILES[name] if raw is not None else None
        stage[name]=row;stable['stage/'+name]=identity
    units={label:intake_unit('club-arena-engine-'+kind+'-v1@'+key+suffix,deadline)
           for label,kind,suffix in [('intakeService','intake','.service'),('intakePath','intake','.path'),('releaseService','release','.service')]}
    return {'records':rows,'intakeBinding':binding,'requestDeadlineEpoch':deadline_epoch,
            'activationEntry':entry,'releaseResult':result,'stageFiles':stage,'units':units},stable


def intake_records_at(request, root):
    if request!=INTAKE_REQUEST: raise ValueError('Exact failed intake required')
    deadline=time.monotonic()+20
    before,identities=intake_snapshot(root,deadline)
    after,again=intake_snapshot(root,deadline)
    if before!=after or identities!=again or time.monotonic()>=deadline: raise ValueError('Intake custody changed across read')
    return {'schema':INTAKE_SCHEMA,'readOnly':True,**request,**before,
            'intakeResultContract':'not_produced','stageScope':'four_fixed_public_source_files_only',
            'retryAllowed':False,'limitation':INTAKE_LIMITATION}


def intake_remote(request):
    if os.geteuid()!=0: raise ValueError('Root read custody required')
    return intake_records_at(request,Path('/var/lib/club-arena'))


def validate_intake_reply(value, request):
    fields={'schema','readOnly','mode','runKey','releaseSha','records','intakeBinding','requestDeadlineEpoch',
            'activationEntry','releaseResult','stageFiles','units','intakeResultContract','stageScope','retryAllowed','limitation'}
    if (not isinstance(value,dict) or set(value)!=fields or request!=INTAKE_REQUEST
            or any(value.get(k)!=v for k,v in request.items()) or value['schema']!=INTAKE_SCHEMA
            or value['readOnly'] is not True or value['retryAllowed'] is not False
            or value['limitation']!=INTAKE_LIMITATION or value['intakeResultContract']!='not_produced'
            or value['stageScope']!='four_fixed_public_source_files_only'
            or value['intakeBinding'] not in {'matched','unavailable'}): raise ValueError('Intake export refused')
    stamp=value['requestDeadlineEpoch']
    if (value['intakeBinding']=='matched' and not (type(stamp) is int and 100000000<=stamp<=9999999999)) or (value['intakeBinding']=='unavailable' and stamp is not None): raise ValueError('Intake deadline export refused')
    for key,names in [('records',INTAKE_RECORDS),('stageFiles',tuple(INTAKE_FILES))]:
        if not isinstance(value[key],dict) or set(value[key])!=set(names): raise ValueError('Intake file export refused')
        for name,row in value[key].items():
            if not isinstance(row,dict) or set(row)!=({'status','code','sha256','mode','directoryModes'}|({'sourceMatches','ownerQualified'} if key=='stageFiles' else set())): raise ValueError('Intake file shape refused')
            if row['status']=='present':
                if row['code']!='observed' or not isinstance(row['sha256'],str) or not re.fullmatch('[0-9a-f]{64}',row['sha256']) or type(row['mode']) is not int or row['mode']&0o022 or not 0<=row['mode']<=0o7777: raise ValueError('Intake file custody refused')
                if not isinstance(row['directoryModes'],list) or not 1<=len(row['directoryModes'])<=5 or any(type(m) is not int or not 0<=m<=0o7777 or m&0o022 for m in row['directoryModes']): raise ValueError('Intake directory modes refused')
                if key=='records' and row['mode']!=0o600: raise ValueError('Intake private mode refused')
            elif key=='stageFiles' and row['status']=='metadata_only':
                if (row['sha256'] is not None or row['sourceMatches'] is not None or type(row['ownerQualified']) is not bool
                        or row['code'] not in {'unsafe_mode','owner_unproved','size_bound'}
                        or type(row['mode']) is not int or not 0<=row['mode']<=0o7777
                        or not isinstance(row['directoryModes'],list) or len(row['directoryModes'])!=5
                        or any(type(m) is not int or not 0<=m<=0o7777 for m in row['directoryModes'])
                        or row['directoryModes'][2]!=0o700
                        or (row['code']=='owner_unproved') != (row['ownerQualified'] is False)
                        or row['code']=='unsafe_mode' and not any(m&0o022 for m in [row['mode'],*row['directoryModes']])): raise ValueError('Intake staged metadata refused')
            elif row not in ({'status':s,'code':c,'sha256':None,'mode':None,'directoryModes':None,**({'sourceMatches':None,'ownerQualified':None} if key=='stageFiles' else {})} for s,c in [('absent','not_found'),('unknown','unproved')]): raise ValueError('Intake absence export refused')
            if key=='stageFiles' and row['status']=='present' and row['ownerQualified'] is not True: raise ValueError('Intake staged owner refused')
            if key=='stageFiles' and row['sourceMatches'] is not (row['sha256']==INTAKE_FILES[name] if row['status']=='present' else None): raise ValueError('Intake source match refused')
    if not isinstance(value['units'],dict) or set(value['units'])!=set(INTAKE_UNITS): raise ValueError('Intake unit export refused')
    for label,row in value['units'].items():
        if not isinstance(row,dict) or set(row)!={'status','properties'} or row['status'] not in {'observed','unknown'}: raise ValueError('Intake unit shape refused')
        if row['status']=='unknown':
            if row['properties'] is not None: raise ValueError('Intake unit unknown refused')
        else:
            validate_intake_unit_properties(row['properties'],path_unit=label=='intakePath')
    entry=value['activationEntry'];result=value['releaseResult']
    if entry is not None:
        if (not isinstance(entry,dict) or set(entry)!={'schema','phase','manifestSha256'}
                or entry['schema'] not in {'engine-release-activation-floor/v1','engine-release-activation-floor/v2-owner-window','engine-release-activation-floor/v3-phase1'}
                or entry['phase'] not in ({None} if entry['schema']=='engine-release-activation-floor/v1' else {'announcement','runtime'})
                or not isinstance(entry['manifestSha256'],str) or not re.fullmatch('[0-9a-f]{64}',entry['manifestSha256'])): raise ValueError('Intake entry export refused')
    if result is not None and (not isinstance(result,dict) or set(result)!={'result','transactionExitStatus'} or result['result'] not in {'failed','sealed','already-released'} or (result['result']=='failed' and (type(result['transactionExitStatus']) is not int or not 1<=result['transactionExitStatus']<=255 or result['transactionExitStatus']==75)) or (result['result']!='failed' and result['transactionExitStatus'] is not None)): raise ValueError('Intake result export refused')
    for name,summary in [('activationEntry',entry),('releaseResult',result)]:
        if (value['records'][name]['status']=='present') != (summary is not None): raise ValueError('Intake summary presence refused')
    if value['intakeBinding']=='matched' and not any(value['records'][name]['status']=='present' for name in ('request','intent')): raise ValueError('Intake binding export refused')
    return value


def inspector_identity(deadline, *, stage='container'):
    fmt = '{{.Id}} {{.Image}} {{.State.Running}} {{.State.StartedAt}} {{.State.Pid}} {{.RestartCount}}'
    raw = inspector_command(['docker', 'inspect', '--format', fmt, 'club-arena-engine'], deadline, limit=2048, stage=stage).decode().strip().split()
    if (len(raw) != 6 or not re.fullmatch('[0-9a-f]{64}', raw[0])
            or not re.fullmatch('sha256:[0-9a-f]{64}', raw[1]) or raw[2] != 'true'
            or not re.fullmatch(r'\d{4}-\d\d-\d\dT[\d:.]+Z', raw[3])
            or not re.fullmatch('[1-9][0-9]{0,9}', raw[4]) or not raw[5].isdigit()):
        raise ValueError('Inspector container unknown')
    return dict(zip(['container', 'image', 'running', 'startedAt', 'hostPid', 'restarts'], raw))


def inspector_health(deadline, *, stage='health'):
    raw = inspector_command(['curl', '--noproxy', '*', '--silent', '--show-error', '--fail',
        '--max-time', '2', 'http://127.0.0.1:8080/health'], deadline, limit=262144, stage=stage)
    value = json.loads(raw, object_pairs_hook=unique_object)
    if (not isinstance(value, dict) or value.get('running') is not True
            or value.get('releaseSha') != EED or value.get('version') != EED[:8]
            or not isinstance(value.get('instanceId'), str)
            or not re.fullmatch('1-[0-9a-f]{8}', value['instanceId'])):
        raise ValueError('Inspector healthy predecessor unknown')
    return {'source': EED, 'instance': value['instanceId']}


def inspector_intent(request, directory):
    value = read_json(directory, request['runKey'] + '.legacy-checkpoint-intent', private=True)
    fields = {'instance', 'container', 'startedAt', 'hostPid', 'source', 'runId', 'controlSha', 'at', 'retryAllowed'}
    if (set(value) not in (fields, fields | {'nativeCensus'}, fields | {'nativeCensus', 'custody'}) or value['runId'] != request['runKey'] or value['source'] != EED
            or not isinstance(value['controlSha'], str) or not SHA.fullmatch(value['controlSha'])
            or not isinstance(value['instance'], str) or not re.fullmatch('1-[0-9a-f]{8}', value['instance'])
            or not isinstance(value['container'], str) or not re.fullmatch('[0-9a-f]{64}', value['container'])
            or not isinstance(value['startedAt'], str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT[\d:.]+Z', value['startedAt'])
            or type(value['hostPid']) is not int or not 1 <= value['hostPid'] <= 2147483647
            or type(value['at']) not in (int, float) or not 946684800 <= value['at'] < 4102444800
            or value['retryAllowed'] is not False):
        raise ValueError('Inspector intent unknown')
    if 'nativeCensus' in value:
        native = value['nativeCensus']
        native_fields = {'schema','path','manifestPath','binarySHA256','manifestSHA256','sourceSHA256','candidateSHA','candidateImageId','candidateSourceTree'}
        root = '/app/.legacy-census-checkpoint-' + request['runKey'] + '/legacy-census.node'
        if (not isinstance(native,dict) or set(native) not in (native_fields,native_fields|{'prototypeCacheBytes'})
                or ('prototypeCacheBytes' in native and
                    (type(native['prototypeCacheBytes']) is not int or native['prototypeCacheBytes']!=1048576))
                or native['schema']!='legacy-native-census-artifact/v1'
                or native['path']!=root or native['manifestPath']!=root+'.json'
                or native['candidateSHA']!=request['releaseSha']
                or not isinstance(native['candidateImageId'],str) or not re.fullmatch('sha256:[0-9a-f]{64}',native['candidateImageId'])
                or not isinstance(native['candidateSourceTree'],str) or not SHA.fullmatch(native['candidateSourceTree'])
                or any(not isinstance(native[k],str) or not re.fullmatch('[0-9a-f]{64}',native[k]) for k in ('binarySHA256','manifestSHA256','sourceSHA256'))):
            raise ValueError('Inspector native intent refused')
    if 'custody' in value:
        # The actual only custody producer is the separate pinned 8825 profile,
        # never EED. This EED reader must not accept spoofed custody metadata.
        raise ValueError('Inspector EED custody refused')
    return value


def inspector_binding(request, directory, root_fd, intent):
    # Terminal failure retires BOTH request records, not the independent
    # checkpoint intent. Partial retirement never selects the receipt route.
    rows = read_lines(directory, request['runKey'] + '.request', optional=True)
    original = read_lines(directory, request['runKey'] + '.intent', optional=True)
    if rows is not None or original is not None:
        if rows is None or original is None:
            raise ValueError('Inspector partial request records')
        control, _, _ = pending_metadata(request, rows, original, None, None)
        if control != intent['controlSha']:
            raise ValueError('Inspector control differs')
        return {'kind': 'retained_request', 'rows': rows, 'intent': original}
    result_fd = os.open('engine-release-results', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
    try:
        result = read_json(result_fd, request['runKey'] + '.json', private=True)
    finally:
        os.close(result_fd)
    fields = {'schema', 'runId', 'result', 'sha', 'controlSha', 'invocationId',
              'transactionExitStatus', 'recoveredDesiredSha', 'recoveredDesiredImageId', 'completedAt'}
    if (set(result) != fields or type(result['schema']) is not int or result['schema'] != 1
            or result['runId'] != request['runKey'] or result['result'] != 'failed'
            or result['sha'] != request['releaseSha'] or result['controlSha'] != intent['controlSha']
            or result['recoveredDesiredSha'] != intent['source']
            or not isinstance(result['invocationId'], str) or not INVOCATION.fullmatch(result['invocationId'])
            or not isinstance(result['recoveredDesiredImageId'], str)
            or not re.fullmatch('sha256:[0-9a-f]{64}', result['recoveredDesiredImageId'])
            or type(result['transactionExitStatus']) is not int or not 1 <= result['transactionExitStatus'] <= 255
            or type(result['completedAt']) is not int or not intent['at'] <= result['completedAt'] < 4102444800):
        raise ValueError('Inspector retired failure receipt unknown')
    return {'kind': 'retired_failure', 'result': result}


def inspector_endpoint(raw, at):
    # Docker's native timestamp followed by the exact Node debugger literal.
    if len(raw) > 65536:
        raise ValueError('Inspector log bound')
    found = []
    for row in raw.decode('utf8').splitlines():
        match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z) Debugger listening on (.+)', row)
        if not match:
            continue
        if not ENDPOINT.fullmatch(match[2]):
            raise ValueError('Inspector historical endpoint unknown')
        stamp = datetime.datetime.fromisoformat(match[1].replace('Z', '+00:00')).timestamp()
        if not at <= stamp <= at + 10:
            raise ValueError('Inspector historical time differs')
        found.append(hashlib.sha256(match[2].encode()).hexdigest())
    if len(found) != 1:
        raise ValueError('Inspector historical endpoint ambiguous')
    return found[0]


def inspector_probe(container, deadline, expected=None):
    # Keep inherited inspector flags/preloads out of this reader child too;
    # opening its own endpoint would corrupt the original target observation.
    raw = inspector_command(['docker', 'exec', '-i', '-e', 'NODE_OPTIONS=',
        container, 'node', '--no-inspect', '--input-type=module', '-',
        'read' if expected else 'probe', expected or ''], deadline,
        input_bytes=INSPECTOR_NODE.encode(), limit=16384, stage='probe')
    value = json.loads(raw, object_pairs_hook=unique_object)
    state = value.get('state') if isinstance(value, dict) else None
    if state not in {'closed', 'open', 'owned', 'foreign', 'unproved'}:
        raise ValueError('Inspector probe unknown')
    fields = {'state', 'endpointSha256'} | ({'native'} if state == 'owned' else set())
    if set(value) != fields or (value['endpointSha256'] is not None
            and (not isinstance(value['endpointSha256'], str) or not DIGEST.fullmatch(value['endpointSha256']))):
        raise ValueError('Inspector probe fields')
    if ((state in {'closed', 'unproved'}) != (value['endpointSha256'] is None)):
        raise ValueError('Inspector probe identity')
    return value


def inspector_memory(value):
    fields = {'pid', 'usedHeapBytes', 'availableHeapBytes', 'heapLimitBytes', 'availableProcessBytes'}
    if not isinstance(value, dict) or set(value) != fields or value['pid'] != 1 or type(value['pid']) is not int:
        raise ValueError('Inspector scalar identity')
    if any(type(value[k]) is not int or not 0 < value[k] <= 9007199254740991 for k in fields - {'pid'}):
        raise ValueError('Inspector scalar unavailable')
    reserve = 32 * 1024 * 1024
    heap = value['usedHeapBytes'] + reserve
    process = value['usedHeapBytes'] * 8 + reserve
    if process > 9007199254740991:
        raise ValueError('Inspector scalar overflow')
    return {**value, 'requiredHeapBytes': heap, 'requiredProcessBytes': process,
            'predicate': '4fef_32MiB_8x', 'predicateSatisfied': value['availableHeapBytes'] >= heap and value['availableProcessBytes'] >= process}


def inspector_remote(request, root_fd):
    # The original endpoint history read exhausted the former 18s envelope
    # (41931755859). The owner's scoped fourfold allowance covers this one
    # read and its identity bookends, without widening other observer modes.
    deadline = time.monotonic() + 72
    answer = {'schema': INSPECTOR_SCHEMA, 'readOnly': True, **request,
              'status': 'unproved', 'reason': 'evidence_unavailable', 'controlSha': None,
              'originalSourceSha': None, 'instanceId': None, 'endpointSha256': None,
              'nativeMemory': None, 'readiness': 'unknown_not_certified_by_metadata'}
    directory = os.open('engine-release-requests', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
    try:
        try:
            intent = inspector_intent(request, directory)
            binding = inspector_binding(request, directory, root_fd, intent)
        except (OSError, ValueError):
            raise ScopedRefusal('inspector', 'intent_unavailable') from None
        before = inspector_identity(deadline)
        health = inspector_health(deadline)
        if (intent['container'] != before['container'] or intent['startedAt'] != before['startedAt']
                or str(intent['hostPid']) != before['hostPid'] or intent['instance'] != health['instance']):
            return answer
        if (binding['kind'] == 'retired_failure'
                and binding['result']['recoveredDesiredImageId'] != before['image']):
            raise ScopedRefusal('inspector', 'identity_changed')
        label = inspector_command(['docker', 'image', 'inspect', '--format',
            '{{index .Config.Labels "org.opencontainers.image.revision"}}', before['image']], deadline, limit=256, stage='image').decode().strip()
        if label != intent['source']:
            return answer
        answer.update(controlSha=intent['controlSha'], originalSourceSha=EED, instanceId=intent['instance'])
        probe = inspector_probe(before['container'], deadline)
        if probe['state'] == 'closed':
            answer.update(status='closed', reason='fixed_loopback_connection_refused')
        elif probe['state'] == 'open':
            # Docker logs emits the container stderr stream on stderr. Never
            # export raw logs, URL, socket rows, host PID, container ID or paths.
            raw = inspector_command(['docker', 'logs', '--timestamps', '--since', str(intent['at']),
                '--until', str(intent['at'] + 10), before['container']], deadline, stderr=True, stage='history')
            try:
                historical = inspector_endpoint(raw, intent['at'])
            except ValueError:
                answer['reason'] = 'historical_endpoint_unavailable'
            else:
                if historical != probe['endpointSha256']:
                    answer.update(status='foreign', reason='historical_endpoint_differs')
                else:
                    native = inspector_probe(before['container'], deadline, historical)
                    if native['state'] == 'owned' and native['endpointSha256'] == historical:
                        try:
                            memory = inspector_memory(native['native'])
                        except ValueError:
                            raise ScopedRefusal('inspector', 'native_scalar_unavailable') from None
                        answer.update(status='owned', reason='original_endpoint_native_scalar_read',
                                      endpointSha256=historical, nativeMemory=memory)
                    elif native['state'] == 'foreign':
                        answer.update(status='foreign', reason='established_inspector_client')
                    else:
                        answer['reason'] = 'native_read_unproved'
        if (before != inspector_identity(deadline, stage='recheck_container') or health != inspector_health(deadline, stage='recheck_health')
                or intent != inspector_intent(request, directory)
                or binding != inspector_binding(request, directory, root_fd, intent)):
            raise ScopedRefusal('inspector', 'identity_changed')
        return answer
    finally:
        os.close(directory)


def validate_inspector(value, request):
    fields = {'schema', 'readOnly', 'runKey', 'releaseSha', 'mode', 'status', 'reason', 'controlSha',
              'originalSourceSha', 'instanceId', 'endpointSha256', 'nativeMemory', 'readiness'}
    reasons = {'evidence_unavailable', 'fixed_loopback_connection_refused', 'historical_endpoint_unavailable',
               'historical_endpoint_differs', 'original_endpoint_native_scalar_read',
               'established_inspector_client', 'native_read_unproved'}
    if (not isinstance(value, dict) or set(value) != fields or value['schema'] != INSPECTOR_SCHEMA
            or value['readOnly'] is not True or any(value[k] != request[k] for k in request)
            or value['status'] not in {'closed', 'owned', 'foreign', 'unproved'} or value['reason'] not in reasons
            or value['readiness'] != 'unknown_not_certified_by_metadata'):
        raise ValueError('Inspector export refused')
    for key in ['controlSha', 'originalSourceSha']:
        if value[key] is not None and (not isinstance(value[key], str) or not SHA.fullmatch(value[key])):
            raise ValueError('Inspector exported source')
    if value['instanceId'] is not None and (not isinstance(value['instanceId'], str) or not re.fullmatch('1-[0-9a-f]{8}', value['instanceId'])):
        raise ValueError('Inspector exported instance')
    if value['endpointSha256'] is not None and (not isinstance(value['endpointSha256'], str) or not DIGEST.fullmatch(value['endpointSha256'])):
        raise ValueError('Inspector exported endpoint')
    if value['status'] == 'owned':
        native = value['nativeMemory']
        raw = {k: native[k] for k in ['pid', 'usedHeapBytes', 'availableHeapBytes', 'heapLimitBytes', 'availableProcessBytes']} if isinstance(native, dict) else None
        if (value['reason'] != 'original_endpoint_native_scalar_read' or native != inspector_memory(raw)
                or value['originalSourceSha'] != EED or not value['controlSha'] or not value['instanceId'] or not value['endpointSha256']):
            raise ValueError('Inspector owned export refused')
    elif value['nativeMemory'] is not None or value['endpointSha256'] is not None:
        raise ValueError('Inspector unknown scalar export')
    pairs = {
        'closed': {'fixed_loopback_connection_refused'},
        'owned': {'original_endpoint_native_scalar_read'},
        'foreign': {'historical_endpoint_differs', 'established_inspector_client'},
        'unproved': {'evidence_unavailable', 'historical_endpoint_unavailable', 'native_read_unproved'},
    }
    if value['reason'] not in pairs[value['status']]:
        raise ValueError('Inspector outcome export')
    if value['status'] != 'unproved' and (value['originalSourceSha'] != EED
            or not value['controlSha'] or not value['instanceId']):
        raise ValueError('Inspector absence identity export')
    return value


SERVING_ROLE_SCHEMA = 'current-serving-inspector-role/v2'
SERVING_ROLE_LIMITATION = 'Kernel role only; no inspector ownership, provenance or action authority.'


def _serving_boot_id(deadline):
    value = _kernel_read(Path('/proc/sys/kernel/random/boot_id'), 64, deadline).decode('ascii').strip()
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', value):
        raise ValueError('Serving boot identity unavailable')
    return value


def serving_role_remote(request):
    request = selection(request)
    if request.get('mode') != 'current_serving_inspector_role':
        raise ValueError('Exact current serving identity required')
    deadline = time.monotonic() + 8
    stage = 'boot'
    try:
        boot = _serving_boot_id(deadline)
        stage = 'container'
        before = inspector_identity(deadline)
        stage = 'process'
        started = _kernel_pid_stat(before['hostPid'], deadline)
        stage = 'health'
        health = pending_tcp_health(deadline)
        if health != {'source': request['releaseSha'], 'instance': request['instanceId']}:
            raise ScopedRefusal('serving_role_' + stage, 'binding_unproved')
        stage = 'image'
        label = inspector_command(['docker', 'image', 'inspect', '--format',
            '{{index .Config.Labels "org.opencontainers.image.revision"}}', before['image']],
            deadline, limit=256).decode().strip()
        if label != request['releaseSha']:
            raise ScopedRefusal('serving_role_' + stage, 'binding_unproved')
        owner = 'unknown'
        owner_evidence = {'stage': 'snapshot', 'code': 'unavailable'}
        try:
            projected, evidence = pending_socket_owner_details(before, deadline)
            if not isinstance(projected, str) or projected not in {'main', 'other_container_process', 'unknown'}:
                raise ValueError('Kernel owner evidence refused')
            validate_kernel_owner_evidence(evidence, projected)
            owner, owner_evidence = projected, evidence
        except (OSError, ValueError, TypeError, subprocess.SubprocessError):
            pass
        # A failed optional projection never removes these mandatory current
        # runtime bindings. No retired release records are read or recreated.
        stage = 'recheck_boot'
        after_boot = _serving_boot_id(deadline)
        stage = 'recheck_process'
        after_started = _kernel_pid_stat(before['hostPid'], deadline)
        stage = 'recheck_container'
        after = inspector_identity(deadline, stage='recheck_container')
        stage = 'recheck_health'
        after_health = pending_tcp_health(deadline)
        stage = 'deadline'
        _kernel_deadline(deadline)
        stage = 'recheck_binding'
        if (boot != after_boot or started != after_started or before != after
                or health != after_health):
            raise ScopedRefusal('serving_role_' + stage, 'binding_unproved')
        return {'schema': SERVING_ROLE_SCHEMA, 'readOnly': True, **request,
                'inspectorOwner': owner, 'inspectorOwnerEvidence': owner_evidence,
                'limitation': SERVING_ROLE_LIMITATION}
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        if isinstance(error, ScopedRefusal) and error.phase == 'serving_role_' + stage:
            raise
        if isinstance(error, PermissionError):
            code = 'permission_denied'
        elif isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) or str(error) == 'Kernel owner deadline':
            code = 'command_deadline'
        elif isinstance(error, ScopedRefusal) and error.code in {'command_deadline', 'command_size', 'command_nonzero'}:
            code = error.code
        else:
            code = INSPECTOR_COMMAND_ERRORS.get(str(error), 'evidence_unavailable')
        raise ScopedRefusal('serving_role_' + stage, code) from None


def validate_serving_role(value, request):
    request = selection(request)
    if (not isinstance(value, dict)
            or set(value) != {'schema', 'readOnly', 'mode', 'releaseSha', 'instanceId', 'inspectorOwner', 'inspectorOwnerEvidence', 'limitation'}
            or value['schema'] != SERVING_ROLE_SCHEMA or value['readOnly'] is not True
            or request.get('mode') != 'current_serving_inspector_role'
            or any(value[key] != expected for key, expected in request.items())
            or not isinstance(value['inspectorOwner'], str)
            or value['inspectorOwner'] not in {'main', 'other_container_process', 'unknown'}
            or value['limitation'] != SERVING_ROLE_LIMITATION):
        raise ValueError('Serving role export refused')
    validate_kernel_owner_evidence(value['inspectorOwnerEvidence'], value['inspectorOwner'])
    return value


RETIREMENT_SCHEMA = 'existing-main-inspector-retirement-records/v1'
RETIREMENT_LIMITATION = 'Historical files only; no current process, listener, cleanup, retry or action authority.'
RETIREMENT_IMAGE = 'sha256:2eb1c5a7279032240c5fff8a6b3ecf5dc6af735cc1227a51430d50dcae1b065b'
RETIREMENT_PREDICATES = ('ok', 'closeRequested', 'closeAcknowledged', 'connectionClosed', 'listenerAbsent')


def retirement_records(request, root_fd):
    # Only five exact files under fixed directories. No process, network,
    # Inspector, journal, seal command, directory census or remote writes.
    deadline = time.monotonic() + 3
    def check():
        if time.monotonic() >= deadline:
            raise ValueError('retirement file deadline')
    def read(directory, name, limit):
        check()
        try:
            parent = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        except OSError:
            return ('unknown', None)
        try:
            try:
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            except FileNotFoundError:
                return ('absent_at_read', None)
            except OSError:
                return ('unknown', None)
            try:
                before = os.fstat(fd)
                if (not stat.S_ISREG(before.st_mode) or before.st_uid != 0
                        or stat.S_IMODE(before.st_mode) != 0o600 or before.st_size > limit):
                    return ('unknown', None)
                raw = bytearray()
                while len(raw) <= limit:
                    check()
                    chunk = os.read(fd, min(4096, limit + 1 - len(raw)))
                    if not chunk:
                        break
                    raw.extend(chunk)
                after = os.fstat(fd)
                identity = lambda x: (x.st_dev, x.st_ino, x.st_size, x.st_mtime_ns, x.st_ctime_ns, x.st_uid, x.st_mode)
                if identity(before) != identity(after) or len(raw) != before.st_size or len(raw) > limit:
                    return ('unknown', None)
                check()
                return ('present_at_read', bytes(raw))
            finally:
                os.close(fd)
        finally:
            os.close(parent)
    files = [('engine-release-requests', request['runKey'] + suffix, limit) for suffix, limit in (
        ('.request', 4096), ('.intent', 4096),
        ('.main-inspector-retirement-intent', 32768),
        ('.main-inspector-retirement-receipt', 65536))]
    files.append(('engine-release-results', request['runKey'] + '.json', 65536))
    def snapshot():
        return [read(*item) for item in files]
    def parse(record):
        if record[0] != 'present_at_read':
            raise ValueError('retirement record unavailable')
        value = json.loads(record[1], object_pairs_hook=unique_object)
        if not isinstance(value, dict):
            raise ValueError('retirement record shape')
        return value
    answer = {'schema': RETIREMENT_SCHEMA, 'readOnly': True, **request,
              'intentPresence': 'unknown', 'receiptPresence': 'unknown',
              'status': 'unknown', 'bindingKind': None, 'controlSha': None,
              'claimIdentity': None, 'receiptMatchesClaim': False,
              'outcomePredicates': None, 'positiveReceipt': False,
              'retryAllowed': False, 'limitation': RETIREMENT_LIMITATION}
    before = snapshot()
    answer.update(intentPresence=before[2][0], receiptPresence=before[3][0])
    try:
        if before[0][0] == before[1][0] == 'present_at_read':
            rows, original = [value[1].decode('utf8').splitlines() for value in before[:2]]
            control, request_deadline, _ = pending_metadata(request, rows, original, None, None)
            binding = {'kind': 'retained_request', 'control': control, 'invocation': None, 'deadline':request_deadline, 'completedAt':None}
        elif before[0][0] == before[1][0] == 'absent_at_read':
            result = parse(before[4])
            fields = {'schema', 'runId', 'result', 'sha', 'controlSha', 'invocationId',
                      'transactionExitStatus', 'recoveredDesiredSha', 'recoveredDesiredImageId', 'completedAt'}
            if (set(result) != fields or type(result['schema']) is not int or result['schema'] != 1
                    or result['runId'] != request['runKey'] or result['sha'] != request['releaseSha']
                    or result['result'] != 'failed' or not SHA.fullmatch(result['controlSha'])
                    or not INVOCATION.fullmatch(result['invocationId'])
                    or result['recoveredDesiredSha'] != EED or result['recoveredDesiredImageId'] != RETIREMENT_IMAGE
                    or type(result['transactionExitStatus']) is not int or not 1 <= result['transactionExitStatus'] <= 255
                    or type(result['completedAt']) is not int or not 946684800 <= result['completedAt'] < 4102444800):
                raise ValueError('retirement terminal binding')
            binding = {'kind': 'terminal_failure', 'control': result['controlSha'], 'invocation': result['invocationId'], 'deadline':None, 'completedAt':result['completedAt']}
        else:
            raise ValueError('retirement partial request')
        answer.update(bindingKind=binding['kind'], controlSha=binding['control'])
        if before[2][0] == before[3][0] == 'absent_at_read':
            answer['status'] = 'both_absent_at_read'
        else:
            claim = parse(before[2])
            expected = {'schema','runId','invocationId','controlSha','requestDeadline','target','requestSha256',
                        'nativeUnit','source','instance','containerIdentity','proposal','proposalSha256','deadlineMs','retryAllowed'}
            proposal = claim.get('proposal')
            if (set(claim) != expected or claim['schema'] != 'main-inspector-retirement-claim/v1'
                    or claim['runId'] != request['runKey'] or claim['target'] != request['releaseSha']
                    or claim['controlSha'] != binding['control'] or claim['source'] != EED
                    or claim['retryAllowed'] is not False or not INVOCATION.fullmatch(claim['invocationId'])
                    or (binding['invocation'] is not None and claim['invocationId'] != binding['invocation'])
                    or not re.fullmatch(r'1-[0-9a-f]{8}', claim['instance'])
                    or not re.fullmatch(r'[0-9a-f]{64}', claim['requestSha256'])
                    or type(claim['requestDeadline']) is not int or not 946684800 <= claim['requestDeadline'] < 4102444800
                    or (binding['deadline'] is not None and claim['requestDeadline'] != binding['deadline'])
                    or type(claim['deadlineMs']) is not int or not 946684800000 <= claim['deadlineMs'] <= claim['requestDeadline'] * 1000
                    or claim['nativeUnit'] not in [{'InvocationID':claim['invocationId'],'ActiveState':a,'SubState':b}
                        for a in ('active','activating') for b in ('running','start')]
                    or not isinstance(proposal, dict) or set(proposal) != {'schema','endpoint','binding'}
                    or proposal['schema'] != 'main-inspector-retirement/v1'
                    or not re.fullmatch(r'ws://127\.0\.0\.1:9229/[0-9a-f-]{36}', proposal['endpoint'], re.I)
                    or not isinstance(proposal['binding'], dict)
                    or claim['proposalSha256'] != hashlib.sha256(json.dumps(proposal, separators=(',', ':')).encode()).hexdigest()):
                raise ValueError('retirement claim binding')
            native = proposal['binding']
            if (set(native) != {'schema','pid','startTicks','namespace','listener'}
                    or native['schema'] != 'main-inspector-socket-binding/v1' or type(native['pid']) is not int or native['pid'] != 1
                    or not re.fullmatch('[0-9]{1,20}',native['startTicks'])
                    or not re.fullmatch(r'net:\[[1-9][0-9]*\]',native['namespace'])
                    or not isinstance(native['listener'],dict) or set(native['listener']) != {'family','local','inode'}
                    or native['listener']['family'] not in {'tcp','tcp6'}
                    or native['listener']['local'] != {'tcp':'0100007F:240D','tcp6':'00000000000000000000000001000000:240D'}.get(native['listener']['family'])
                    or not re.fullmatch('[1-9][0-9]*',native['listener']['inode'])):
                raise ValueError('retirement proposal binding')
            container = claim['containerIdentity'].split()
            if (len(container) != 5 or not re.fullmatch('[0-9a-f]{64}', container[0])
                    or container[1:3] != [RETIREMENT_IMAGE,'true']
                    or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z', container[3])
                    or not re.fullmatch(r'[1-9][0-9]*', container[4])):
                raise ValueError('retirement container binding')
            if binding['kind'] == 'retained_request' and claim['requestSha256'] != hashlib.sha256(before[0][1]).hexdigest():
                raise ValueError('retirement request hash')
            answer['claimIdentity'] = {'invocationId': claim['invocationId'], 'sourceSha': EED,
                'instanceId': claim['instance'], 'proposalSha256': claim['proposalSha256'],
                'containerIdentitySha256': hashlib.sha256(claim['containerIdentity'].encode()).hexdigest()}
            completed = parse(before[3])
            if set(completed) != {'claim','outcome','observedAt'} or completed['claim'] != claim:
                raise ValueError('retirement receipt binding')
            if (type(completed['observedAt']) not in {int,float}
                    or not 946684800 <= completed['observedAt'] <= claim['requestDeadline']
                    or (binding['completedAt'] is not None and not completed['observedAt'] < binding['completedAt'] + 1)):
                raise ValueError('retirement receipt timestamp')
            answer['receiptMatchesClaim'] = True
            outcome = completed['outcome']
            if not isinstance(outcome, dict) or outcome.get('retryAllowed') is not False:
                raise ValueError('retirement outcome binding')
            answer['outcomePredicates'] = {key: outcome.get(key) is True for key in RETIREMENT_PREDICATES}
            answer['positiveReceipt'] = all(answer['outcomePredicates'].values())
            if answer['positiveReceipt']:
                answer['status'] = 'bound_positive_historical_receipt'
    except (OSError, ValueError, TypeError, KeyError, AttributeError, UnicodeError):
        pass
    if answer['bindingKind'] is None:
        answer.update(intentPresence='unknown', receiptPresence='unknown')
    if before != snapshot():
        answer.update(status='unknown', bindingKind=None, controlSha=None, claimIdentity=None,
                      receiptMatchesClaim=False, outcomePredicates=None, positiveReceipt=False,
                      intentPresence='unknown', receiptPresence='unknown')
    return validate_retirement_records(answer, request)


def validate_retirement_records(value, request):
    fields = {'schema','readOnly','runKey','releaseSha','mode','intentPresence','receiptPresence',
              'status','bindingKind','controlSha','claimIdentity','receiptMatchesClaim',
              'outcomePredicates','positiveReceipt','retryAllowed','limitation'}
    if (not isinstance(value, dict) or set(value) != fields or value['schema'] != RETIREMENT_SCHEMA
            or value['readOnly'] is not True or any(value[k] != request[k] for k in request)
            or value['mode'] != 'main_inspector_retirement' or value['retryAllowed'] is not False
            or value['limitation'] != RETIREMENT_LIMITATION
            or any(value[k] not in {'unknown','present_at_read','absent_at_read'} for k in ('intentPresence','receiptPresence'))
            or value['status'] not in {'unknown','both_absent_at_read','bound_positive_historical_receipt'}
            or value['bindingKind'] not in {None,'retained_request','terminal_failure'}
            or (value['controlSha'] is not None and not SHA.fullmatch(value['controlSha']))
            or type(value['receiptMatchesClaim']) is not bool or type(value['positiveReceipt']) is not bool):
        raise ValueError('Retirement export refused')
    claim = value['claimIdentity']
    if claim is not None and (not isinstance(claim,dict) or set(claim) != {'invocationId','sourceSha','instanceId','proposalSha256','containerIdentitySha256'}
            or not INVOCATION.fullmatch(claim['invocationId']) or claim['sourceSha'] != EED
            or not re.fullmatch(r'1-[0-9a-f]{8}',claim['instanceId'])
            or any(not re.fullmatch('[0-9a-f]{64}',claim[k]) for k in ('proposalSha256','containerIdentitySha256'))):
        raise ValueError('Retirement claim export refused')
    predicates = value['outcomePredicates']
    if predicates is not None and (not isinstance(predicates,dict) or set(predicates) != set(RETIREMENT_PREDICATES)
            or any(type(item) is not bool for item in predicates.values())):
        raise ValueError('Retirement predicate export refused')
    positive = (value['bindingKind'] is not None and value['controlSha'] is not None and claim is not None
                and value['intentPresence'] == value['receiptPresence'] == 'present_at_read'
                and value['receiptMatchesClaim'] is True and predicates is not None and all(predicates.values()))
    absent = (value['bindingKind'] is not None and value['controlSha'] is not None
              and value['intentPresence'] == value['receiptPresence'] == 'absent_at_read')
    if (value['bindingKind'] is None and any(value[k] is not None for k in ('controlSha','claimIdentity','outcomePredicates'))
            or (absent and (claim is not None or value['receiptMatchesClaim'] or predicates is not None))
            or value['positiveReceipt'] != positive
            or (value['status'] == 'bound_positive_historical_receipt') != positive
            or (value['status'] == 'both_absent_at_read') != absent):
        raise ValueError('Retirement outcome export refused')
    return value


CANCELLATION_SCHEMA = 'existing-release-cancellation-records/v1'
CANCELLATION_RECORD_SCHEMAS = {'expired-announcement-cancellation/v1', 'expired-announcement-cancellation/empty-retry-v1'}
CANCELLATION_LIMITATION = 'Historical durable files only; no current admission, quiescence, retry or mutation authority.'


def cancellation_records(request, root_fd):
    if request['runKey'] != '41177442979-1' or request['releaseSha'] != 'bd11ad35ca27843fd2f4910e5a8fc6a76d8c9d4e':
        raise ValueError('Exact original cancellation reader required')
    deadline = time.monotonic() + 3
    def snapshot():
        result = {}
        try:
            directory = os.open('engine-release-cancellations', os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW, dir_fd=root_fd)
        except FileNotFoundError:
            return {name:('absent_at_read',None) for name in ('intent','stop-issued','quiescent','receipt')}
        except OSError:
            return {name:('unknown',None) for name in ('intent','stop-issued','quiescent','receipt')}
        try:
            for name in ('intent','stop-issued','quiescent','receipt'):
                if time.monotonic() >= deadline: raise ValueError('Cancellation read deadline')
                try:
                    value, raw = read_json(directory,request['runKey']+'.'+name+'.json',private=True,with_bytes=True)
                    canonical = (json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode()
                    if raw != canonical: raise ValueError('Noncanonical cancellation record')
                    result[name] = ('present_at_read', value)
                except FileNotFoundError: result[name] = ('absent_at_read',None)
                except (OSError,ValueError): result[name] = ('unknown',None)
        finally: os.close(directory)
        return result
    before = snapshot()
    answer = {'schema':CANCELLATION_SCHEMA,'readOnly':True,**request,'records':{},'bindingStatus':'unknown',
              'stopDisposition':None,'receiptResult':None,'retryAllowed':False,'limitation':CANCELLATION_LIMITATION}
    for name,(status,value) in before.items():
        answer['records'][name] = {'status':status,'sha256':None}
        if status == 'present_at_read':
            raw = json.dumps(value,sort_keys=True,separators=(',',':'))+'\n'
            answer['records'][name]['sha256'] = hashlib.sha256(raw.encode()).hexdigest()
    try:
        intent = before['intent'][1]
        if not isinstance(intent,dict) or intent.get('schema') not in CANCELLATION_RECORD_SCHEMAS: raise ValueError('Intent unbound')
        bound = intent.get('request')
        if (not isinstance(bound,dict) or set(bound) != {'mode','runKey','releaseSha','controlSha','desiredSha','instanceId'}
                or bound['mode'] != 'cancel_expired_announcement' or bound['runKey'] != request['runKey']
                or bound['releaseSha'] != request['releaseSha'] or bound['controlSha'] != request['releaseSha']
                or not SHA.fullmatch(bound['desiredSha']) or not re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}',bound['instanceId'])):
            raise ValueError('Intent request unbound')
        for name in ('stop-issued','quiescent','receipt'):
            status,value = before[name]
            if status == 'unknown': raise ValueError('Unknown record')
            if status == 'present_at_read' and value.get('schema') != intent['schema']: raise ValueError('Schema differs')
        issued = before['stop-issued'][1]
        if issued is not None:
            if (set(issued) != {'schema','intentHash','stopDisposition'} or issued['intentHash'] != answer['records']['intent']['sha256']
                    or issued['stopDisposition'] not in {'requested','not-needed-already-quiescent'}): raise ValueError('Issued unbound')
            answer['stopDisposition'] = issued['stopDisposition']
        receipt = before['receipt'][1]
        if receipt is not None:
            quiet = before['quiescent'][1]
            states = quiet.get('actualUnitStates') if isinstance(quiet,dict) else None
            if (not isinstance(states,list) or len(states)!=3
                    or not all(isinstance(row,dict) and row.get('ActiveState') in {'inactive','failed'}
                        and (row.get('MainPID')=='0' or index==2 and row.get('unitType')=='path' and row.get('MainPID') is None)
                        for index,row in enumerate(states))
                    or receipt.get('actualUnitStates')!=states
                    or not isinstance(intent.get('container'),dict) or receipt.get('container')!=intent['container']):
                raise ValueError('Receipt quiet/container unbound')
            if (receipt.get('request') != bound or receipt.get('result') != 'cancelled-expired-announcement'
                    or any(receipt.get(key) is not True for key in ('servingInstanceUnchanged','originalTerminalEdgesRetired','quiescent'))
                    or issued is None or receipt.get('stopDisposition') != issued['stopDisposition']): raise ValueError('Receipt unbound')
            answer['receiptResult'] = 'cancelled-expired-announcement'
        answer['bindingStatus'] = 'bound_original_records'
    except (ValueError,TypeError,KeyError):
        answer['stopDisposition'] = answer['receiptResult'] = None
    if before != snapshot():
        answer['records'] = {name:{'status':'unknown','sha256':None} for name in before}
        answer['bindingStatus'] = 'changed_during_read'
        answer['stopDisposition'] = answer['receiptResult'] = None
    return validate_cancellation_records(answer, request)


def validate_cancellation_records(value, request):
    fields={'schema','readOnly','mode','runKey','releaseSha','records','bindingStatus','stopDisposition','receiptResult','retryAllowed','limitation'}
    if (not isinstance(value,dict) or set(value)!=fields or value['schema']!=CANCELLATION_SCHEMA
            or value['readOnly'] is not True or value['retryAllowed'] is not False
            or any(value.get(k)!=v for k,v in request.items()) or value['limitation']!=CANCELLATION_LIMITATION
            or value['bindingStatus'] not in {'unknown','bound_original_records','changed_during_read'}
            or value['stopDisposition'] not in {None,'requested','not-needed-already-quiescent'}
            or value['receiptResult'] not in {None,'cancelled-expired-announcement'}
            or not isinstance(value['records'],dict) or set(value['records'])!={'intent','stop-issued','quiescent','receipt'}):
        raise ValueError('Cancellation export refused')
    for record in value['records'].values():
        if (not isinstance(record,dict) or set(record)!={'status','sha256'} or record['status'] not in {'present_at_read','absent_at_read','unknown'}
                or (record['status']=='present_at_read' and (not isinstance(record['sha256'],str) or not re.fullmatch('[0-9a-f]{64}',record['sha256'])))
                or (record['status']!='present_at_read' and record['sha256'] is not None)):
            raise ValueError('Cancellation record export refused')
    if value['bindingStatus']!='bound_original_records' and (value['stopDisposition'] is not None or value['receiptResult'] is not None):
        raise ValueError('Cancellation unbound export refused')
    return value


# One historical pre-intake operation, not a caller-selected host command.
SCALE_REQUEST = {'mode':'native_scale_records','runKey':'41226449485-1',
                 'releaseSha':'53c59911137757a11ff66a2883c869d9b4794c8d'}
SCALE_IMAGE = 'sha256:34cc966011d2aef198f6a98f5530c052678b978b445041774b50fc39026a4b64'
SCALE_TREE = 'bb9e6152eb7b0acba5e98f53c7cac1d85f3d081e'
SCALE_PROFILE = {'memoryBytes':38654705664,'swapBytes':0,'cpu':1,'pids':32,
    'hostMarginBytes':8589934592,'queryMs':20000,'fixtureAndCleanupMs':40000,
    'cleanupReserveMs':5000,'cardinality':35000000,'oldSpaceMiB':4000,
    'semiSpaceMiB':1,'outputCapBytes':131072}
SCALE_BINDING = {'schema':'legacy-native-scale-binding/v1','image':SCALE_IMAGE,
    'fixtureSHA256':'7e6c162af539a920c031fc051bff6b54914dc3e478bd98fa5a9b63d09ea098f1',
    'controllerSHA256':'06db00a873b0264f34d4a8561f18a072cdbced753afff931ba86def7f536efcd',
    'profile':SCALE_PROFILE}
SCALE_KEY = hashlib.sha256(json.dumps(SCALE_BINDING,sort_keys=True).encode()).hexdigest()
SCALE_NAME = 'ca-native-scale-' + SCALE_KEY[:32]
SCALE_LABEL = 'com.smarterpoker.qualification.native-census-scale'
SCALE_SCHEMA = 'existing-native-scale-records/v1'
SCALE_LIMITATION = 'Historical synthetic qualification only; no cleanup, retry, release or business authority.'
SCALE_ERRORS = ('owned disposable container state unknown',
    'disposable fixed scale fixture failed; no automatic retry',
    'container creation acknowledgement unknown; cleanup remains unknown',
    'disposable cleanup deadline exhausted','disposable cleanup not proved',
    'disposable container ownership refused','fixture output exceeded bound',
    'scale fixture identity or completeness refused',
    'actual scale measurements, resource controls or reserve refused',
    'full disposable fixture/cleanup exceeded 40 seconds',
    'serving identity changed during qualification')


def scale_error(value):
    if not isinstance(value,str): return None
    raw=value.encode()
    return {'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw),
            'categories':[item for item in SCALE_ERRORS if item in value] or ['unclassified']}


def scale_result(value):
    if value is None: return None
    if not isinstance(value,dict): raise ValueError('Scale result refused')
    answer={}
    for key in ('count','allocationMs','queryMs','fixtureMs','matched','cgroupPeak','maxRSSKiB'):
        if key in value:
            item=value[key]
            if type(item) not in (int,float) or not 0 <= item <= 2**63: raise ValueError('Scale number refused')
            answer[key]=item
    for key in ('ok','prototypeRestored'):
        if key in value:
            if type(value[key]) is not bool: raise ValueError('Scale flag refused')
            answer[key]=value[key]
    for key,pattern in {'schema':r'legacy-native-scale-fixture/v1',
        'qualification':r'synthetic-cardinality-and-memory-only','fixtureSHA256':r'[0-9a-f]{64}',
        'binarySHA256':r'[0-9a-f]{64}','sourceSHA256':r'[0-9a-f]{64}',
        'node':r'v[0-9.]{1,30}','v8':r'[0-9.a-z-]{1,40}',
        'arch':r'(x64|arm64)','platform':r'linux'}.items():
        if key in value:
            if not isinstance(value[key],str) or not re.fullmatch(pattern,value[key]): raise ValueError('Scale identity refused')
            answer[key]=value[key]
    for key,fields in {'before':('used','available','heapLimit','process','rss','cgroupPeak'),
                       'attempt':('predicateVisits','arrayAllocated','deadlineRefused'),
                       'cgroup':('memoryMax','swapMax','cpuMax','pidsMax')}.items():
        if key not in value: continue
        if not isinstance(value[key],dict): raise ValueError('Scale nested result refused')
        answer[key]={}
        for field in fields:
            if field not in value[key]: continue
            item=value[key][field]
            valid=(type(item) is bool if field in ('arrayAllocated','deadlineRefused') else
                   isinstance(item,str) and re.fullmatch(r'[0-9]{1,20}( [0-9]{1,20})?',item)
                   if key=='cgroup' else type(item) in (int,float) and 0<=item<=2**63)
            if not valid: raise ValueError('Scale nested scalar refused')
            answer[key][field]=item
    return answer


def scale_read_file(directory,name):
    # Fixed names only; root caller + secure directories establish root custody.
    fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory)
    try:
        before=os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid!=os.geteuid()
                or before.st_mode & 0o022 or before.st_size>131072):
            raise ValueError('Scale file custody refused')
        raw=b''
        while len(raw)<=131072:
            part=os.read(fd,min(4096,131073-len(raw)))
            if not part: break
            raw+=part
        after=os.fstat(fd)
        identity=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_uid,s.st_mode)
        if identity(before)!=identity(after) or len(raw)!=before.st_size or len(raw)>131072:
            raise ValueError('Scale file changed')
        return raw
    finally: os.close(fd)


def scale_snapshot(directory):
    if directory is None:
        return {suffix:('absent_at_read',None,None) for suffix in ('json','intent','output')}
    result={}
    for suffix in ('json','intent','output'):
        try:
            raw=scale_read_file(directory,SCALE_KEY+'.'+suffix)
            value=json.loads(raw,object_pairs_hook=unique_object) if suffix!='output' else None
            result[suffix]=('present_at_read',raw,value)
        except FileNotFoundError: result[suffix]=('absent_at_read',None,None)
        except (OSError,ValueError): result[suffix]=('unknown',None,None)
    return result


def scale_docker(deadline):
    fields=['.Id','.Image','.State.Status','.State.Running','.State.ExitCode','.State.OOMKilled',
        '.HostConfig.Memory','.HostConfig.MemorySwap','.HostConfig.NanoCpus','.HostConfig.PidsLimit',
        '.HostConfig.ReadonlyRootfs','.HostConfig.NetworkMode',
        '(index .Config.Labels "'+SCALE_LABEL+'")']
    template=' '.join('{{json '+field+'}}' for field in fields)
    try:
        reply=_inspector_command(['docker','inspect','--type','container','--format',template,SCALE_NAME],
                                 deadline,limit=4096,return_result=True)
    except (OSError,ValueError,subprocess.TimeoutExpired):
        return {'status':'unknown','code':'reader_unavailable'}
    if reply.returncode:
        stderr=reply.stderr.decode('utf-8',errors='replace').strip()
        missing=not reply.stdout.strip() and bool(re.fullmatch(r'(?:Error(?: response from daemon)?: )?No such (?:object|container): '+SCALE_NAME,stderr))
        code=('exact_container_missing' if missing else 'daemon_unavailable' if
              re.search(r'Cannot connect to the Docker daemon|Is the docker daemon running',stderr) else
              'permission_denied' if 'permission denied' in stderr.lower() else 'unclassified_nonzero')
        return {'status':'absent_at_read' if missing and not reply.stdout.strip() else 'unknown',
                'code':code,'exitCode':reply.returncode,'stderrBytes':len(reply.stderr),
                'stderrSHA256':hashlib.sha256(reply.stderr).hexdigest()}
    try:
        raw=reply.stdout.decode();values=[];decoder=json.JSONDecoder()
        while raw.strip():
            value,end=decoder.raw_decode(raw.lstrip());values.append(value);raw=raw.lstrip()[end:]
        if len(values)!=13 or values[1]!=SCALE_IMAGE or values[-1]!=SCALE_KEY: raise ValueError('binding')
        if not re.fullmatch('[0-9a-f]{64}',values[0]) or values[2] not in {'created','running','paused','restarting','removing','exited','dead'}: raise ValueError('identity')
        if any(type(values[i]) is not bool for i in (3,5,10)): raise ValueError('flags')
        if any(type(values[i]) is not int or not 0<=values[i]<=2**63 for i in (4,6,7,8,9)): raise ValueError('resources')
        if values[11] not in {'none','default','bridge','host'}: raise ValueError('network')
        return {'status':'bound_container_at_read','code':'selected_metadata',
                **dict(zip(('containerId','image','state','running','exitCode','oomKilled','memoryBytes',
                            'memorySwapBytes','nanoCpus','pidsLimit','readOnlyRootfs','networkMode','bindingKey'),values))}
    except (ValueError,TypeError,UnicodeError): return {'status':'unknown','code':'metadata_unbound'}


def scale_serving_value(value):
    fields={'container','image','revision','startedAt','instanceId'}
    if not isinstance(value,dict) or not fields<=set(value): raise ValueError('Scale serving tuple refused')
    result={k:value[k] for k in fields}
    if (not isinstance(result['container'],str) or not DIGEST.fullmatch(result['container'])
            or not isinstance(result['image'],str) or not re.fullmatch('sha256:[0-9a-f]{64}',result['image'])
            or not isinstance(result['revision'],str) or not SHA.fullmatch(result['revision'])
            or not isinstance(result['startedAt'],str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT[\d:.]+Z',result['startedAt'])
            or not isinstance(result['instanceId'],str) or not re.fullmatch(r'[1-9][0-9]*-[0-9a-f]{8}',result['instanceId'])):
        raise ValueError('Scale serving tuple refused')
    return result


def scale_serving(deadline):
    try:
        identity=inspector_identity(deadline)
        # Degraded 503 is a legitimate preactivation predecessor. Keep the
        # existing Inspector helper's stricter contract unchanged.
        raw=_inspector_command(['curl','--noproxy','*','--silent','--show-error',
            '--max-time','2','--write-out','\n%{http_code}',
            'http://127.0.0.1:8080/health'],deadline,limit=262144)
        body,separator,status=raw.rpartition(b'\n')
        if not separator or status not in (b'200',b'503'): raise ValueError('Scale health status refused')
        payload=json.loads(body,object_pairs_hook=unique_object)
        if (not isinstance(payload,dict) or payload.get('running') is not True
                or payload.get('releaseSha')!=EED or payload.get('version')!=EED[:8]
                or not isinstance(payload.get('instanceId'),str)
                or not re.fullmatch(r'1-[0-9a-f]{8}',payload['instanceId'])):
            raise ValueError('Scale predecessor identity refused')
        health={'source':EED,'instance':payload['instanceId']}
        revision=_inspector_command(['docker','image','inspect','--format',
            '{{index .Config.Labels "org.opencontainers.image.revision"}}',identity['image']],deadline,limit=256).decode().strip()
        if revision!=health['source']: raise ValueError('Scale serving revision differs')
        return scale_serving_value({'container':identity['container'],'image':identity['image'],
            'revision':revision,'startedAt':identity['startedAt'],'instanceId':health['instance']})
    except (OSError,ValueError,UnicodeError,subprocess.TimeoutExpired): return None


def scale_records(request,directory):
    selection(request)
    deadline=time.monotonic()+8
    serving_before=scale_serving(deadline)
    before=scale_snapshot(directory)
    answer={'schema':SCALE_SCHEMA,'readOnly':True,**request,'controlSha':request['releaseSha'],
        'bindingKey':SCALE_KEY,'records':{},'bindingStatus':'unknown','receipt':None,
        'output':None,'servingBefore':serving_before,'servingAfter':None,'container':scale_docker(deadline),'retryAllowed':False,'limitation':SCALE_LIMITATION}
    for suffix,(status,raw,_) in before.items():
        answer['records'][suffix]={'status':status,'sha256':hashlib.sha256(raw).hexdigest() if raw is not None else None}
    try:
        intent,receipt=before['intent'][2],before['json'][2]
        if any(row[0]=='unknown' for row in before.values()): raise ValueError('Scale record unreadable')
        if not isinstance(intent,dict) or intent.get('binding')!=SCALE_BINDING or intent.get('runId')!=request['runKey'] or intent.get('container')!=SCALE_NAME: raise ValueError('intent')
        if receipt is not None:
            candidate={'image':SCALE_IMAGE,'revision':request['releaseSha'],'serverTree':SCALE_TREE,'buildContract':'clean-server-archive-v1'}
            if receipt.get('binding')!=SCALE_BINDING or receipt.get('runId')!=request['runKey'] or receipt.get('candidate')!=candidate or receipt.get('status') not in {'qualified','refused'}: raise ValueError('receipt')
            safe={'servingBefore':scale_serving_value(receipt.get('servingBefore')),'servingAfter':scale_serving_value(receipt['servingAfter']) if receipt.get('servingAfter') is not None else None,'status':receipt['status'],'result':scale_result(receipt.get('result')),'error':scale_error(receipt.get('error'))}
            for field in ('cleanupProved','executionAcknowledged','observedOwnedContainer'):
                if type(receipt.get(field)) is not bool: raise ValueError('receipt flag')
                safe[field]=receipt[field]
            for field in ('elapsedMs','hostAvailableBytes'):
                item=receipt.get(field)
                if type(item) not in (int,float) or not 0<=item<=2**63: raise ValueError('receipt measurement')
                safe[field]=item
            answer['receipt']=safe
        if before['output'][0]=='present_at_read':
            raw=before['output'][1]
            try: output=scale_result(json.loads(raw,object_pairs_hook=unique_object))
            except (ValueError,TypeError,UnicodeError): output=None
            answer['output']={'format':'synthetic_json' if output is not None else 'non_json_or_unqualified',
                              'bytes':len(raw),'result':output}
        answer['bindingStatus']='bound_original_records'
    except (ValueError,TypeError,KeyError):
        answer['receipt']=answer['output']=None
    answer['servingAfter']=scale_serving(deadline)
    after=scale_snapshot(directory)
    container_after=scale_docker(deadline)
    if serving_before is None or serving_before!=answer['servingAfter'] or before!=after or answer['container']!=container_after or time.monotonic()>=deadline:
        answer['bindingStatus']='changed_or_deadline';answer['receipt']=answer['output']=None
        answer['container']={'status':'unknown','code':'changed_or_deadline'}
    return answer


def scale_remote(request):
    if os.geteuid()!=0: raise ValueError('Root read custody required')
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        for part in ('var','lib','club-arena','native-census-scale'):
            try:
                child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            except FileNotFoundError:
                return scale_records(request,None)
            os.close(fd);fd=child;info=os.fstat(fd)
            if info.st_uid!=0 or info.st_mode&0o022: raise ValueError('Scale directory custody refused')
        return scale_records(request,fd)
    finally: os.close(fd)


def validate_scale_reply(value,request):
    # Reconstruct every public projection, rejecting unknown transport fields.
    fields={'schema','readOnly','mode','runKey','releaseSha','controlSha','bindingKey','records',
            'bindingStatus','receipt','output','container','servingBefore','servingAfter','retryAllowed','limitation'}
    if not isinstance(value,dict) or set(value)!=fields or value['schema']!=SCALE_SCHEMA or value['readOnly'] is not True or value['retryAllowed'] is not False or any(value.get(k)!=v for k,v in request.items()) or value['controlSha']!=request['releaseSha'] or value['bindingKey']!=SCALE_KEY or value['limitation']!=SCALE_LIMITATION: raise ValueError('Scale export refused')
    if value['bindingStatus'] not in {'unknown','bound_original_records','changed_or_deadline'}: raise ValueError('Scale binding export refused')
    for suffix,row in value['records'].items():
        if suffix not in {'json','intent','output'} or set(row)!={'status','sha256'} or row['status'] not in {'present_at_read','absent_at_read','unknown'} or (row['sha256'] is not None and not DIGEST.fullmatch(row['sha256'])): raise ValueError('Scale record export refused')
    if set(value['records'])!={'json','intent','output'}: raise ValueError('Scale records export refused')
    # No raw error, file output, environment or arbitrary future fields survive.
    allowed={'receipt':{'servingBefore','servingAfter','status','result','error','cleanupProved','executionAcknowledged','observedOwnedContainer','elapsedMs','hostAvailableBytes'},'output':{'format','bytes','result'},'container':{'status','code','exitCode','stderrBytes','stderrSHA256','containerId','image','state','running','oomKilled','memoryBytes','memorySwapBytes','nanoCpus','pidsLimit','readOnlyRootfs','networkMode','bindingKey'}}
    for key,keys in allowed.items():
        row=value[key]
        if row is not None and (not isinstance(row,dict) or not set(row)<=keys): raise ValueError('Scale public fields refused')
        if key in {'receipt','output'} and row is not None and row.get('result')!=scale_result(row.get('result')): raise ValueError('Scale result export refused')
    error=value['receipt'].get('error') if value['receipt'] else None
    if error is not None and (set(error)!={'sha256','bytes','categories'} or not DIGEST.fullmatch(error['sha256']) or type(error['bytes']) is not int or not isinstance(error['categories'],list) or not set(error['categories'])<=set(SCALE_ERRORS)|{'unclassified'}): raise ValueError('Scale error export refused')
    for record in value['records'].values():
        if (record['status']=='present_at_read') != (record['sha256'] is not None): raise ValueError('Scale presence refused')
    for key in ('servingBefore','servingAfter'):
        if value[key] is not None and value[key]!=scale_serving_value(value[key]): raise ValueError('Scale serving export refused')
    receipt=value['receipt']
    if receipt is not None:
        for key in ('servingBefore','servingAfter'):
            if receipt.get(key) is not None and receipt[key]!=scale_serving_value(receipt[key]): raise ValueError('Scale retained serving refused')
        if set(receipt)!=allowed['receipt'] or receipt['status'] not in {'qualified','refused'}: raise ValueError('Scale receipt export refused')
        if any(type(receipt[k]) is not bool for k in ('cleanupProved','executionAcknowledged','observedOwnedContainer')): raise ValueError('Scale receipt flag refused')
        if any(type(receipt[k]) not in (int,float) or not 0<=receipt[k]<=2**63 for k in ('elapsedMs','hostAvailableBytes')): raise ValueError('Scale receipt number refused')
    output=value['output']
    if output is not None and (set(output)!=allowed['output'] or output['format'] not in {'synthetic_json','non_json_or_unqualified'} or type(output['bytes']) is not int or not 0<=output['bytes']<=131072): raise ValueError('Scale output export refused')
    container=value['container']
    if not isinstance(container,dict): raise ValueError('Scale container export refused')
    status=container.get('status');code=container.get('code')
    basic={'status','code'};errors=basic|{'exitCode','stderrBytes','stderrSHA256'}
    if status=='bound_container_at_read':
        if set(container)!=allowed['container']-{'stderrBytes','stderrSHA256'} or code!='selected_metadata' or container['image']!=SCALE_IMAGE or container['bindingKey']!=SCALE_KEY or not DIGEST.fullmatch(container['containerId']): raise ValueError('Scale container identity export refused')
        if container['state'] not in {'created','running','paused','restarting','removing','exited','dead'} or container['networkMode'] not in {'none','default','bridge','host'}: raise ValueError('Scale container state refused')
        if any(type(container[k]) is not bool for k in ('running','oomKilled','readOnlyRootfs')): raise ValueError('Scale container flag refused')
        if any(type(container[k]) is not int or not 0<=container[k]<=2**63 for k in ('exitCode','memoryBytes','memorySwapBytes','nanoCpus','pidsLimit')): raise ValueError('Scale container resource refused')
    elif status in {'unknown','absent_at_read'}:
        if code in {'reader_unavailable','metadata_unbound','changed_or_deadline'}:
            if status!='unknown' or set(container)!=basic: raise ValueError('Scale unknown export refused')
        elif code in {'exact_container_missing','daemon_unavailable','permission_denied','unclassified_nonzero'}:
            if set(container)!=errors or (status=='absent_at_read')!=(code=='exact_container_missing') or type(container['exitCode']) is not int or container['exitCode']==0 or type(container['stderrBytes']) is not int or not 0<=container['stderrBytes']<=4096 or not DIGEST.fullmatch(container['stderrSHA256']): raise ValueError('Scale Docker error export refused')
        else: raise ValueError('Scale Docker category refused')
    else: raise ValueError('Scale container status refused')
    if value['bindingStatus']!='bound_original_records' and (value['receipt'] is not None or value['output'] is not None): raise ValueError('Scale unbound result refused')
    return value


# A separate closed retained read. Never retarget the earlier SCALE_REQUEST.
COMPOSITION_SCALE_REQUEST = {'mode':'native_scale_composition_records','runKey':'41331258441-1',
    'releaseSha':'9a11ed13cceae561dfb37a8ed313d55046bc6bc5'}
COMPOSITION_SCALE_IMAGE = 'sha256:e913c2ce7cfa14893c74e2bb7c5270ebab76f908c990f1f64daf94e76d77542e'
COMPOSITION_SCALE_TREE = '4ccbfbc05c815c3034c41e47a56fbb27a5a035f9'
COMPOSITION_SCALE_BINDING = {'schema':'legacy-native-scale-binding/v1','image':COMPOSITION_SCALE_IMAGE,
    'fixtureSHA256':'51f79e00e63d0e3e72b81cf7a23968da957b5ca6a663869634c3cad4d9c04725',
    'controllerSHA256':'74d8827ccc7f9443f1239edb9ca8003b9bb796b90986cf4429abcdbac20407af',
    'collectorSHA256':'c94820db1f5b6619b66c36cab6a6b987bc4e54f80b187596ccb6770c8f5b3ee7',
    'compositionSHA256':'40601a15696fbf4574af7e305e5ad19918674d32c98a1912c40bdb1921883858',
    'profile':{**SCALE_PROFILE,'fixtureDeadlineMarginMs':2000,'measurementsPerImage':2}}
COMPOSITION_SCALE_KEY = hashlib.sha256(json.dumps(COMPOSITION_SCALE_BINDING,sort_keys=True).encode()).hexdigest()
COMPOSITION_SCALE_SCHEMA = 'existing-composition-scale-records/v1'
COMPOSITION_SCALE_LIMITATION = 'Retained original synthetic output only; no current cleanup, retry, release, Inspector or business authority.'


def composition_scale_output(raw):
    # Classify the whole original combined file; never extract a JSON line or
    # export banners, Inspector URLs, code, error text or private payloads.
    answer={'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest(),
        'inspectorBanner':any(line.startswith(b'Debugger listening on ws://') for line in raw.splitlines()),
        'inspectorHelpBanner':any(line.startswith(b'For help, see: https://nodejs.org/') for line in raw.splitlines()),
        'firstNonWhitespaceIsObject':raw.lstrip().startswith(b'{'),
        'jsonStatus':'valid_document','jsonErrorLine':None,'jsonErrorColumn':None}
    try: json.loads(raw,object_pairs_hook=unique_object)
    except json.JSONDecodeError as error:
        answer.update(jsonStatus='invalid_document',jsonErrorLine=error.lineno,jsonErrorColumn=error.colno)
    except (UnicodeError,ValueError,TypeError): answer['jsonStatus']='unqualified_document'
    return answer


def composition_scale_attempt(value,index,exported=False):
    if not isinstance(value,dict) or value.get('attempt')!=index or type(value.get('attempt')) is not int:
        raise ValueError('Composition attempt index refused')
    code=value.get('exitCode')
    if code is not None and (type(code) is not int or not -255<=code<=255):
        raise ValueError('Composition attempt exit refused')
    answer={'attempt':index,'exitCode':code,'resultPresent':value.get('resultPresent') if exported else value.get('result') is not None,
        'error':value.get('error') if exported else scale_error(value.get('error'))}
    for field in ('timedOut','cleanupProved','executionAcknowledged','observedOwnedContainer'):
        if type(value.get(field)) is not bool: raise ValueError('Composition attempt flag refused')
        answer[field]=value[field]
    if type(answer['resultPresent']) is not bool: raise ValueError('Composition result presence refused')
    return answer


def composition_scale_receipt(value,exported=False):
    if not isinstance(value,dict) or value.get('status') not in {'qualified','refused'}:
        raise ValueError('Composition receipt refused')
    answer={'status':value['status'],'error':value.get('error') if exported else scale_error(value.get('error')),
        'resultPresent':value.get('resultPresent') if exported else value.get('result') is not None}
    if type(answer['resultPresent']) is not bool: raise ValueError('Composition result presence refused')
    for field in ('cleanupProved','executionAcknowledged','observedOwnedContainer'):
        if type(value.get(field)) is not bool: raise ValueError('Composition flag refused')
        answer[field]=value[field]
    for field in ('elapsedMs','hostAvailableBytes'):
        number=value.get(field)
        if type(number) not in (int,float) or not 0<=number<=2**63:
            raise ValueError('Composition number refused')
        answer[field]=number
    for field in ('servingBefore','servingAfter'):
        answer[field]=scale_serving_value(value[field]) if value.get(field) is not None else None
    attempts=value.get('attempts')
    if not isinstance(attempts,list) or not 1<=len(attempts)<=2:
        raise ValueError('Composition bounded attempts refused')
    answer['attempts']=[composition_scale_attempt(row,index,exported) for index,row in enumerate(attempts,1)]
    fresh=value.get('freshRemeasurement')
    if fresh not in {'unused','available','none','used'} or (fresh=='used')!=(len(attempts)==2):
        raise ValueError('Composition retained remeasurement refused')
    answer['freshRemeasurement']=fresh
    if len(attempts)==2:
        first=answer['attempts'][0]
        if not first['timedOut'] or first['error'] is None or not any(first[k] for k in ('cleanupProved','executionAcknowledged','observedOwnedContainer')):
            raise ValueError('Composition first attempt did not qualify remeasurement')
    latest=answer['attempts'][-1]
    for field in ('cleanupProved','executionAcknowledged','observedOwnedContainer','resultPresent','error'):
        if answer[field]!=latest[field]: raise ValueError('Composition latest attempt disagrees')
    qualified=latest['error'] is None and latest['cleanupProved'] is True
    if answer['status']!=('qualified' if qualified else 'refused'):
        raise ValueError('Composition retained status disagrees')
    if len(attempts)==1:
        expected='unused' if qualified else 'available' if latest['timedOut'] and any(latest[k] for k in
            ('cleanupProved','executionAcknowledged','observedOwnedContainer')) else 'none'
        if fresh!=expected: raise ValueError('Composition retained retry state disagrees')
    if not exported and any(value[k]!=attempts[-1].get(k) for k in ('elapsedMs','hostAvailableBytes')):
        raise ValueError('Composition latest measurement disagrees')
    return answer


def composition_scale_snapshot(directory):
    answer={}
    for suffix in ('intent','json','output'):
        try:
            raw=scale_read_file(directory,COMPOSITION_SCALE_KEY+'.'+suffix) if directory is not None else None
            if raw is None: raise FileNotFoundError()
            value=json.loads(raw,object_pairs_hook=unique_object) if suffix!='output' else None
            answer[suffix]=('present_at_read',raw,value)
        except FileNotFoundError: answer[suffix]=('absent_at_read',None,None)
        except (OSError,ValueError): answer[suffix]=('unknown',None,None)
    return answer


def composition_scale_records(request,directory):
    selection(request)
    deadline=time.monotonic()+8
    before=composition_scale_snapshot(directory)
    answer={'schema':COMPOSITION_SCALE_SCHEMA,'readOnly':True,**request,
        'controlSha':request['releaseSha'],'image':COMPOSITION_SCALE_IMAGE,'bindingKey':COMPOSITION_SCALE_KEY,
        'records':{key:{'status':status,'sha256':hashlib.sha256(raw).hexdigest() if raw is not None else None}
                   for key,(status,raw,_) in before.items()},
        'bindingStatus':'unknown','receipt':None,'output':None,'retryAllowed':False,
        'limitation':COMPOSITION_SCALE_LIMITATION}
    try:
        intent,receipt=before['intent'][2],before['json'][2]
        if any(row[0]=='unknown' for row in before.values()): raise ValueError('Composition read refused')
        if (not isinstance(intent,dict) or intent.get('binding')!=COMPOSITION_SCALE_BINDING
                or intent.get('runId')!=request['runKey']
                or intent.get('container')!='ca-native-scale-'+COMPOSITION_SCALE_KEY[:32]):
            raise ValueError('Composition intent refused')
        if receipt is not None:
            candidate={'image':COMPOSITION_SCALE_IMAGE,'revision':request['releaseSha'],
                'serverTree':COMPOSITION_SCALE_TREE,'buildContract':'clean-server-archive-v1'}
            if (not isinstance(receipt,dict) or receipt.get('binding')!=COMPOSITION_SCALE_BINDING
                    or receipt.get('runId')!=request['runKey'] or receipt.get('candidate')!=candidate):
                raise ValueError('Composition receipt identity refused')
            answer['receipt']=composition_scale_receipt(receipt)
        if before['output'][0]=='present_at_read':
            answer['output']=composition_scale_output(before['output'][1])
        answer['bindingStatus']='bound_original_records'
    except (ValueError,TypeError,KeyError): answer['receipt']=answer['output']=None
    if before!=composition_scale_snapshot(directory) or time.monotonic()>=deadline:
        answer['bindingStatus']='changed_or_deadline';answer['receipt']=answer['output']=None
    return answer


def composition_scale_remote(request):
    if os.geteuid()!=0: raise ValueError('Root read custody required')
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        for part in ('var','lib','club-arena','native-census-scale'):
            try: child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            except FileNotFoundError: return composition_scale_records(request,None)
            os.close(fd);fd=child;info=os.fstat(fd)
            if info.st_uid!=0 or info.st_mode&0o022: raise ValueError('Composition directory custody refused')
        return composition_scale_records(request,fd)
    finally: os.close(fd)


def validate_composition_scale_reply(value,request):
    selection(request)
    fields={'schema','readOnly','mode','runKey','releaseSha','controlSha','image','bindingKey',
        'records','bindingStatus','receipt','output','retryAllowed','limitation'}
    if (not isinstance(value,dict) or set(value)!=fields or value['schema']!=COMPOSITION_SCALE_SCHEMA
            or value['readOnly'] is not True or value['retryAllowed'] is not False
            or any(value.get(k)!=v for k,v in request.items()) or value['controlSha']!=request['releaseSha']
            or value['image']!=COMPOSITION_SCALE_IMAGE or value['bindingKey']!=COMPOSITION_SCALE_KEY
            or value['limitation']!=COMPOSITION_SCALE_LIMITATION
            or value['bindingStatus'] not in {'unknown','bound_original_records','changed_or_deadline'}):
        raise ValueError('Composition export refused')
    if not isinstance(value['records'],dict) or set(value['records'])!={'intent','json','output'}:
        raise ValueError('Composition records refused')
    for row in value['records'].values():
        if (not isinstance(row,dict) or set(row)!={'status','sha256'}
                or row['status'] not in {'present_at_read','absent_at_read','unknown'}
                or (row['status']=='present_at_read' and (not isinstance(row['sha256'],str) or not DIGEST.fullmatch(row['sha256'])))
                or (row['status']!='present_at_read' and row['sha256'] is not None)):
            raise ValueError('Composition record refused')
    receipt=value['receipt']
    if receipt is not None:
        allowed={'status','error','cleanupProved','executionAcknowledged','observedOwnedContainer',
            'elapsedMs','hostAvailableBytes','servingBefore','servingAfter','attempts','freshRemeasurement','resultPresent'}
        if not isinstance(receipt,dict) or set(receipt)!=allowed: raise ValueError('Composition receipt export refused')
        # Validate public fields independently; error text never crosses transport.
        if composition_scale_receipt(receipt,exported=True)!=receipt:
            raise ValueError('Composition nested receipt export refused')
        for error in [receipt['error'],*(row['error'] for row in receipt['attempts'])]:
            if error is not None and (not isinstance(error,dict) or set(error)!={'bytes','sha256','categories'}
                    or type(error['bytes']) is not int or not 0<=error['bytes']<=131072
                    or not isinstance(error['sha256'],str) or not DIGEST.fullmatch(error['sha256'])
                    or not isinstance(error['categories'],list) or not error['categories']
                    or any(category not in (*SCALE_ERRORS,'unclassified') for category in error['categories'])):
                raise ValueError('Composition error export refused')
    output=value['output']
    if output is not None:
        allowed={'bytes','sha256','inspectorBanner','inspectorHelpBanner','firstNonWhitespaceIsObject',
            'jsonStatus','jsonErrorLine','jsonErrorColumn'}
        if (not isinstance(output,dict) or set(output)!=allowed or type(output['bytes']) is not int
                or not 0<=output['bytes']<=131072 or not isinstance(output['sha256'],str)
                or not DIGEST.fullmatch(output['sha256']) or output['sha256']!=value['records']['output']['sha256']
                or any(type(output[k]) is not bool for k in ('inspectorBanner','inspectorHelpBanner','firstNonWhitespaceIsObject'))
                or output['jsonStatus'] not in {'valid_document','invalid_document','unqualified_document'}):
            raise ValueError('Composition output export refused')
        for field in ('jsonErrorLine','jsonErrorColumn'):
            if (output['jsonStatus']=='invalid_document' and (type(output[field]) is not int or not 1<=output[field]<=131073)
                    or output['jsonStatus']!='invalid_document' and output[field] is not None):
                raise ValueError('Composition JSON position refused')
    if value['bindingStatus']!='bound_original_records' and (receipt is not None or output is not None):
        raise ValueError('Composition unbound data refused')
    return value


def control_inventory(request):
    """Fixed active generation only: metadata and digests; never execute its bytes."""
    if os.geteuid() != 0: raise ValueError('Root read custody required')
    return _control_inventory_at(request,Path('/usr/local/lib/club-arena'),Path('/opt/club-arena'))


def _control_inventory_at(request,parent,repo):
    deadline=time.monotonic()+12
    git_env={**{k:v for k,v in os.environ.items() if not k.startswith('GIT_')},'GIT_NO_REPLACE_OBJECTS':'1','GIT_NO_LAZY_FETCH':'1','GIT_OPTIONAL_LOCKS':'0'}
    link=parent/'engine-control'
    if not link.is_symlink(): raise ValueError('Control inventory refused')
    target=link.resolve(strict=True)
    sha=target.name
    if not SHA.fullmatch(sha) or target != parent/'engine-control-generations'/sha:
        raise ValueError('Control inventory refused')
    fd=os.open(target,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    def read(name):
        f=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
        try:
            before=os.fstat(f)
            if not stat.S_ISREG(before.st_mode) or before.st_size>1048576:
                raise ValueError('Control inventory refused')
            raw=os.read(f,1048577);after=os.fstat(f)
            ident=lambda x:(x.st_ino,x.st_size,x.st_mtime_ns,x.st_ctime_ns,x.st_mode)
            if ident(before)!=ident(after) or len(raw)!=before.st_size:
                raise ValueError('Control inventory refused')
            return raw
        finally: os.close(f)
    try:
        entries=sorted(os.listdir(fd))
        if len(entries)>64 or any(not re.fullmatch(r'[A-Za-z0-9._-]{1,100}',n) for n in entries):
            raise ValueError('Control inventory refused')
        try:
            manifest=read('generation-files');names=manifest.decode('utf8').splitlines()
        except (OSError,UnicodeError,ValueError):
            manifest=None;names=[]
        valid=bool(names) and len(names)==len(set(names)) and CONTROL_CORE.issubset(names) and all(re.fullmatch(r'[A-Za-z0-9._-]{1,100}',n) for n in names)
        if len(names)>64: raise ValueError('Control inventory refused')
        expected=set(names)|{'control-sha','generation-files'} if valid else set()
        subprocess.run(['git','-C',str(repo),'merge-base','--is-ancestor',sha,'origin/main'],env=git_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=3)
        rows=[];identities={}
        identity=lambda x:(x.st_ino,x.st_size,x.st_mtime_ns,x.st_ctime_ns,x.st_mode)
        for name in entries:
            if time.monotonic()>=deadline: raise ValueError('Control inventory refused')
            info=os.stat(name,dir_fd=fd,follow_symlinks=False)
            identities[name]=identity(info)
            kind='regular' if stat.S_ISREG(info.st_mode) else 'directory' if stat.S_ISDIR(info.st_mode) else 'symlink' if stat.S_ISLNK(info.st_mode) else 'other'
            digest=None;matches=None
            if kind=='regular':
                digest=hashlib.sha256(read(name)).hexdigest()
                if name in names and valid:
                    size=subprocess.run(['git','-C',str(repo),'cat-file','-s',sha+':server/scripts/'+name],env=git_env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=2)
                    if size.returncode==0 and (not size.stdout.strip().isdigit() or int(size.stdout)>1048576): raise ValueError('Control inventory refused')
                    result=subprocess.run(['git','-C',str(repo),'show',sha+':server/scripts/'+name],env=git_env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=2)
                    if len(result.stdout)>1048576: raise ValueError('Control inventory refused')
                    matches=result.returncode==0 and hashlib.sha256(result.stdout).hexdigest()==digest
            rows.append({'name':name,'kind':kind,'mode':stat.S_IMODE(info.st_mode),'sha256':digest,'sourceMatches':matches})
        if (entries!=sorted(os.listdir(fd)) or link.resolve(strict=True)!=target
            or any(identity(os.stat(n,dir_fd=fd,follow_symlinks=False))!=v for n,v in identities.items())):
            raise ValueError('Control inventory refused')
        if manifest is not None and read('generation-files')!=manifest:
            raise ValueError('Control inventory refused')
        try: control_matches=read('control-sha').decode('ascii').strip()==sha
        except (OSError,UnicodeError,ValueError): control_matches=False
        return {'schema':'active-control-inventory/v1','readOnly':True,**request,'activeControlSha':sha,
                'manifestValid':valid,'entrySetMatches':valid and set(entries)==expected,
                'controlShaMatches':control_matches,
                'manifestEntryCount':len(names),'missingEntries':sorted(expected-set(entries)),
                'extraEntries':sorted(set(entries)-expected) if valid else [],
                'allRegular':all(r['kind']=='regular' for r in rows),'entries':rows}
    finally: os.close(fd)


def validate_control_inventory(value,request):
    fields={'schema','readOnly','mode','runKey','releaseSha','activeControlSha','manifestValid','entrySetMatches','allRegular','entries','controlShaMatches','manifestEntryCount','missingEntries','extraEntries'}
    if (not isinstance(value,dict) or set(value)!=fields or value['schema']!='active-control-inventory/v1'
        or value['readOnly'] is not True or any(value[k]!=v for k,v in request.items())
        or not isinstance(value['activeControlSha'],str) or not SHA.fullmatch(value['activeControlSha'])
        or any(type(value[k]) is not bool for k in ['manifestValid','entrySetMatches','allRegular','controlShaMatches'])
        or not isinstance(value['entries'],list) or len(value['entries'])>64):
        raise ValueError('Control inventory refused')
    if type(value['manifestEntryCount']) is not int or not 0<=value['manifestEntryCount']<=64: raise ValueError('Control inventory refused')
    for key in ['missingEntries','extraEntries']:
        names=value[key]
        if not isinstance(names,list) or len(names)>66 or names!=sorted(set(names)) or any(not isinstance(n,str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,100}',n) for n in names): raise ValueError('Control inventory refused')
    names=[]
    for row in value['entries']:
        if (not isinstance(row,dict) or set(row)!={'name','kind','mode','sha256','sourceMatches'}
            or not isinstance(row['name'],str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,100}',row['name'])
            or row['kind'] not in {'regular','directory','symlink','other'}
            or type(row['mode']) is not int or not 0<=row['mode']<=0o7777
            or (row['kind']=='regular' and (not isinstance(row['sha256'],str) or not re.fullmatch('[0-9a-f]{64}',row['sha256'])))
            or (row['kind']!='regular' and (row['sha256'] is not None or row['sourceMatches'] is not None))
            or row['sourceMatches'] is not None and type(row['sourceMatches']) is not bool):
            raise ValueError('Control inventory refused')
        names.append(row['name'])
    if names!=sorted(set(names)) or value['allRegular']!=all(r['kind']=='regular' for r in value['entries']):
        raise ValueError('Control inventory refused')
    return value


def remote(request):
    request = selection(request)
    if request.get('mode') == 'intake_staging_records':
        return validate_intake_reply(intake_remote(request),request)
    if request.get('mode') == 'native_scale_composition_records':
        return validate_composition_scale_reply(composition_scale_remote(request),request)
    if request.get('mode') == 'active_control_inventory':
        return validate_control_inventory(control_inventory(request),request)
    if request.get('mode') == 'native_scale_records':
        return validate_scale_reply(scale_remote(request), request)
    if request.get('mode') == 'current_serving_inspector_role':
        return validate_serving_role(serving_role_remote(request), request)
    # All production paths are fixed. No environment/caller path override.
    root_fd = os.open(STATE_ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if request.get('mode') == 'retained_first_refusal':
            return retained_refusal_remote(request, root_fd)
        if request.get('mode') == 'failed_routine_custody':
            if os.geteuid() != 0: raise ValueError('Root read custody required')
            return failed_custody_remote(request, root_fd)
        if request.get('mode') == 'canonical_routine_owner':
            if os.geteuid() != 0: raise ValueError('Root read custody required')
            return routine_remote(request, root_fd)
        if request.get('mode') == 'cancellation_records':
            return cancellation_records(request, root_fd)
        if request.get('mode') == 'main_inspector_retirement':
            return retirement_records(request, root_fd)
        if request.get('mode') == 'legacy_checkpoint_inspector':
            return validate_inspector(inspector_remote(request, root_fd), request)
        if request.get('mode') == 'original_announcement_cause':
            return original_announcement_remote(request, root_fd)
        if request.get('mode') == 'pending_transaction':
            return pending_remote(request, root_fd)
        result_fd = os.open('engine-release-results', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                            dir_fd=root_fd)
        try:
            name = 'engine-recovery-window-' + request['runKey'] + '.json'
            window = read_json(root_fd, name)
            result = read_json(result_fd, request['runKey'] + '.json')
            answer = observation(request, window, result)
            answer['emergencyBasis'] = retained_reason(request, window, result)
            if answer['emergencyBasis'] is not None:
                answer['emergencyBasisStatus'] = 'retained_exact_invocation_producer_signs'
            if window != read_json(root_fd, name) or result != read_json(result_fd, request['runKey'] + '.json'):
                raise ValueError('Persisted evidence changed across the read')
            return answer
        finally:
            os.close(result_fd)
    finally:
        os.close(root_fd)


def validate_reply(value, request):
    if request.get("mode")=="retained_first_refusal":
        return validate_retained_refusal(value,request)
    if request.get("mode")=="original_announcement_cause":
        return validate_original_announcement(value,request)
    if request.get('mode') == 'failed_routine_custody':
        return validate_failed_custody_reply(value, request)
    if request.get('mode') == 'canonical_routine_owner':
        return validate_routine_reply(value, request)
    if request.get('mode') == 'intake_staging_records':
        return validate_intake_reply(value,request)
    if request.get('mode') == 'native_scale_composition_records':
        return validate_composition_scale_reply(value,request)
    if request.get('mode') == 'active_control_inventory':
        return validate_control_inventory(value,request)
    if request.get('mode') == 'native_scale_records':
        return validate_scale_reply(value, request)
    if request.get('mode') == 'cancellation_records':
        return validate_cancellation_records(value, request)
    if request.get('mode') == 'main_inspector_retirement':
        return validate_retirement_records(value, request)
    if request.get('mode') == 'current_serving_inspector_role':
        return validate_serving_role(value, request)
    if request.get('mode') == 'legacy_checkpoint_inspector':
        return validate_inspector(value, request)
    if request.get('mode') == 'pending_transaction':
        fields = {'schema', 'readOnly', 'runKey', 'releaseSha', 'mode', 'controlSha', 'requestDeadlineEpoch', 'breakDeadlineEpoch', 'stage', 'unit', 'child', 'journalSigns', 'journalStatus', 'journalFailure', 'legacyIntent', 'inspectorTcp', 'inspectorOwner', 'inspectorOwnerEvidence', 'absenceMeans'}
        if (not isinstance(value, dict) or set(value) != fields or value['schema'] != PENDING_SCHEMA
                or value['readOnly'] is not True or any(value[k] != request[k] for k in request)
                or not isinstance(value['controlSha'], str) or not SHA.fullmatch(value['controlSha'])
                or value['stage'] not in {'awaiting_certificate_marker_retained', 'unknown_not_retained'}
                or value['absenceMeans'] != 'unknown; bounded latest journal rows do not prove absence'):
            raise ValueError('Pending export refused')
        for key in ('requestDeadlineEpoch', 'breakDeadlineEpoch'):
            if value[key] is None and key == 'breakDeadlineEpoch':
                continue
            if type(value[key]) is not int:
                raise ValueError('Pending exported deadline refused')
            timestamp(value[key] * 1000)
        validate_pending_unit(value['unit'])
        validate_pending_child(value['child'])
        validate_pending_intent(value['legacyIntent'])
        validate_pending_tcp(value['inspectorTcp'])
        validate_pending_owner(value['inspectorOwner'], value['inspectorTcp'])
        validate_kernel_owner_evidence(value['inspectorOwnerEvidence'], value['inspectorOwner'], allow_not_observed=True)
        validate_pending_journal(value['journalSigns'], value['journalFailure'])
        if value['journalStatus'] != ('observed' if value['journalFailure'] is None else 'unavailable'):
            raise ValueError('Pending journal status refused')
        return value
    fields = {'schema', 'readOnly', 'runKey', 'releaseSha', 'cause', 'announcedAtMs',
              'freezeAtMs', 'windowEndsAtMs', 'sealedAtMs', 'evidenceBasis', 'emergencyBasisStatus', 'emergencyBasis'}
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError('Unknown exported fields')
    if value['readOnly'] is not True:
        raise ValueError('Read-only export marker differs')
    expected = observation(request,
        {'runId': value['runKey'], 'sha': value['releaseSha'],
         'announcedAt': value['announcedAtMs'], 'cause': value['cause']},
        {'schema': 1, 'runId': value['runKey'], 'sha': value['releaseSha'],
         'result': 'sealed', 'completedAt': value['sealedAtMs'] // 1000
         if type(value['sealedAtMs']) is int else None})
    basis = value['emergencyBasis']
    if basis is not None:
        invocation = basis.get('invocationId') if isinstance(basis, dict) else None
        window = {'announcedAt': value['announcedAtMs'], 'cause': value['cause']}
        validated_basis(basis, request, window,
                        {'completionRuntime': {'invocationId': invocation}, 'invocationIds': [invocation]})
        expected['emergencyBasis'] = basis
        expected['emergencyBasisStatus'] = 'retained_exact_invocation_producer_signs'
    if value != expected:
        raise ValueError('Exported evidence differs')
    return value


def main():
    if len(sys.argv) == 3 and sys.argv[1] == '--remote':
        request = selection(json.loads(base64.b64decode(sys.argv[2], validate=True)))
        try:
            print(json.dumps(remote(request)))
        except Exception as error:
            print(json.dumps(refusal(request, error)))
            raise SystemExit(1)
        return
    if len(sys.argv) != 1 or os.environ.get('GITHUB_EVENT_NAME') != 'repository_dispatch':
        raise ValueError('Explicit observation dispatch required')
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    if event.get('action') != 'audit-production-integrity':
        raise ValueError('Wrong observation event')
    request = selection(event.get('client_payload', {}).get('release_recovery_observation'))
    host = os.environ.get('HETZNER_HOST', '')
    key = os.environ.get('HETZNER_SSH_PRIVATE_KEY', '')
    pin = os.environ.get('HETZNER_HOST_KEY', '')
    if not re.fullmatch(r'[A-Za-z0-9.-]+', host) or host.startswith('-') or not key.strip() or not pin.strip():
        raise ValueError('Configured pinned transport unavailable')
    directory = Path(tempfile.mkdtemp(prefix='release-recovery-read-', dir=os.environ['RUNNER_TEMP']))
    try:
        for name, content in [('key', key), ('known_hosts', pin)]:
            path = directory / name
            path.write_text(content + '\n')
            path.chmod(0o600)
        for args in [['ssh-keygen', '-y', '-f', str(directory / 'key')],
                     ['ssh-keygen', '-l', '-f', str(directory / 'known_hosts')]]:
            subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=5)
        encoded = base64.b64encode(json.dumps(request).encode()).decode()
        args = ['ssh', '-i', str(directory / 'key'), '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
                '-o', 'StrictHostKeyChecking=yes', '-o', 'GlobalKnownHostsFile=/dev/null',
                '-o', 'UserKnownHostsFile=' + str(directory / 'known_hosts'), '-o', 'ConnectTimeout=10',
                'root@' + host, "python3 - --remote '" + encoded + "'"]
        transport_seconds = 120 if request.get('mode') == 'legacy_checkpoint_inspector' else 30
        reply = subprocess.run(args, input=Path(__file__).read_bytes(), capture_output=True, timeout=transport_seconds)
        if len(reply.stdout) > (32768 if request.get('mode') in {'active_control_inventory', 'canonical_routine_owner', 'failed_routine_custody'} else 8192 if request.get('mode') in {'native_scale_records','native_scale_composition_records','original_announcement_cause','retained_first_refusal'} else 4096):
            raise ValueError('Scoped evidence transport unavailable')
        if reply.returncode:
            try:
                failure = json.loads(reply.stdout, object_pairs_hook=unique_object)
            except (ValueError, UnicodeError):
                raise ValueError('Scoped evidence transport unavailable') from None
            raise validate_refusal(failure, request)
        answer = validate_reply(json.loads(reply.stdout, object_pairs_hook=unique_object), request)
        answer['observedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        serialized = json.dumps(answer, indent=2) + '\n'
        if key in serialized or pin in serialized:
            raise ValueError('Observation export refused')
        destination = Path('artifacts/release-recovery-observation')
        destination.mkdir(parents=True, exist_ok=True)
        target = destination / 'observation.json'
        target.write_text(serialized)
        target.chmod(0o600)
        print('Read-only existing release recovery evidence saved.')
    finally:
        shutil.rmtree(directory)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Never expose raw state, transport stderr, paths or credential values.
        print('Existing release recovery evidence unavailable. No production action performed.', file=sys.stderr)
        if isinstance(error, ScopedRefusal):
            print('Scoped refusal phase=' + error.phase + ' code=' + error.code, file=sys.stderr)
        sys.exit(1)
