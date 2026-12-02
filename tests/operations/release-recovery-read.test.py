#!/usr/bin/env python3
"""Actual fixed file reader on isolated native files; no host or provider calls."""
import importlib.util
import copy
import hashlib
import base64
import contextlib
import io
import ast
import json
import os
import subprocess
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('reader', ROOT / 'scripts/ci/read-scoped-release-recovery.py')
R = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(R)
REQUEST = {'runKey': '38268897283-1', 'releaseSha': 'a' * 40}
WINDOW = {'runId': REQUEST['runKey'], 'sha': REQUEST['releaseSha'],
          'announcedAt': 1791821651724, 'cause': 'engine-degraded'}
RESULT = {'schema': 1, 'runId': REQUEST['runKey'], 'sha': REQUEST['releaseSha'],
          'result': 'sealed', 'completedAt': 1791821800,
          'private_metadata': {'never_export': 'secret fixture'}}


def kernel_evidence(owner='unknown'):
    return ({'stage':'complete','code':'exclusive'} if owner in {'main','other_container_process'}
            else {'stage':'snapshot','code':'unproved'})



class RetainedFirstRefusalTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='retained-refusal-',dir=os.environ.get('TMPDIR'))
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.control='b'*40
        self.generations=self.root/'generations'
        self.generation=self.generations/self.control
        self.generation.mkdir(parents=True,mode=0o700)
        for name in R.RETAINED_REFUSAL_SOURCES:
            (self.generation/name).write_bytes((ROOT/'server/scripts'/name).read_bytes())
        self.requests=self.root/'engine-release-requests';self.requests.mkdir(mode=0o700)
        self.pins=self.root/'engine-release-generation-pins';self.pins.mkdir(mode=0o700)
        self.request={'mode':'retained_first_refusal','runKey':'123-1','releaseSha':'a'*40,'controlSha':self.control}
        self.request_path=self.requests/'123-1.request';self.pin_path=self.pins/'123-1.generation'
        url='https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/123'
        self.request_path.write_text('a'*40+'\n'+url+'\nPRIVATE_ACTOR_DO_NOT_EXPORT\n'+str(self.generation)+'\n'+self.control+'\n1999999999\n')
        self.pin_path.write_text(str(self.generation)+'\n'+self.control+'\n')
        self.request_path.chmod(0o600);self.pin_path.chmod(0o600)
        self.env={**os.environ,'ENGINE_RELEASE_STATE_DIR':str(self.root),'PYTHONDONTWRITEBYTECODE':'1'}
        self.args=['python3','-B',str(ROOT/'server/scripts/engine-release-seal.py'),'diagnostic-first-refusal',
            '--run-id','123-1','--sha','a'*40,'--control-sha',self.control,'--invocation-id','c'*32,
            '--generation',str(self.generation),'--request',str(self.request_path),'--pin',str(self.pin_path),
            '--run-url',url,'--origin','die','--exit-code','37']
        for name,value in [('STATE_ROOT',self.root),('RETAINED_REFUSAL_GENERATIONS',self.generations)]:
            patcher=patch.object(R,name,value);patcher.start();self.addCleanup(patcher.stop)
        self.record=self.root/'engine-release-diagnostics/123-1.first-refusal.json'

    def produce(self,attempt=False):
        # Producer CLI/atomic fsync/trap behavior is separately enforced by the
        # 13-case native wrapper. These independently assembled schema fixtures
        # exercise the read-only parser without six repeated CLI startups.
        binding={'runId':'123-1','targetSha':'a'*40,'controlSha':self.control,
            'generation':str(self.generation),'requestSha256':hashlib.sha256(self.request_path.read_bytes()).hexdigest(),
            'pinSha256':hashlib.sha256(self.pin_path.read_bytes()).hexdigest(),
            'transactionSha256':R.RETAINED_REFUSAL_SOURCES['engine-release-transaction.sh'],
            'producerSha256':R.RETAINED_REFUSAL_SOURCES['engine-release-seal.py']}
        envelope={'diagnosticOnly':True,'binding':binding,'invocationId':'c'*32,'observedAt':'2026-11-02T16:12:13+00:00'}
        directory=self.record.parent;directory.mkdir(mode=0o700)
        original_attempt={**envelope,'schema':'engine-release-attempt/v1',
            'terminalObservation':'UNKNOWN_UNTIL_FIRST_REFUSAL_OR_CANONICAL_RESULT'}
        target=directory/('123-1.attempt-'+'c'*32+'.json')
        target.write_text(json.dumps(original_attempt));target.chmod(0o600)
        if attempt:return
        state={k:'UNKNOWN' for k in ('checkpointRequired','drainedCutover','prepared','mutationStarted','lockHeld',
            'checkpointBudgetSeconds','checkpointWorkMs','checkpointProfile','predecessorSha','certificateExitStatus','breakEndEpoch')}
        value={**envelope,'schema':'engine-release-first-refusal/v1','origin':'die','stage':'UNKNOWN','exitCode':37,
            'signal':'UNKNOWN','sourceLine':0,'sourceLineSha256':None,'command':'SOURCE_LINE_ONLY_NOT_ARGV',
            'knownStateDigests':{k:None for k in ('seal','checkpointIntent','breakDeadline','awaitingCertificate')},
            'checkpointPath':str(self.request_path.with_suffix('.legacy-checkpoint-intent')),'shellState':state,
            'predecessor':{'selectedSha':'UNKNOWN','sealSha256':None},
            'certificate':{'exitStatus':'UNKNOWN','breakEndEpoch':'UNKNOWN','deadlineSha256':None,'awaitingMarkerSha256':None}}
        self.record.write_text(json.dumps(value));self.record.chmod(0o600)

    def read(self):
        with patch.object(R.subprocess,'run',side_effect=AssertionError('no command execution')):
            return R.remote(self.request)

    def test_retained_previous_generation_remains_readable_after_control_upgrade(self):
        # Immutable protected predecessor; later transport edits cannot rewrite history.
        for name, digest in R.RETAINED_REFUSAL_PRIOR_SOURCES[0].items():
            path = self.generation / name
            path.write_bytes((ROOT/'tests/fixtures/release-recovery-prior-control'/name).read_bytes())
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), digest)
        with patch.object(R, 'RETAINED_REFUSAL_SOURCES', R.RETAINED_REFUSAL_PRIOR_SOURCES[0]):
            self.produce()
        answer = self.read()
        self.assertEqual(answer['mode'], 'retained_first_refusal')

    def test_retained_selector_is_exact(self):
        self.assertEqual(R.selection(self.request),self.request)
        for key,value in [('extra','path'),('controlSha','../escape'),('runKey','123'),('releaseSha','BAD')]:
            wrong={**self.request,key:value}
            with self.assertRaises(ValueError):R.selection(wrong)

    def test_retained_read_after_cleanup_closed_projection_no_execution(self):
        self.produce();self.request_path.unlink();self.pin_path.unlink()
        before=self.record.read_bytes()
        answer=self.read()
        self.assertEqual(answer['observation'],'first_refusal_observed')
        self.assertEqual(answer['exitCode'],37)
        self.assertEqual(R.validate_reply(answer,self.request),answer)
        serialized=json.dumps(answer)
        for forbidden in ['PRIVATE_ACTOR','checkpointPath','generation/','/usr/local/','requestSha256']:
            self.assertNotIn(forbidden,serialized)
        self.assertEqual(self.record.read_bytes(),before)
        self.assertLess(len(serialized.encode()),8192)

    def test_retained_attempt_only_is_unknown_not_terminal(self):
        self.produce(attempt=True);self.request_path.unlink();self.pin_path.unlink()
        answer=self.read()
        self.assertEqual(answer['observation'],'unknown_no_first_refusal')
        self.assertEqual(answer['attemptCount'],0)
        self.assertIsNone(answer['exitCode'])
        self.assertTrue(answer['diagnosticOnly'])

    def test_retained_corrupt_private_symlink_and_source_refuse(self):
        self.produce();original=self.record.read_bytes()
        self.record.chmod(0o644)
        with self.assertRaises(ValueError):self.read()
        self.record.chmod(0o600);self.record.write_text('{}')
        with self.assertRaises(ValueError):self.read()
        self.record.unlink();self.record.symlink_to(self.request_path)
        with self.assertRaises(OSError):self.read()
        self.record.unlink();self.record.write_bytes(original);self.record.chmod(0o600)
        (self.generation/'engine-release-seal.py').write_text('untrusted code must not execute')
        with self.assertRaises(ValueError):self.read()

    def test_retained_deadline_and_export_tampering_refuse(self):
        self.produce()
        with patch.object(R.time,'monotonic',side_effect=[0,6]):
            with self.assertRaises(ValueError):self.read()
        answer=self.read()
        for key,value in [('exitCode',0),('stage','raw secret text'),('extra','/secret'),('signal','SIGKILL')]:
            with self.assertRaises(ValueError):R.validate_reply({**answer,key:value},self.request)

    def certified_state(self):
        return {**{key:'UNKNOWN' for key in ('checkpointRequired','drainedCutover','prepared',
            'mutationStarted','lockHeld','certificateExitStatus','breakEndEpoch')},
            'checkpointProfile':'eed-240s-certified-release-v1','predecessorSha':R.EED,
            'checkpointBudgetSeconds':320,'checkpointWorkMs':260000}

    def test_certified_retained_read_and_export_preserve_exact_bounded_profile(self):
        self.produce()
        value=json.loads(self.record.read_text())
        value['shellState']=self.certified_state()
        value['predecessor']['selectedSha']=R.EED
        self.record.write_text(json.dumps(value))
        before=self.record.read_bytes()
        answer=self.read()
        self.assertEqual(answer['shellState'],value['shellState'])
        self.assertEqual(answer['predecessor']['selectedSha'],R.EED)
        self.assertEqual(R.validate_reply(answer,self.request),answer)
        self.assertEqual(self.record.read_bytes(),before)
        # Missing values remain explicit UNKNOWN diagnostics, never zero or authority.
        state={**self.certified_state(),'checkpointBudgetSeconds':'UNKNOWN','checkpointWorkMs':'UNKNOWN'}
        self.assertEqual(R.diagnostic_shell_state(state),state)

    def test_certified_diagnostic_rejects_missing_or_foreign_predecessor(self):
        for source in ('UNKNOWN','a'*40,R.EED[:8],None):
            with self.subTest(source=source),self.assertRaises(ValueError):
                R.diagnostic_shell_state({**self.certified_state(),'predecessorSha':source})

    def test_certified_diagnostic_rejects_excess_or_malformed_allocations(self):
        for key,value in [('checkpointBudgetSeconds',321),('checkpointWorkMs',260001),
                          ('checkpointWorkMs',305000),('checkpointBudgetSeconds',True),
                          ('checkpointWorkMs',-1),('checkpointWorkMs',260000.0),
                          ('checkpointWorkMs','260000ms'),('checkpointRequired',2),('extra',1)]:
            with self.subTest(key=key,value=value),self.assertRaises(ValueError):
                R.diagnostic_shell_state({**self.certified_state(),key:value})

    def test_certified_allowance_does_not_expand_ordinary_or_unknown_profiles(self):
        for profile,budget,work in [('legacy-40s-v1',40,25000),('eed-80s-v1',80,65000),
                                    ('UNKNOWN',300,300000)]:
            state={**self.certified_state(),'checkpointProfile':profile,
                   'checkpointBudgetSeconds':budget,'checkpointWorkMs':work}
            self.assertEqual(R.diagnostic_shell_state(state),state)
            with self.assertRaises(ValueError):
                R.diagnostic_shell_state({**state,'checkpointBudgetSeconds':320})
            with self.assertRaises(ValueError):
                R.diagnostic_shell_state({**state,'checkpointWorkMs':300001})
        with self.assertRaises(ValueError):
            R.diagnostic_shell_state({**self.certified_state(),'checkpointProfile':'eed-240s-v1'})

    def test_retained_exact_original_attempt_is_required(self):
        self.produce()
        (self.record.parent/('123-1.attempt-'+'c'*32+'.json')).unlink()
        with self.assertRaises((ValueError,FileNotFoundError)):self.read()


class ServingRoleTests(unittest.TestCase):
    def test_pending_retains_exact_expired_announcement_causes(self):
        unit = {'activeState':'activating','subState':'start','invocationId':'a'*32}
        messages = [('[engine-release-recover] announcement-only owner retained; no runtime restoration or terminal certification','announcement_only_recovery_retained'),
                    ('[engine-release-transaction] FATAL: this run announced inside an owner window that has since expired; its runtime entry is refused','expired_announced_runtime_refused'),
                    ('[engine-release-transaction] FATAL: immutable release not-after epoch expired before new release mutation','immutable_request_expired')]
        rows=[{'MESSAGE':message,'_SYSTEMD_INVOCATION_ID':unit['invocationId'],'_SYSTEMD_UNIT':'club-arena-engine-release-v1@'+REQUEST['runKey']+'.service','__REALTIME_TIMESTAMP':'1793440868000000'} for message,_ in messages]
        with patch.object(R,'bounded_journal',return_value=subprocess.CompletedProcess([],0,stdout=('\n'.join(json.dumps(row) for row in rows)).encode())) as call:
            signs=R.pending_journal(REQUEST,unit)
        self.assertEqual([row['category'] for row in signs],[kind for _,kind in messages])
        grep=next(x for x in call.call_args.args[0] if x.startswith('--grep='))
        for message,_ in messages:
            self.assertIsNotNone(R.re.search(grep[7:],message))
        R.validate_pending_journal(signs,None)

    def test_pending_child_exact_proc_identity_and_no_commandline_export(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        unit = {'activeState':'activating', 'subState':'start', 'invocationId':'a'*32}
        name = 'club-arena-engine-release-v1@'+request['runKey']+'.service'
        group = '/system.slice/'+name
        control = 'b'*40
        generation = '/usr/local/lib/club-arena/engine-control-generations/'+control
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def write(pid, field, value):
                path=root/str(pid)/field;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(value)
            for pid, parent in [(12,1),(13,12)]:
                write(pid,'stat',(str(pid)+' (bash) S '+str(parent)+' '+' '.join(['0']*17)+' 123 0').encode())
                write(pid,'cgroup',('0::'+group+'\n').encode())
            write(12,'cmdline',('bash\0/usr/local/lib/club-arena/engine-release-unit-wrapper-v1.sh\0start\0'+request['runKey']+'\0').encode())
            write(12,'task/12/children',b'13')
            props=('MainPID=12\nControlGroup='+group+'\nInvocationID='+unit['invocationId']+'\n').encode()
            with patch.object(R,'KERNEL_PROC_ROOT',root), patch.object(R,'inspector_command',return_value=props):
                for script, tail, expected in [('engine-release-transaction.sh','','pinned_transaction'),('engine-release-recover.sh','\0--mode\0retryable','pinned_announcement_recovery')]:
                    write(13,'cmdline',('bash\0'+generation+'/'+script+'\0--run-id\0'+request['runKey']+tail+'\0').encode())
                    answer=R.pending_child(request,unit,control);R.validate_pending_child(answer)
                    self.assertEqual(answer['processClass'],expected)
                    self.assertNotIn('/usr/',json.dumps(answer));self.assertNotIn('12',json.dumps({k:v for k,v in answer.items() if k!='argvSha256'}))
                write(13,'cgroup',b'0::/other')
                self.assertEqual(R.pending_child(request,unit,control)['status'],'unproven')
                write(13,'cgroup',('0::'+group).encode());write(12,'task/12/children',b'13 14')
                self.assertEqual(R.pending_child(request,unit,control)['status'],'unproven')

    def test_serving_role_exact_selector(self):
        request = {'mode':'current_serving_inspector_role', 'releaseSha':R.EED,
                   'instanceId':'1-12345678'}
        self.assertEqual(R.selection(request), request)


    def test_serving_role_selector_refuses_every_extra_or_changed_identity(self):
        good={'mode':'current_serving_inspector_role','releaseSha':R.EED,'instanceId':'1-12345678'}
        bad=[None,[],{},dict(good,runKey=REQUEST['runKey']),dict(good,host='localhost'),
             dict(good,port=9229),dict(good,path='/proc'),dict(good,releaseSha='a'*40),
             dict(good,instanceId='1-1234567'),dict(good,instanceId='2-12345678'),
             dict(good,instanceId='1-ABCDEF12'),dict(good,instanceId=1)]
        bad += [{k:v for k,v in good.items() if k!=missing} for missing in good]
        for request in bad:
            with self.subTest(request=request),self.assertRaises(ValueError):R.selection(request)
        for old in [REQUEST,dict(REQUEST,mode='pending_transaction'),dict(REQUEST,mode='legacy_checkpoint_inspector')]:
            self.assertEqual(R.selection(old),old)

    def test_serving_role_dispatch_never_opens_transaction_files(self):
        request={'mode':'current_serving_inspector_role','releaseSha':R.EED,'instanceId':'1-12345678'}
        sentinel={'schema':'current-serving-inspector-role/v2','readOnly':True,**request,
            'inspectorOwner':'unknown','inspectorOwnerEvidence':kernel_evidence(),'limitation':'Kernel role only; no inspector ownership, provenance or action authority.'}
        with patch.object(R,'serving_role_remote',return_value=sentinel,create=True) as reader, \
                patch.object(R.os,'open',side_effect=AssertionError('transaction file access')):
            self.assertEqual(R.remote(request),sentinel)
        reader.assert_called_once_with(request)


    def setUp(self):
        self.request={'mode':'current_serving_inspector_role','releaseSha':R.EED,'instanceId':'1-12345678'}
        self.identity={'container':'c'*64,'image':'sha256:'+'d'*64,'running':'true',
            'startedAt':'2026-10-30T01:00:00.000Z','hostPid':'1234','restarts':'0'}
        self.health={'source':R.EED,'instance':self.request['instanceId']}
        self.boot='12345678-1234-1234-1234-123456789abc'

    @contextlib.contextmanager
    def bound(self,role='main',overrides=None):
        defaults={'_serving_boot_id':{'return_value':self.boot},
            'inspector_identity':{'return_value':self.identity},
            'pending_tcp_health':{'return_value':self.health},
            '_kernel_pid_stat':{'return_value':'987654'},
            'inspector_command':{'return_value':(R.EED+'\n').encode()},
            'pending_socket_owner_details':{'return_value':(role,kernel_evidence(role))}}
        defaults.update(overrides or {})
        with contextlib.ExitStack() as stack:
            mocks={name:stack.enter_context(patch.object(R,name,create=True,**options))
                   for name,options in defaults.items()}
            for name in ['pending_tcp_presence','inspector_remote','pending_remote','read_json']:
                stack.enter_context(patch.object(R,name,side_effect=AssertionError('forbidden read '+name)))
            yield mocks

    def test_serving_role_exact_minimal_private_reply_and_shared_deadline(self):
        for role in ['main','other_container_process','unknown']:
            with self.subTest(role=role),self.bound(role) as mocks:
                answer=R.serving_role_remote(self.request)
                self.assertEqual(answer,{'schema':'current-serving-inspector-role/v2','readOnly':True,
                    **self.request,'inspectorOwner':role,'inspectorOwnerEvidence':kernel_evidence(role),
                    'limitation':'Kernel role only; no inspector ownership, provenance or action authority.'})
                self.assertEqual(R.validate_reply(answer,self.request),answer)
                text=json.dumps(answer)
                for private in [self.boot,self.identity['container'],self.identity['image'],'987654','hostPid','/proc','runKey']:
                    self.assertNotIn(private,text)
                owner=mocks['pending_socket_owner_details'];owner.assert_called_once()
                self.assertEqual(owner.call_args.args[0],self.identity)
                deadline=owner.call_args.args[1]
                self.assertGreater(deadline,R.time.monotonic());self.assertLessEqual(deadline-R.time.monotonic(),8)
                for name in ['_serving_boot_id','inspector_identity','pending_tcp_health','_kernel_pid_stat','inspector_command']:
                    self.assertGreaterEqual(mocks[name].call_count,1)
                    for call in mocks[name].call_args_list:
                        self.assertIn(deadline,call.args)
                for call in mocks['inspector_command'].call_args_list:
                    self.assertEqual(call.args[0][:3],['docker','image','inspect'])
                    self.assertEqual(call.args[0][-1],self.identity['image'])

    def test_serving_role_identity_mutations_refuse_even_unknown_kernel(self):
        cases=[('_serving_boot_id',[self.boot,'aaaaaaaa-1234-1234-1234-123456789abc']),
               ('_kernel_pid_stat',['987654','987655']),
               ('pending_tcp_health',[self.health,dict(self.health,source='a'*40)]),
               ('pending_tcp_health',[self.health,dict(self.health,instance='1-87654321')])]
        for key in self.identity:
            changed=dict(self.identity);changed[key]=str(changed[key])+'changed'
            cases.append(('inspector_identity',[self.identity,changed]))
        for helper,values in cases:
            with self.subTest(helper=helper,values=values),self.bound('unknown',{helper:{'side_effect':values}}):
                with self.assertRaises(ValueError):R.serving_role_remote(self.request)

    def test_serving_role_wrong_source_instance_revision_and_invalid_kernel_refuse(self):
        cases=[('pending_tcp_health',{'source':'a'*40,'instance':self.request['instanceId']}),
               ('pending_tcp_health',dict(self.health,instance='1-87654321')),
               ('inspector_command',('a'*40+'\n').encode())]
        for helper,value in cases:
            with self.subTest(helper=helper,value=value),self.bound(overrides={helper:{'return_value':value}}):
                with self.assertRaises(ValueError):R.serving_role_remote(self.request)

    def test_serving_role_kernel_ambiguity_never_skips_final_bindings(self):
        for options in [{'return_value':None},{'return_value':'child'},
                        {'side_effect':PermissionError('private fixture')},
                        {'side_effect':ValueError('private fixture')}]:
            with self.subTest(options=options),self.bound(overrides={'pending_socket_owner_details':options}) as mocks:
                self.assertEqual(R.serving_role_remote(self.request)['inspectorOwner'],'unknown')
                for helper in ['_serving_boot_id','inspector_identity','pending_tcp_health','_kernel_pid_stat']:
                    self.assertEqual(mocks[helper].call_count,2)
            with self.bound(overrides={'pending_socket_owner_details':options,
                    '_serving_boot_id':{'side_effect':[self.boot,'aaaaaaaa-1234-1234-1234-123456789abc']}}):
                with self.assertRaises(ValueError):R.serving_role_remote(self.request)

    def test_serving_role_unavailable_and_expired_bindings_refuse_without_private_error(self):
        for helper in ['_serving_boot_id','inspector_identity','pending_tcp_health','_kernel_pid_stat','inspector_command']:
            for error in [PermissionError('private fixture'),ValueError('private fixture')]:
                with self.subTest(helper=helper,error=type(error)),self.bound(overrides={helper:{'side_effect':error}}):
                    with self.assertRaises(R.ScopedRefusal) as caught:R.serving_role_remote(self.request)
                    self.assertIn(caught.exception.phase,{'serving_role_' + stage for stage in R.SERVING_ROLE_STAGES})
                    self.assertIn(caught.exception.code,{'binding_unproved','evidence_unavailable','permission_denied'})
                    self.assertNotIn('private fixture',str(caught.exception))
        with self.bound(),patch.object(R.time,'monotonic',side_effect=[100]+[109]*40):
            with self.assertRaises(ValueError):R.serving_role_remote(self.request)

    def test_serving_role_refusal_retains_exact_boundary_through_transport(self):
        boundaries = [('_serving_boot_id', 'boot', None),
            ('inspector_identity', 'container', None),
            ('_kernel_pid_stat', 'process', None),
            ('pending_tcp_health', 'health', None),
            ('inspector_command', 'image', None),
            ('_serving_boot_id', 'recheck_boot', self.boot),
            ('_kernel_pid_stat', 'recheck_process', '987654'),
            ('inspector_identity', 'recheck_container', self.identity),
            ('pending_tcp_health', 'recheck_health', self.health)]
        errors = [(PermissionError('private host detail'), 'permission_denied'),
            (ValueError('private runtime detail'), 'evidence_unavailable'),
            (subprocess.TimeoutExpired(['private command'], 8), 'command_deadline'),
            (R.ScopedRefusal('inspector_container', 'command_nonzero'), 'command_nonzero'),
            (ValueError('Inspector read size'), 'command_size'),
            (ValueError('Inspector read deadline'), 'command_deadline'),
            (ValueError('Inspector native unavailable'), 'command_nonzero')]
        for helper, stage, first in boundaries:
            for error, code in errors:
                effects = [first, error] if first is not None else error
                with self.subTest(stage=stage, code=code), self.bound(overrides={helper:{'side_effect':effects}}):
                    with self.assertRaises(R.ScopedRefusal) as caught:
                        R.serving_role_remote(self.request)
                exported = R.refusal(self.request, caught.exception)
                restored = R.validate_refusal(exported, self.request)
                self.assertEqual((restored.phase, restored.code), ('serving_role_' + stage, code))
                self.assertNotIn('private', json.dumps(exported))
                self.assertEqual(set(exported), {'schema','readOnly','mode','releaseSha','instanceId','phase','code'})

    def test_serving_role_deadline_binding_and_unreviewed_codes_remain_refused(self):
        with self.bound(), patch.object(R.time, 'monotonic', side_effect=[100] + [109] * 40):
            with self.assertRaises(R.ScopedRefusal) as caught:
                R.serving_role_remote(self.request)
        self.assertEqual((caught.exception.phase, caught.exception.code),
                         ('serving_role_deadline', 'command_deadline'))
        with self.bound(overrides={'_serving_boot_id':{'side_effect':[self.boot, 'changed']}}):
            with self.assertRaises(R.ScopedRefusal) as caught:
                R.serving_role_remote(self.request)
        self.assertEqual((caught.exception.phase, caught.exception.code),
                         ('serving_role_recheck_binding', 'binding_unproved'))
        exported = R.refusal(self.request, caught.exception)
        for forged in [dict(exported, phase='serving_role_private_host'),
                       dict(exported, code='private exception'), dict(exported, retryAllowed=True)]:
            with self.subTest(forged=forged), self.assertRaises(ValueError):
                R.validate_refusal(forged, self.request)

    def test_serving_role_boot_reader_fixed_private_bounded_metadata_only(self):
        deadline=R.time.monotonic()+8
        with patch.object(R,'_kernel_read',return_value=(self.boot+'\n').encode()) as read:
            self.assertEqual(R._serving_boot_id(deadline),self.boot)
        read.assert_called_once_with(Path('/proc/sys/kernel/random/boot_id'),64,deadline)
        for raw in [b'',b'not-a-boot-id',b'A'*36,b'12345678-1234-1234-1234-123456789abc extra']:
            with self.subTest(raw=raw),patch.object(R,'_kernel_read',return_value=raw):
                with self.assertRaises(ValueError):R._serving_boot_id(deadline)

    def test_serving_role_reply_refuses_extra_missing_wrong_fields(self):
        good={'schema':'current-serving-inspector-role/v2','readOnly':True,**self.request,
            'inspectorOwner':'unknown','inspectorOwnerEvidence':kernel_evidence(),'limitation':'Kernel role only; no inspector ownership, provenance or action authority.'}
        bad=[dict(good,hostPid=1234),dict(good,readOnly=1),dict(good,inspectorOwner='child'),
             dict(good,releaseSha='a'*40),dict(good,instanceId='1-87654321'),dict(good,limitation='owned')]
        bad += [dict(good,inspectorOwnerEvidence=evidence) for evidence in [None,{},
            {'stage':'private','code':'unproved'},{'stage':'snapshot','code':'private'},
            {'stage':'snapshot','code':'unproved','hostPid':1234},
            {'stage':'complete','code':'exclusive'},
            {'stage':'not_observed','code':'not_read'}]]
        bad += [dict(good,inspectorOwner='main'),dict(good,schema='current-serving-inspector-role/v1')]
        bad += [{k:v for k,v in good.items() if k!=missing} for missing in good]
        for answer in bad:
            with self.subTest(answer=answer),self.assertRaises(ValueError):R.validate_reply(answer,self.request)


class ReaderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='native-recovery-', dir=ROOT.parent)
        self.root = Path(self.temp.name)
        (self.root / 'engine-release-results').mkdir()
        self.window = self.root / ('engine-recovery-window-' + REQUEST['runKey'] + '.json')
        self.result = self.root / 'engine-release-results' / (REQUEST['runKey'] + '.json')
        self.window.write_text(json.dumps(WINDOW))
        self.result.write_text(json.dumps(RESULT))
        self.patcher = patch.object(R, 'STATE_ROOT', self.root)
        self.patcher.start()
        # Exact-file fixtures never inspect the machine running the tests.
        self.tcp_patcher = patch.object(R, 'pending_tcp_presence', create=True,
            return_value=({'state':'unknown','binding':'unproved','code':'not_read'}, 'unknown',
                          {'stage':'not_observed','code':'not_read'}))
        self.tcp_patcher.start()

    def tearDown(self):
        self.tcp_patcher.stop()
        self.patcher.stop()
        self.temp.cleanup()

    def test_real_files_export_only_bound_identity_cause_and_times(self):
        answer = R.remote(REQUEST)
        self.assertEqual(answer['cause'], 'engine-degraded')
        self.assertEqual(answer['freezeAtMs'], 1791821771724)
        self.assertEqual(answer['windowEndsAtMs'], 1791822071724)
        self.assertNotIn('secret fixture', json.dumps(answer))
        self.assertNotIn('private_metadata', answer)
        self.assertEqual(answer['emergencyBasisStatus'], 'unknown_not_retained_in_selected_receipts')
        self.assertEqual(R.validate_reply(answer, REQUEST), answer)

    def test_pending_transaction_reads_exact_request_without_requiring_a_seal(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        directory = self.root / 'engine-release-requests'
        directory.mkdir()
        raw = '\n'.join([REQUEST['releaseSha'],
            'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
            'private actor fixture', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
            'b' * 40, '1791829999']) + '\n'
        (directory / (REQUEST['runKey'] + '.request')).write_text(raw)
        (directory / (REQUEST['runKey'] + '.intent')).write_text(raw)
        (directory / (REQUEST['runKey'] + '.awaiting-certificate')).write_text(REQUEST['releaseSha'] + '\n')
        for metadata in directory.iterdir(): metadata.chmod(0o600)
        unit = {'activeState': 'active', 'subState': 'running', 'invocationId': '1' * 32}
        with patch.object(R, 'pending_unit', return_value=unit, create=True), patch.object(R, 'pending_journal', return_value=[], create=True):
            answer = R.remote(request)
        self.assertEqual(answer['stage'], 'awaiting_certificate_marker_retained')
        self.assertEqual(answer['requestDeadlineEpoch'], 1791829999)
        self.assertEqual(answer['controlSha'], 'b' * 40)
        self.assertNotIn('private actor fixture', json.dumps(answer))
        self.assertNotIn('/opt/', json.dumps(answer))
        self.assertEqual(R.validate_reply(answer, request), answer)

    def test_pending_kernel_role_projection_keeps_original_unit_recheck(self):
        request={**REQUEST,'mode':'pending_transaction'}
        directory=self.root/'engine-release-requests';directory.mkdir()
        raw='\n'.join([REQUEST['releaseSha'],
            'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
            'private actor','/usr/local/lib/club-arena/engine-control-generations/'+'b'*40,'b'*40,'1791829999'])+'\n'
        for suffix in ['.request','.intent']:
            path=directory/(REQUEST['runKey']+suffix);path.write_text(raw);path.chmod(0o600)
        unit={'activeState':'active','subState':'running','invocationId':'1'*32}
        tcp={'state':'listening','binding':'matched','code':'connection_established'}
        with patch.object(R,'pending_unit',return_value=unit) as reads, \
                patch.object(R,'pending_journal',return_value=[]), \
                patch.object(R,'pending_tcp_presence',return_value=(tcp,'main',kernel_evidence('main'))) as tcp_reads:
            answer=R.remote(request)
        self.assertEqual(answer['inspectorOwner'],'main');self.assertEqual(answer['inspectorTcp'],tcp)
        self.assertEqual(answer['inspectorOwnerEvidence'],kernel_evidence('main'))
        self.assertEqual(reads.call_count,2);self.assertEqual(R.validate_reply(answer,request),answer)
        tcp_reads.assert_called_once_with(include_owner_evidence=True)
        self.assertNotIn('private',json.dumps(answer))
        for mutation in [{'inspectorOwner':'private PID123'},{'schema':'existing-release-pending-observation/v5'},
                         {'inspectorOwnerEvidence':{'stage':'descriptors','code':'permission_denied'}},
                         {'inspectorOwnerEvidence':{'stage':'complete','code':'exclusive','inode':'private'}},
                         {'inspectorOwnerEvidence':{'stage':'private','code':'unproved'}},
                         {'inspectorOwnerEvidence':{'stage':'snapshot','code':'private'}},
                         {'inspectorTcp':{'state':'closed','binding':'matched','code':'connection_refused'}}]:
            with self.subTest(mutation=mutation),self.assertRaises(ValueError):R.validate_reply({**answer,**mutation},request)
        with patch.object(R,'pending_unit',side_effect=[unit,{**unit,'invocationId':'2'*32}]), \
                patch.object(R,'pending_journal',return_value=[]), \
                patch.object(R,'pending_tcp_presence',return_value=(tcp,'main',kernel_evidence('main'))),self.assertRaises(R.ScopedRefusal) as refused:
            R.remote(request)
        self.assertEqual((refused.exception.phase,refused.exception.code),('pending_recheck_unit','evidence_unavailable'))

    def test_pending_remote_failure_reports_fixed_stage_without_private_detail(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        with self.assertRaises(R.ScopedRefusal) as caught:
            R.remote(request)
        self.assertEqual((caught.exception.phase, caught.exception.code),
                         ('pending_directory', 'records_absent'))
        directory = self.root / 'engine-release-requests'
        directory.mkdir()
        with self.assertRaises(R.ScopedRefusal) as caught:
            R.remote(request)
        self.assertEqual((caught.exception.phase, caught.exception.code),
                         ('pending_request_read', 'records_absent'))
        raw = '\n'.join([REQUEST['releaseSha'],
            'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
            'private actor fixture', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
            'b' * 40, '1791829999']) + '\n'
        for suffix in ('.request', '.intent'):
            path = directory / (REQUEST['runKey'] + suffix)
            path.write_text(raw); path.chmod(0o600)
        unit = {'activeState': 'active', 'subState': 'running', 'invocationId': '1' * 32}
        cases = [('read_lines', 'request_read'), ('pending_metadata', 'request_binding'),
                 ('pending_unit', 'unit')]
        for function, stage in cases:
            with self.subTest(stage=stage), \
                    patch.object(R, 'pending_unit', return_value=unit), \
                    patch.object(R, 'pending_journal', return_value=[]), \
                    patch.object(R, function, side_effect=ValueError('private fixture detail')):
                with self.assertRaises(R.ScopedRefusal) as caught:
                    R.remote(request)
                exported = R.refusal(request, caught.exception)
                validated = R.validate_refusal(exported, request)
                self.assertEqual((validated.phase, validated.code),
                                 ('pending_' + stage, 'evidence_unavailable'))
                self.assertNotIn('private fixture detail', json.dumps(exported))
        with patch.object(R, 'pending_unit', side_effect=[unit, {**unit, 'invocationId': '2' * 32}]), \
                patch.object(R, 'pending_journal', return_value=[]):
            with self.assertRaises(R.ScopedRefusal) as caught:
                R.remote(request)
            self.assertEqual(caught.exception.phase, 'pending_recheck_unit')

    def test_pending_journal_failure_preserves_only_rechecked_metadata_as_unknown(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        directory = self.root / 'engine-release-requests'; directory.mkdir()
        rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
                'private actor fixture', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
                'b' * 40, '1791829999']
        for suffix in ('.request', '.intent'):
            path = directory / (REQUEST['runKey'] + suffix)
            path.write_text('\n'.join(rows) + '\n'); path.chmod(0o600)
        unit = {'activeState': 'active', 'subState': 'running', 'invocationId': '1' * 32}
        with patch.object(R, 'pending_unit', return_value=unit) as reads, \
                patch.object(R, 'pending_journal', side_effect=ValueError('private journal detail')):
            answer = R.remote(request)
        self.assertEqual(reads.call_count, 2)
        self.assertEqual(answer['journalStatus'], 'unavailable')
        self.assertIsNone(answer['journalSigns'])
        self.assertEqual(answer['journalFailure'], {'phase': 'pending_journal', 'code': 'evidence_unavailable'})
        self.assertEqual(R.validate_reply(answer, request), answer)
        self.assertNotIn('private', json.dumps(answer))
        failures = [(ValueError('Recovery witness output refused'), 'output_bound'),
                    (ValueError('Pending journal unavailable'), 'command_nonzero'),
                    (ValueError('Pending journal ownership refused'), 'ownership_refused'),
                    (ValueError('Pending journal shape refused'), 'shape_refused'),
                    (ValueError('Duplicate persisted field'), 'fields_refused'),
                    (subprocess.TimeoutExpired('private command', 5), 'command_deadline'),
                    (OSError('private command'), 'command_unavailable'),
                    (json.JSONDecodeError('private', 'private', 0), 'json_refused')]
        for error, code in failures:
            with self.subTest(code=code), self.assertRaises(R.ScopedRefusal) as caught:
                R.pending_stage('journal', lambda: (_ for _ in ()).throw(error))
            self.assertEqual((caught.exception.phase, caught.exception.code), ('pending_journal', code))
        with self.assertRaises(RuntimeError):
            R.pending_stage('journal', lambda: (_ for _ in ()).throw(RuntimeError('unexpected')))
        for mutation in [{'journalSigns': []}, {'journalStatus': 'observed'},
                         {'journalFailure': {'phase': 'pending_unit', 'code': 'evidence_unavailable'}},
                         {'journalFailure': {'phase': 'pending_journal', 'code': 'private detail'}},
                         {'schema': 'existing-release-pending-observation/v1'}]:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                R.validate_reply({**answer, **mutation}, request)
        for target in ('unit', 'requests'):
            def journal(*args):
                if target == 'requests':
                    path = directory / (REQUEST['runKey'] + '.request')
                    path.write_text('changed')
                raise ValueError('private journal detail')
            with patch.object(R, 'pending_unit', side_effect=[unit, {**unit, 'invocationId': '2' * 32}] if target == 'unit' else None, return_value=unit), \
                    patch.object(R, 'pending_journal', side_effect=journal), self.assertRaises(R.ScopedRefusal):
                R.remote(request)

    def test_pending_mode_refuses_unknown_modes_and_export_forgery(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        for mode in ['pending', 'status', None, True, '$(id)']:
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                R.selection({**REQUEST, 'mode': mode})
        rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
                'actor', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
                'b' * 40, '1791829999']
        unit = {'activeState': 'active', 'subState': 'running', 'invocationId': '1' * 32}
        answer = R.pending_observation(request, rows, rows, None, None, unit, [])
        for mutation in [{'stage': 'ready'}, {'controlSha': 'secret'}, {'requestDeadlineEpoch': True},
                         {'unit': {**unit, 'invocationId': 'bad'}}, {'raw': 'private'},
                         {'journalSigns': [{'category': 'arbitrary', 'observedAtMs': WINDOW['announcedAt']}]},
                         {'journalSigns': [{'category': 'certificate_shut', 'observedAtMs': True}]}]:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                R.validate_reply({**answer, **mutation}, request)
        for index, value in [(0, 'c' * 40), (1, 'https://other.invalid'), (3, '/etc/keys'), (4, 'bad'), (5, '0')]:
            bad = [*rows]; bad[index] = value
            with self.subTest(index=index), self.assertRaises(ValueError):
                R.pending_observation(request, bad, bad, None, None, unit, [])
        with self.assertRaises(ValueError):
            R.pending_observation(request, rows, rows, ['c' * 40], None, unit, [])
        with self.assertRaises(ValueError):
            R.pending_observation(request, rows, rows, None, ['0'], unit, [])

    def test_pending_native_unit_and_journal_are_exact_readonly_and_sanitized(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        unit = {'activeState': 'active', 'subState': 'running', 'invocationId': '1' * 32}
        calls = []
        def show(args):
            calls.append(args)
            return types.SimpleNamespace(returncode=0, stdout=b'SubState=running\nActiveState=active\nInvocationID=' + b'1' * 32 + b'\n')
        with patch.object(R, 'bounded_journal', side_effect=show):
            self.assertEqual(R.pending_unit(request), unit)
        self.assertEqual(calls[0][:3], ['systemctl', 'show', 'club-arena-engine-release-v1@38268897283-1.service'])
        row = {'_SYSTEMD_INVOCATION_ID': unit['invocationId'],
               '_SYSTEMD_UNIT': calls[0][2], '__REALTIME_TIMESTAMP': '1791821800000000',
               'MESSAGE': '[engine-release-transaction] the restart certificate is shut with 299000ms of the break left: unparkedTables=66 unparkedReasons={cards_in_air:66} handsInFlightTotal=0',
               'ignored_metadata': 'private fixture'}
        def journal(args):
            calls.append(args)
            return types.SimpleNamespace(returncode=0, stdout=json.dumps(row).encode())
        with patch.object(R, 'bounded_journal', side_effect=journal):
            signs = R.pending_journal(request, unit)
        # This historical fixture's unquoted key is not Python producer repr.
        # Preserve its category while retaining unavailable causal details.
        self.assertEqual(signs, [{'category': 'certificate_shut', 'observedAtMs': 1791821800000, 'details': None}])
        self.assertNotIn('private', json.dumps(signs))
        self.assertIn('_SYSTEMD_INVOCATION_ID=' + '1' * 32, calls[-1])
        self.assertIn('_SYSTEMD_UNIT=' + calls[0][2], calls[-1])
        self.assertIn('--lines=12', calls[-1])
        for mutation in [{'_SYSTEMD_INVOCATION_ID': '2' * 32}, {'_SYSTEMD_UNIT': 'other.service'},
                         {'__REALTIME_TIMESTAMP': 'bad'}, {'MESSAGE': ['private']}]:
            with patch.object(R, 'bounded_journal', return_value=types.SimpleNamespace(returncode=0, stdout=json.dumps({**row, **mutation}).encode())), self.assertRaises(ValueError):
                R.pending_journal(request, unit)
        row['MESSAGE'] = 'arbitrary private message'
        with patch.object(R, 'bounded_journal', side_effect=journal):
            self.assertEqual(R.pending_journal(request, unit), [])

    def test_pending_certificate_retains_literal_counts_without_private_reason_names(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        template = ('[engine-release-transaction] the restart certificate is shut with %dms of the break left: '
                    'unparkedTables=%r unparkedReasons=%r handsInFlightTotal=%r\\n')
        self.assertIn(template, (ROOT / 'server/scripts/engine-release-transaction.sh').read_text())
        message = template.replace('\\n', '\n') % (296969, 3,
            {'cards_in_air': 2, 'private player fixture': 1}, 2)
        row = {'_SYSTEMD_INVOCATION_ID': unit['invocationId'],
               '_SYSTEMD_UNIT': 'club-arena-engine-release-v1@' + request['runKey'] + '.service',
               '__REALTIME_TIMESTAMP': '1793318108736000', 'MESSAGE': message.rstrip('\n')}
        with patch.object(R, 'bounded_journal', return_value=types.SimpleNamespace(returncode=0, stdout=json.dumps(row).encode())):
            signs = R.pending_journal(request, unit)
        self.assertEqual(signs[0]['details'][:3], [296969, 3, 2])
        self.assertEqual(signs[0]['details'][3][R.PENDING_REASON_ORDER.index('cards_in_air')], 2)
        self.assertEqual(signs[0]['details'][3][-1], 1)
        self.assertNotIn('private', json.dumps(signs))
        R.validate_pending_signs(signs)

    def test_pending_legacy_intent_absence_is_a_read_not_retry_authority(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        directory = self.root / 'engine-release-requests'; directory.mkdir()
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            summary, binding = R.pending_legacy_intent(request, fd, 'b' * 40)
            self.assertEqual(summary, {'status': 'absent_at_read', 'code': None})
            self.assertIsNone(binding)
            path = directory / (request['runKey'] + '.legacy-checkpoint-intent')
            value = {'instance': '1-12345678', 'container': 'c' * 64,
                     'startedAt': '2026-10-29T23:10:28.589Z', 'hostPid': 1234,
                     'source': R.EED, 'runId': request['runKey'], 'controlSha': 'b' * 40,
                     'at': 1793318108, 'retryAllowed': False}
            path.write_text(json.dumps(value)); path.chmod(0o600)
            summary, binding = R.pending_legacy_intent(request, fd, 'b' * 40)
            self.assertEqual(summary, {'status': 'bound_at_read', 'code': None})
            self.assertIsNotNone(binding)
            self.assertNotIn('1234', json.dumps(summary))
            self.assertEqual(R.pending_legacy_intent(request, fd, 'd' * 40)[0],
                             {'status': 'unknown', 'code': 'binding_refused'})
            path.unlink(); path.symlink_to(self.window)
            self.assertEqual(R.pending_legacy_intent(request, fd, 'b' * 40)[0],
                             {'status': 'unknown', 'code': 'evidence_unavailable'})
        finally:
            os.close(fd)

    def test_pending_literal_categories_counts_and_unknown_details_are_closed(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        cases = [
            ('[engine-release-transaction] the restart certificate is also shut: unparkedTables=None unparkedReasons=None', 'certificate_also_shut', [None, None, None, None]),
            ('[engine-release-transaction] the durable table break has 284999ms remaining, below the 285000ms candidate-and-recovery budget; refusing before mutation and waiting for a later certificate', 'candidate_budget_missed', [284999, 285000]),
            ('[engine-release-transaction] the locked table break has 244999ms remaining, below the 245000ms candidate-and-recovery budget; waiting for a later certificate', 'locked_budget_missed', [244999, 245000]),
            ('[engine-release-transaction] prove_rollback_readiness took 11000ms of the 15000ms entry allowance inside the 40s legacy checkpoint budget', 'rollback_readiness_completed', [11000, 15000, 40]),
            ('[engine-release-transaction] FATAL: legacy checkpoint did not retain the full restart certificate and 245000ms legacy reserve (240000ms remaining, certificate rc 2)', 'rollback_certificate_lost', [245000, 240000, 2]),
            ('[engine-release-inflight-hands] weekly payout owns the boundary; refusing cutover', 'weekly_owner_active', None),
            ('[engine-release-inflight-hands] UNKNOWN: private exception fixture', 'inflight_evidence_unavailable', None),
            ('[engine-release-transaction] FATAL: could not acquire the engine mutation lock for maintenance cutover', 'mutation_lock_unavailable', None),
            ('[engine-release-transaction] FATAL: deadline expired before maintenance cutover', 'mutation_lock_deadline', None),
            ('[engine-release-inflight-hands] 3 hand(s) in the air within 120s - refusing the cutover:', 'hands_in_air', [3, 120]),
        ]
        for message, category, details in cases:
            with self.subTest(category=category):
                row = {'_SYSTEMD_INVOCATION_ID': unit['invocationId'],
                       '_SYSTEMD_UNIT': 'club-arena-engine-release-v1@' + request['runKey'] + '.service',
                       '__REALTIME_TIMESTAMP': '1793318108736000', 'MESSAGE': message}
                with patch.object(R, 'bounded_journal', return_value=types.SimpleNamespace(returncode=0, stdout=json.dumps(row).encode())):
                    signs = R.pending_journal(request, unit)
                self.assertEqual(signs, [{'category': category, 'observedAtMs': 1793318108736, 'details': details}])
                R.validate_pending_signs(signs)
                self.assertNotIn('private', json.dumps(signs))
        prefix = '[engine-release-transaction] the restart certificate is shut with 299000ms of the break left: '
        for reasons in ["{'cards_in_air': True}", "{'cards_in_air': -1}",
                        "{'cards_in_air': 1, 'cards_in_air': 2}",
                        "__import__('os').system('private')", "{'cards_in_air': [1]}"]:
            self.assertIsNone(R.pending_certificate_details(prefix + 'unparkedTables=1 unparkedReasons=' + reasons + ' handsInFlightTotal=0'))
        for details in [[299000, 1, True, None], [299000, 1, 0, [1]],
                        [299000, 1, 0, [-1] * (len(R.PENDING_REASON_ORDER) + 1)]]:
            with self.assertRaises(ValueError):
                R.validate_pending_signs([{'category': 'certificate_shut', 'observedAtMs': 1793318108736, 'details': details}])

    def test_pending_optional_intent_changes_never_bypass_request_or_unit_rechecks(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        directory = self.root / 'engine-release-requests'; directory.mkdir()
        rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
                'private fixture', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
                'b' * 40, '1791829999']
        for suffix in ('.request', '.intent'):
            path = directory / (request['runKey'] + suffix)
            path.write_text('\n'.join(rows) + '\n'); path.chmod(0o600)
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        absent = ({'status': 'absent_at_read', 'code': None}, None)
        bound = ({'status': 'bound_at_read', 'code': None}, 'private binding')
        with patch.object(R, 'pending_unit', return_value=unit) as unit_reads, \
                patch.object(R, 'read_lines', wraps=R.read_lines) as file_reads, \
                patch.object(R, 'pending_journal', side_effect=ValueError('private journal')), \
                patch.object(R, 'pending_legacy_intent', side_effect=[absent, bound]), \
                patch.object(R, 'pending_tcp_presence', side_effect=OSError('private TCP failure')):
            answer = R.remote(request)
        self.assertEqual(unit_reads.call_count, 2)
        self.assertEqual(file_reads.call_count, 8)
        self.assertEqual(answer['legacyIntent'], {'status': 'unknown', 'code': 'changed_during_read'})
        self.assertIsNone(answer['journalSigns'])
        self.assertEqual(answer['inspectorTcp'], {'state':'unknown','binding':'unproved','code':'evidence_unavailable'})
        self.assertEqual(R.validate_reply(answer, request), answer)
        self.assertNotIn('private', json.dumps(answer))
        for mutation in [{'legacyIntent': {'status': 'absent_at_read', 'code': 'never_entered'}},
                         {'legacyIntent': {'status': 'bound_at_read', 'code': None, 'hostPid': 1}},
                         {'schema': 'existing-release-pending-observation/v2'}]:
            with self.assertRaises(ValueError): R.validate_reply({**answer, **mutation}, request)

    def test_pending_native_selector_retains_early_counts_despite_late_budget_noise(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        early = ('[engine-release-transaction] the restart certificate is shut with 296969ms of the break left: '
                 "unparkedTables=1 unparkedReasons={'cards_in_air': 1} handsInFlightTotal=1")
        late = "[engine-release-transaction] the restart certificate is also shut: unparkedTables=1 unparkedReasons={'cards_in_air': 1}"
        messages = [early] + [late] * 20
        def journal(args):
            # Exercise the actual fixed ERE with native grep, then the same
            # latest-N selection as journalctl. No systemd/host read occurs.
            pattern = next(arg.removeprefix('--grep=') for arg in args if arg.startswith('--grep='))
            selected = subprocess.run(['grep', '-E', pattern], input='\n'.join(messages) + '\n',
                                      capture_output=True, text=True, timeout=2, check=True).stdout.splitlines()
            limit = int(next(arg.removeprefix('--lines=') for arg in args if arg.startswith('--lines=')))
            self.assertEqual(limit, 12)
            rows = [{'_SYSTEMD_INVOCATION_ID': unit['invocationId'],
                     '_SYSTEMD_UNIT': 'club-arena-engine-release-v1@' + request['runKey'] + '.service',
                     '__REALTIME_TIMESTAMP': str(1793318108736000 + ordinal * 1000), 'MESSAGE': message}
                    for ordinal, message in enumerate(selected[-limit:])]
            return types.SimpleNamespace(returncode=0, stdout='\n'.join(json.dumps(row) for row in rows).encode())
        with patch.object(R, 'bounded_journal', side_effect=journal):
            signs = R.pending_journal(request, unit)
        self.assertEqual([sign['category'] for sign in signs], ['certificate_shut'])
        self.assertEqual(signs[0]['details'][:3], [296969, 1, 1])

    def recovery_messages(self):
        prefix = '[engine-release-transaction] '
        return [
            (prefix + 'newer release ' + 'c' * 40 + ' (run 40980634821-1) is in flight and owns any off-cycle window; this release waits for the scheduled break', 'recovery_newer_owner'),
            (prefix + 'legacy inspector absence is not proved; no recovery window requested and no inspector was touched', 'recovery_inspector_unproved'),
            (prefix + 'recovery announcement reservation could not be established; no window was announced, waiting for the scheduled break', 'recovery_reservation_unestablished'),
            (prefix + 'off-cycle window wanted (owner-ordered private-window-fixture) but one was already announced in the last hour; waiting for the scheduled break', 'recovery_rate_limited'),
        ] + [(prefix + 'fixed recovery announcement 1793318108736: ' + status + '; existing certificate and rollback budget remain required', 'recovery_announcement_' + status)
             for status in ['accepted', 'active', 'pending', 'busy', 'expired', 'use_hourly', 'unavailable', 'unknown']]

    def recovery_signs(self, messages, native=False):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        def journal(args):
            selected = messages
            if native:
                pattern = next(arg.removeprefix('--grep=') for arg in args if arg.startswith('--grep='))
                result = subprocess.run(['grep', '-E', pattern], input='\n'.join(messages) + '\n',
                                        capture_output=True, text=True, timeout=2)
                self.assertIn(result.returncode, [0, 1], result.stderr)
                self.assertIn('--lines=12', args)
                selected = result.stdout.splitlines()[-12:]
            rows = [{'_SYSTEMD_INVOCATION_ID': unit['invocationId'],
                     '_SYSTEMD_UNIT': 'club-arena-engine-release-v1@' + request['runKey'] + '.service',
                     '__REALTIME_TIMESTAMP': str(1793318108736000 + ordinal * 1000), 'MESSAGE': message}
                    for ordinal, message in enumerate(selected)]
            return types.SimpleNamespace(returncode=0, stdout='\n'.join(json.dumps(row) for row in rows).encode())
        with patch.object(R, 'bounded_journal', side_effect=journal):
            return R.pending_journal(request, unit)

    def test_pending_entry_producer_timestamps_are_selected_without_private_text(self):
        cases = [
            ('[engine-release-lightning-hold] Lightning hold recorded: 11 owned, 0 foreign, 0 refused', 'lightning_hold_recorded'),
            ('[engine-release-lightning-hold] Lightning hold released: 11 owned Cluster(s)', 'lightning_hold_released'),
            ('[engine-release-lightning-hold] UNKNOWN: private transport fixture', 'lightning_hold_unknown'),
        ]
        for phase, reason in [('admitted', 'verified'), ('locked', 'verified'),
                              ('checkpoint', 'verified'), ('completed', 'verified'),
                              ('refused', 'countdown_refused'), ('refused', 'checkpoint_refused')]:
            cases.append(('[engine-release-transaction] legacy entry phase=' + phase + ' reason=' + reason
                          + ' elapsedEntryMs=123 remainingEntryMs=39877 remainingWindowMs=290123',
                          'legacy_entry_' + (reason if phase == 'refused' else phase)))
        cases += [
            ('[engine-release-transaction] WARN: the Lightning hold answered UNKNOWN (exit 124); it is retried on the next pass', 'lightning_hold_timeout'),
            ('[engine-release-transaction] WARN: the Lightning hold answered UNKNOWN (exit 3); it is retried on the next pass', 'lightning_hold_unknown'),
            ('[engine-release-transaction] WARN: the Lightning hold helper could not run (exit 127); Lightning was NEVER ASKED to pause this pass and the census guard decides on its own', 'lightning_hold_helper_unavailable'),
        ]
        signs = self.recovery_signs([message for message, _ in cases], native=True)
        self.assertEqual([sign['category'] for sign in signs], [category for _, category in cases])
        self.assertTrue(all(sign['details'] is None for sign in signs))
        R.validate_pending_signs(signs)
        self.assertNotIn('private', json.dumps(signs))
        self.assertNotIn('290123', json.dumps(signs))

    def test_pending_entry_categories_refuse_unknown_phases_and_forged_details(self):
        bad = [
            '[engine-release-lightning-hold] Lightning hold recorded: bad owned, 0 foreign, 0 refused',
            '[engine-release-lightning-hold] Lightning hold released: 11 owned Cluster(s) private',
            '[engine-release-transaction] legacy entry phase=private reason=verified elapsedEntryMs=1 remainingEntryMs=2 remainingWindowMs=3',
            '[engine-release-transaction] legacy entry phase=admitted reason=private elapsedEntryMs=1 remainingEntryMs=2 remainingWindowMs=3',
            '[engine-release-transaction] legacy entry phase=admitted reason=verified elapsedEntryMs=1 remainingEntryMs=2 remainingWindowMs=3 private',
        ]
        self.assertEqual(self.recovery_signs(bad, native=True), [])
        with self.assertRaises(ValueError):
            R.validate_pending_signs([{'category': 'lightning_hold_recorded', 'observedAtMs': 1793318108736, 'details': [11]}])

    def test_pending_recovery_producer_messages_export_closed_categories_only(self):
        cases = self.recovery_messages()
        signs = self.recovery_signs([message for message, _ in cases])
        self.assertEqual([sign['category'] for sign in signs], [category for _, category in cases])
        self.assertTrue(all(sign['details'] is None for sign in signs))
        R.validate_pending_signs(signs)
        body = json.dumps(signs)
        for private in ['c' * 40, '40980634821', 'private-window-fixture']:
            self.assertNotIn(private, body)
        producer = (ROOT / 'server/scripts/engine-release-transaction.sh').read_text()
        for literal in ['newer release ${newer#* } (run ${newer%% *})',
                        'legacy inspector absence is not proved; no recovery window requested',
                        'recovery announcement reservation could not be established; no window was announced',
                        'off-cycle window wanted ($reason) but one was already announced',
                        'fixed recovery announcement $stamp: $outcome; existing certificate and rollback budget remain required']:
            self.assertIn(literal, producer)

    def test_pending_recovery_native_selector_retains_the_maintained_forms(self):
        cases = self.recovery_messages()
        signs = self.recovery_signs([message for message, _ in cases], native=True)
        self.assertEqual([sign['category'] for sign in signs], [category for _, category in cases])
        for reason in ['engine-degraded liveness=dead', 'engine-degraded wholeFleetStalled',
                       'engine-degraded tournamentManagersQuarantined=100',
                       'engine-degraded liveness=dead,wholeFleetStalled,tournamentManagersQuarantined=101']:
            message = cases[3][0].replace('owner-ordered private-window-fixture', reason)
            self.assertEqual(self.recovery_signs([message], native=True)[0]['category'], 'recovery_rate_limited')

    def test_pending_recovery_malformed_private_tails_are_not_classified(self):
        cases = self.recovery_messages()
        malformed = [cases[0][0].replace('c' * 40, 'C' * 40),
                     cases[0][0].replace('40980634821-1', 'private-run'),
                     cases[1][0] + ' private endpoint', cases[2][0] + ' private reason',
                     cases[3][0].replace('owner-ordered private-window-fixture', 'private cause'),
                     cases[3][0].replace('owner-ordered private-window-fixture', 'engine-degraded private=1'),
                     cases[3][0].replace('owner-ordered private-window-fixture', 'owner-ordered ' + 'x' * 65),
                     cases[4][0].replace(': accepted;', ': private;'),
                     cases[4][0].replace('1793318108736', '9999999999999'),
                     cases[4][0] + ' private endpoint']
        self.assertEqual(self.recovery_signs(malformed), [])

    def test_pending_recovery_export_refuses_unknown_statuses_and_details(self):
        sign = {'category': 'recovery_announcement_accepted', 'observedAtMs': 1793318108736, 'details': None}
        R.validate_pending_signs([sign])
        for mutation in [{'category': 'recovery_announcement_private'}, {'details': [1793318108736]},
                         {'reason': 'private fixture'}]:
            with self.assertRaises(ValueError): R.validate_pending_signs([{**sign, **mutation}])

    def test_pending_recovery_latest_rows_preserve_unknown_earlier_evidence(self):
        early = ('[engine-release-transaction] the restart certificate is shut with 296969ms of the break left: '
                 "unparkedTables=1 unparkedReasons={'cards_in_air': 1} handsInFlightTotal=1")
        signs = self.recovery_signs([early] + [self.recovery_messages()[1][0]] * 20, native=True)
        self.assertEqual(len(signs), 12)
        self.assertTrue(all(sign['category'] == 'recovery_inspector_unproved' for sign in signs))
        request = {**REQUEST, 'mode': 'pending_transaction'}
        rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
                'private fixture', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
                'b' * 40, '1791829999']
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        answer = R.pending_observation(request, rows, rows, [REQUEST['releaseSha']], None, unit, signs)
        self.assertIn('unknown', answer['absenceMeans'])
        self.assertLessEqual(len(json.dumps(answer).encode()), 4096)
        self.assertEqual(R.validate_reply(answer, request), answer)

    def test_pending_twelve_causal_signs_fit_unchanged_transport_on_realistic_full_counts(self):
        request = {**REQUEST, 'mode': 'pending_transaction'}
        rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
                'private fixture', '/usr/local/lib/club-arena/engine-control-generations/' + 'b' * 40,
                'b' * 40, '1791829999']
        unit = {'activeState': 'activating', 'subState': 'start', 'invocationId': '1' * 32}
        signs = [{'category': 'certificate_shut', 'observedAtMs': 1793318108736,
                  'details': [299999, 1000, 1000, [1000] * (len(R.PENDING_REASON_ORDER) + 1)]} for _ in range(12)]
        answer = R.pending_observation(request, rows, rows, [REQUEST['releaseSha']], None, unit, signs)
        self.assertLessEqual(len(json.dumps(answer).encode()), 4096)
        self.assertEqual(R.validate_reply(answer, request), answer)

    def test_pending_native_files_refuse_links_fifo_changed_and_oversized_bytes(self):
        fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            path = self.root / 'pending'
            self.assertIsNone(R.read_lines(fd, 'pending', optional=True))
            path.symlink_to(self.window)
            with self.assertRaises(OSError): R.read_lines(fd, 'pending', optional=True)
            path.unlink(); os.mkfifo(path)
            with self.assertRaises(ValueError): R.read_lines(fd, 'pending')
            path.unlink(); path.write_bytes(b'x' * 4097)
            with self.assertRaises(ValueError): R.read_lines(fd, 'pending')
            path.write_text('one\n'); path.chmod(0o644)
            with self.assertRaises(ValueError): R.read_lines(fd, 'pending')
            path.chmod(0o600)
            before = os.fstat
            calls = 0
            def changed(value):
                nonlocal calls
                row = before(value); calls += 1
                if calls == 2:
                    return types.SimpleNamespace(st_dev=row.st_dev, st_ino=row.st_ino, st_size=row.st_size,
                                                 st_mtime_ns=row.st_mtime_ns + 1, st_ctime_ns=row.st_ctime_ns,
                                                 st_uid=row.st_uid, st_gid=row.st_gid, st_mode=row.st_mode)
                return row
            with patch.object(R.os, 'fstat', side_effect=changed), self.assertRaises(ValueError):
                R.read_lines(fd, 'pending')
        finally:
            os.close(fd)

    def test_provenance_fixed_hash_only_census_covers_original_custody_modules(self):
        spec = importlib.util.spec_from_file_location('provenance', ROOT / 'scripts/ci/read-scoped-operator-hold-provenance.py')
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        needed = {'engine/HandController.js', 'engine/HandContinuationLane.js',
            'engine/PrivateHandContinuation.js', 'engine/TimeBankEngine.js',
            'engine/DisconnectEngine.js', 'engine/ServerTableEngineTurns.js',
            'services/F06HandPermit.js', 'services/TournamentRetirementCustody.js',
            'services/supabase/handContinuation.js', 'services/supabase/snapshots.js'}
        self.assertTrue(needed <= set(module.FILES))
        self.assertEqual(len(module.FILES), 24)
        self.assertEqual(len(set(module.FILES)), 24)
        self.assertTrue(all(path.endswith('.js') and '..' not in path for path in module.FILES))
        self.assertNotIn('process.env', module.NODE_READ)
        self.assertIn("return {path,bytes:bytes.length,sha256:", module.NODE_READ)

    def test_selection_refuses_paths_commands_wrong_types_and_unbounded_ids(self):
        for request in [None, {}, {**REQUEST, 'command': 'cat /app/.env'},
                        {**REQUEST, 'runKey': '../../keys'}, {**REQUEST, 'runKey': '1;id-1'},
                        {**REQUEST, 'runKey': '1' * 100 + '-1'},
                        {**REQUEST, 'releaseSha': '$(id)'}, {**REQUEST, 'releaseSha': True}]:
            with self.subTest(request=request), self.assertRaises(ValueError):
                R.selection(request)

    def test_wrong_window_run_sha_cause_time_or_extra_fields_fail_closed(self):
        for field, value in [('runId', '1-1'), ('sha', 'b' * 40), ('cause', 'missed-window'),
                             ('cause', None), ('announcedAt', True), ('announcedAt', -1)]:
            bad = {**WINDOW, field: value}
            self.window.write_text(json.dumps(bad))
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                R.remote(REQUEST)
        self.window.write_text(json.dumps({**WINDOW, 'arbitrary_detail': 'never export'}))
        with self.assertRaises(ValueError):
            R.remote(REQUEST)

    def test_wrong_terminal_run_sha_outcome_schema_or_outside_window_refused(self):
        for field, value in [('runId', '1-1'), ('sha', 'b' * 40), ('result', 'already-released'),
                             ('result', 'pending'), ('schema', True), ('completedAt', True),
                             ('completedAt', WINDOW['announcedAt']),
                             ('completedAt', (WINDOW['announcedAt'] + 119000) // 1000),
                             ('completedAt', (WINDOW['announcedAt'] + 421000) // 1000)]:
            self.result.write_text(json.dumps({**RESULT, field: value}))
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                R.remote(REQUEST)

    def test_all_named_causes_require_existing_seal_inside_window(self):
        for cause in sorted(R.CAUSES):
            self.window.write_text(json.dumps({**WINDOW, 'cause': cause}))
            self.assertEqual(R.remote(REQUEST)['cause'], cause)

    def test_missing_evidence_never_infers_ordinary_or_emergency_cause(self):
        self.window.unlink()
        with self.assertRaises(FileNotFoundError):
            R.remote(REQUEST)

    def test_malformed_duplicate_truncated_and_large_json_are_refused(self):
        for raw in [b'{', b'null', b'{"cause":"urgent","cause":"deadline"}', b'x' * 65537]:
            self.window.write_bytes(raw)
            with self.subTest(raw=raw[:20]), self.assertRaises((ValueError, json.JSONDecodeError)):
                R.remote(REQUEST)

    def test_symlink_file_and_directory_and_fifo_refused(self):
        self.window.unlink()
        self.window.symlink_to(self.result)
        with self.assertRaises(OSError):
            R.remote(REQUEST)
        self.window.unlink()
        os.mkfifo(self.window)
        with self.assertRaises(ValueError):
            R.remote(REQUEST)
        self.window.unlink()
        self.window.write_text(json.dumps(WINDOW))
        self.result.unlink()
        (self.root / 'engine-release-results').rmdir()
        (self.root / 'engine-release-results').symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(OSError):
            R.remote(REQUEST)

    def test_changed_second_read_refused(self):
        original = R.read_json
        calls = 0

        def changed(fd, name):
            nonlocal calls
            value = original(fd, name)
            calls += 1
            if calls == 3:
                value['cause'] = 'deadline'
            return value

        with patch.object(R, 'read_json', changed), self.assertRaises(ValueError):
            R.remote(REQUEST)

    def test_unapproved_export_field_or_boolean_readonly_or_wrong_time_refused(self):
        answer = R.remote(REQUEST)
        for mutation in [{'raw': 'no'}, {'readOnly': False}, {'readOnly': 1}, {'windowEndsAtMs': 0}, {'cause': 'missed'},
                         {'emergencyBasisStatus': 'passed'}]:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                R.validate_reply({**answer, **mutation}, REQUEST)

    def test_event_and_scheduled_invocation_refuse_before_transport(self):
        with patch.dict(os.environ, {'GITHUB_EVENT_NAME': 'schedule'}), patch.object(R.subprocess, 'run') as run:
            with self.assertRaises(ValueError):
                R.main()
            run.assert_not_called()

    def test_actual_client_uses_pinned_fixed_command_and_cleans_private_transport(self):
        event = self.root / 'event.json'
        event.write_text(json.dumps({'action': 'audit-production-integrity',
                                    'client_payload': {'release_recovery_observation': REQUEST}}))
        answer = R.remote(REQUEST)
        calls = []

        def execute(args, **kwargs):
            calls.append(args)
            if args[0] == 'ssh-keygen':
                return types.SimpleNamespace(returncode=0)
            self.assertEqual(args[0], 'ssh')
            self.assertIn('StrictHostKeyChecking=yes', args)
            self.assertIn('GlobalKnownHostsFile=/dev/null', args)
            self.assertEqual(args[-2], 'root@configured.example')
            self.assertTrue(args[-1].startswith("python3 - --remote '"))
            encoded = args[-1].split("'")[1]
            self.assertEqual(json.loads(R.base64.b64decode(encoded)), REQUEST)
            self.assertEqual(kwargs['input'], Path(R.__file__).read_bytes())
            self.assertEqual(kwargs['timeout'], 30)
            return types.SimpleNamespace(returncode=0, stdout=json.dumps(answer).encode())

        environment = {'GITHUB_EVENT_NAME': 'repository_dispatch', 'GITHUB_EVENT_PATH': str(event),
                       'HETZNER_HOST': 'configured.example', 'HETZNER_SSH_PRIVATE_KEY': 'opaque-test-key',
                       'HETZNER_HOST_KEY': 'opaque-test-pin', 'RUNNER_TEMP': str(self.root)}
        old = Path.cwd()
        try:
            os.chdir(self.root)
            with patch.dict(os.environ, environment), patch.object(R.subprocess, 'run', execute):
                R.main()
            exported = (self.root / 'artifacts/release-recovery-observation/observation.json').read_text()
            self.assertNotIn('opaque-test', exported)
            self.assertEqual(len(calls), 3)
            self.assertEqual(list(self.root.glob('release-recovery-read-*')), [])
        finally:
            os.chdir(old)

    def test_existing_workflow_reader_is_explicit_pinned_readonly_and_enforced(self):
        workflow = (ROOT / '.github/workflows/production-integrity-audit.yml').read_text()
        job = workflow.split('\n  scoped_release_recovery:', 1)[1].split('\n  scoped_operator_hold_image:', 1)[0]
        self.assertIn("github.event_name == 'repository_dispatch'", job)
        self.assertIn('github.event.client_payload.release_recovery_observation != null', job)
        self.assertIn('contents: read', job)
        self.assertNotIn('contents: write', job)
        self.assertIn('python3 -B tests/operations/release-recovery-read.test.py', job)
        self.assertIn('python3 -B scripts/ci/read-scoped-release-recovery.py', job)
        self.assertIn('actions/upload-artifact@v6', job)
        source = (ROOT / 'scripts/ci/read-scoped-release-recovery.py').read_text()
        self.assertIn('StrictHostKeyChecking=yes', source)
        self.assertIn("'_SYSTEMD_INVOCATION_ID=' + invocation", source)
        self.assertIn("'_SYSTEMD_UNIT=club-arena-engine-release-v1@' + request['runKey'] + '.service'", source)
        self.assertIn("'--lines=2'", source)
        self.assertIn('byte_limit + 1 - len(raw)', source)
        self.assertIn('byte_limit=8192', source)
        self.assertIn('0 <= byte_limit <= 8192', source)
        self.assertNotIn('shell=True', source)
        # This explicit inspector mode admits only immutable Docker reads and
        # its scalar-only helper, not lifecycle operations or a publisher.
        for forbidden in ["'restart'", "'stop'", "'kill'", "'rm'", "'run'"]:
            self.assertNotIn(forbidden, source[source.index('def inspector_identity'):source.index('def remote(')])
        for forbidden in ['Runtime.queryObjects', "SIGUSR1", 'inspector.close(', 'global.gc(', 'GameServer.']:
            self.assertNotIn(forbidden, R.INSPECTOR_NODE)
        self.assertEqual(R.INSPECTOR_NODE.count("method:'Runtime.evaluate'"), 1)
        self.assertIn("hostname:'127.0.0.1',port:9229", R.INSPECTOR_NODE)
        self.assertNotIn('process.env', R.INSPECTOR_NODE)
        # The only systemd operation is a bounded exact-unit metadata show.
        tree = ast.parse(source)
        lists = [node for node in ast.walk(tree) if isinstance(node, ast.List)
                 and node.elts and isinstance(node.elts[0], ast.Constant)
                 and node.elts[0].value == 'systemctl']
        self.assertEqual(len(lists), 6)
        self.assertTrue(all(node.elts[1].value == 'show' for node in lists))
        self.assertEqual({node.elts[-1].value for node in lists}, {'--property=ActiveState,SubState,InvocationID', '--property=MainPID,ControlGroup,InvocationID', '--property=LoadState,ActiveState,SubState,UnitFileState,Result,ExecMainStatus,MainPID,InvocationID', '--property=LoadState,ActiveState,SubState,UnitFileState,InvocationID', '--property=LoadState,ActiveState,SubState,UnitFileState,Job,MainPID,ControlPID,ControlGroup,FragmentPath,DropInPaths', '--property=LoadState,ActiveState,SubState,UnitFileState,Job,FragmentPath,DropInPaths'})
        self.assertIn('--property=ActiveState,SubState,InvocationID', source)

    def witness_fixture(self):
        invocation = 'd' * 32
        result = {**RESULT, 'invocationIds': [invocation],
                  'completionRuntime': {'invocationId': invocation}}
        row = {'__CURSOR': 's=abc;i=1;b=' + 'f' * 32, '__MONOTONIC_TIMESTAMP': '12345',
               '_BOOT_ID': 'f' * 32, 'MESSAGE': R.REASON_PREFIX + 'engine-degraded breaksSinceRestartCertified=1,liveness=dead',
               '_SYSTEMD_INVOCATION_ID': invocation,
               '_SYSTEMD_UNIT': 'club-arena-engine-release-v1@' + REQUEST['runKey'] + '.service',
               '__REALTIME_TIMESTAMP': str((WINDOW['announcedAt'] + 50) * 1000)}
        return result, row

    def test_actual_remote_handler_recovers_original_reason_without_raw_export(self):
        result, row = self.witness_fixture()
        self.result.write_text(json.dumps(result))
        before = R.observation(REQUEST, WINDOW, result)
        self.assertEqual(before['emergencyBasisStatus'], 'unknown_not_retained_in_selected_receipts')
        calls = []
        def journal(args):
            calls.append(args)
            self.assertIn('_SYSTEMD_INVOCATION_ID=' + row['_SYSTEMD_INVOCATION_ID'], args)
            self.assertIn('_SYSTEMD_UNIT=' + row['_SYSTEMD_UNIT'], args)
            self.assertIn('--lines=2', args)
            self.assertIn('--since=@' + str(WINDOW['announcedAt'] // 1000), args)
            return types.SimpleNamespace(returncode=0, stdout=json.dumps(row).encode())
        with patch.object(R, 'bounded_journal', journal):
            after = R.remote(REQUEST)
        self.assertEqual(len(calls), 1)
        self.assertEqual(after['emergencyBasis']['signs'], {'breaksSinceRestartCertified': 1, 'liveness': 'dead'})
        self.assertEqual(after['emergencyBasisStatus'], 'retained_exact_invocation_producer_signs')
        self.assertNotIn('MESSAGE', json.dumps(after))
        self.assertNotIn('secret fixture', json.dumps(after))
        self.assertEqual(R.validate_reply(after, REQUEST), after)

    def test_real_v255_profile_passes_actual_handler_and_discards_sequence_metadata(self):
        result, row = self.witness_fixture()
        row.update({'__SEQNUM': '18446744073709551615', '__SEQNUM_ID': 'a' * 32})
        self.result.write_text(json.dumps(result))
        with patch.object(R, 'bounded_journal', return_value=types.SimpleNamespace(returncode=0, stdout=json.dumps(row).encode())):
            answer = R.remote(REQUEST)
        self.assertEqual(answer['emergencyBasis']['signs']['liveness'], 'dead')
        self.assertNotIn('__SEQNUM', json.dumps(answer))
        self.assertEqual(R.validate_reply(answer, REQUEST), answer)

    def test_sequence_pair_must_be_complete_typed_positive_uint64_and_native_id(self):
        result, row = self.witness_fixture()
        pair = {'__SEQNUM': '1', '__SEQNUM_ID': 'a' * 32}
        mutations = [{'__SEQNUM': '1'}, {'__SEQNUM_ID': 'a' * 32}]
        mutations += [{**pair, '__SEQNUM': x} for x in [0, True, [], '0', '-1', '01', '18446744073709551616', '1' * 21]]
        mutations += [{**pair, '__SEQNUM_ID': x} for x in [None, [], 'g' * 32, 'a' * 31]]
        mutations += [{**pair, 'secret': 'never-export'}]
        for mutation in mutations:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                R.reason_from_rows(json.dumps({**row, **mutation}).encode(), REQUEST, WINDOW, result)

    def test_refusal_protocol_exports_only_literal_codes_never_exception_detail(self):
        for error, expected in [(ValueError('Recovery journal fields refused'), ('journal', 'fields_refused')),
                                (ValueError('/private/secret unknown'), ('remote', 'evidence_refused'))]:
            answer = R.refusal(REQUEST, error)
            refusal = R.validate_refusal(answer, REQUEST)
            self.assertEqual((refusal.phase, refusal.code), expected)
            self.assertNotIn('secret', json.dumps(answer))
        answer = R.refusal(REQUEST, ValueError('Recovery journal fields refused'))
        for mutation in [{'runKey': '1-1'}, {'releaseSha': 'b' * 40}, {'readOnly': 1},
                         {'schema': 'other'}, {'code': '/private/secret'}, {'phase': []},
                         {'raw': 'never export'}, {'phase': 'remote'}]:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                R.validate_refusal({**answer, **mutation}, REQUEST)

    def test_actual_remote_main_emits_only_bounded_refusal_on_native_failure(self):
        encoded = base64.b64encode(json.dumps(REQUEST).encode()).decode()
        output = io.StringIO()
        self.window.write_text(json.dumps({**WINDOW, 'secret': 'never-export'}))
        with patch.object(R.sys, 'argv', ['reader', '--remote', encoded]), contextlib.redirect_stdout(output), self.assertRaises(SystemExit) as exit_code:
            R.main()
        self.assertEqual(exit_code.exception.code, 1)
        exported = json.loads(output.getvalue())
        self.assertNotIn('secret', output.getvalue())
        self.assertEqual(R.validate_refusal(exported, REQUEST).code, 'evidence_refused')

    def test_actual_client_rejects_untrusted_failure_output_and_preserves_scoped_code(self):
        event = self.root / 'event.json'
        event.write_text(json.dumps({'action': 'audit-production-integrity', 'client_payload': {'release_recovery_observation': REQUEST}}))
        environment = {'GITHUB_EVENT_NAME': 'repository_dispatch', 'GITHUB_EVENT_PATH': str(event),
                       'HETZNER_HOST': 'configured.example', 'HETZNER_SSH_PRIVATE_KEY': 'opaque-test-key',
                       'HETZNER_HOST_KEY': 'opaque-test-pin', 'RUNNER_TEMP': str(self.root)}
        known = R.refusal(REQUEST, ValueError('Recovery journal fields refused'))
        for payload, exception in [(json.dumps(known).encode(), R.ScopedRefusal),
                                   (b'raw private host failure', ValueError),
                                   (json.dumps({**known, 'releaseSha': 'b' * 40}).encode(), ValueError),
                                   (b'x' * 4097, ValueError)]:
            def execute(args, **kwargs):
                return types.SimpleNamespace(returncode=0) if args[0] == 'ssh-keygen' else types.SimpleNamespace(returncode=1, stdout=payload, stderr=b'never-export-secret')
            with patch.dict(os.environ, environment), patch.object(R.subprocess, 'run', execute), self.assertRaises(exception) as failed:
                R.main()
            self.assertNotIn('secret', str(failed.exception))
            self.assertEqual(list(self.root.glob('release-recovery-read-*')), [])

    def test_wrong_invocation_unit_time_cause_and_extra_journal_fields_refused(self):
        result, row = self.witness_fixture()
        for mutation in [{'_SYSTEMD_INVOCATION_ID': 'e' * 32}, {'_SYSTEMD_UNIT': 'other.service'},
                         {'__REALTIME_TIMESTAMP': str((WINDOW['announcedAt'] - 1) * 1000)},
                         {'__REALTIME_TIMESTAMP': str((WINDOW['announcedAt'] + 120001) * 1000)},
                         {'MESSAGE': R.REASON_PREFIX + 'deadline something'}, {'secret': 'never export'},
                         {'MESSAGE': R.REASON_PREFIX + 'engine-degraded liveness=dead,arbitrary=secret'}]:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                R.reason_from_rows(json.dumps({**row, **mutation}).encode(), REQUEST, WINDOW, result)

    def test_missing_journal_is_unknown_and_ambiguous_or_malformed_is_not_pass(self):
        result, row = self.witness_fixture()
        self.result.write_text(json.dumps(result))
        for reply in [types.SimpleNamespace(returncode=0, stdout=b''),
                      types.SimpleNamespace(returncode=1, stdout=b'private error')]:
            with patch.object(R, 'bounded_journal', return_value=reply):
                self.assertIsNone(R.remote(REQUEST)['emergencyBasis'])
        for raw in [b'{', json.dumps(row).encode() + b'\n' + json.dumps(row).encode(), b'x' * 8193]:
            with self.subTest(raw=raw[:20]), self.assertRaises(ValueError):
                R.reason_from_rows(raw, REQUEST, WINDOW, result)

    def test_replay_invocation_and_corrupt_allowlist_refuse_before_journal(self):
        result, row = self.witness_fixture()
        for mutation in [{'invocationIds': ['e' * 32]}, {'invocationIds': ['d' * 32] * 2},
                         {'invocationIds': ['d' * 32, 'bad']},
                         {'completionRuntime': {'invocationId': 'e' * 32}}]:
            self.result.write_text(json.dumps({**result, **mutation}))
            with patch.object(R, 'bounded_journal') as journal, self.assertRaises(ValueError):
                R.remote(REQUEST)
            journal.assert_not_called()

    def test_sign_thresholds_types_duplicates_and_export_forgery_refused(self):
        result, row = self.witness_fixture()
        for tail in ['breaksSinceRestartCertified=0', 'tournamentManagersQuarantined=99',
                     'tournamentManagersQuarantined=2147483648', 'liveness=ok',
                     'wholeFleetStalled,wholeFleetStalled', 'liveness=dead,liveness=dead']:
            with self.subTest(tail=tail), self.assertRaises(ValueError):
                R.reason_from_rows(json.dumps({**row, 'MESSAGE': R.REASON_PREFIX + 'engine-degraded ' + tail}).encode(), REQUEST, WINDOW, result)
        answer = R.observation(REQUEST, WINDOW, result)
        with self.assertRaises(ValueError):
            R.validate_reply({**answer, 'emergencyBasisStatus': 'retained_exact_invocation_producer_signs'}, REQUEST)

    def test_bounded_native_process_never_collects_unbounded_journal(self):
        # Execute the actual bounded subprocess read in isolation; the host
        # selector is already pinned by the handler fixture above.
        reply = R.bounded_journal(['python3', '-c', 'print("native witness")'])
        self.assertEqual(reply.returncode, 0)
        self.assertEqual(reply.stdout, b'native witness\n')
        with self.assertRaises(ValueError):
            R.bounded_journal(['python3', '-c', 'print("x" * 9000)'])
        with self.assertRaises(ValueError):
            R.bounded_journal(['python3', '-c', 'print("x" * 40)'], byte_limit=32)
        with self.assertRaises(subprocess.TimeoutExpired):
            R.bounded_journal(['python3', '-c', 'print("bounded")'], absolute_deadline=R.time.monotonic()-1)

    def test_actual_reservation_and_terminal_producer_contracts_stay_bound(self):
        tree = ast.parse((ROOT / 'server/scripts/engine-release-seal.py').read_text())
        functions = {node.name: node for node in tree.body if isinstance(node, ast.FunctionDef)}
        reserve = functions['cmd_reserve_recovery_window']
        dictionaries = [node for node in ast.walk(reserve) if isinstance(node, ast.Dict)]
        self.assertTrue(any({key.value for key in node.keys if isinstance(key, ast.Constant)} ==
                            {'runId', 'sha', 'announcedAt', 'cause'} for node in dictionaries))
        self.assertTrue(any(isinstance(node, ast.Call) and ast.unparse(node) == 'int(time.time() * 1000)'
                            for node in ast.walk(reserve)))
        # The terminal result owner must keep schema 1 and epoch-second completion.
        owners = [node for node in functions.values() if any(
            isinstance(child, ast.Dict) and any(isinstance(key, ast.Constant) and key.value == 'completionRuntime'
                                               for key in child.keys) for child in ast.walk(node))]
        self.assertTrue(owners)
        producer = (ROOT / 'server/scripts/engine-release-transaction.sh').read_text()
        self.assertIn('INVOCATION_ID="${INVOCATION_ID:-}"', producer)
        self.assertIn('off-cycle recovery window reason: $reason', producer)
        self.assertIn('--control-sha "$CONTROL_SHA" --invocation-id "$INVOCATION_ID"', producer)
        # Historical journal witnesses above retain their original signs; the
        # current producer must not promote a missed certificate to an emergency.
        reason = producer[producer.index('recovery_window_reason() {'):producer.index('newer_release_in_flight() {')]
        self.assertNotIn('breaksSinceRestartCertified', reason)
        self.assertIn('RECOVERY_QUARANTINED_MANAGERS=100', producer)
        wrapper = (ROOT / 'server/scripts/engine-release-unit-wrapper.sh').read_text()
        self.assertIn('env ENGINE_CONTROL_DIR="$GENERATION"', wrapper)
        self.assertIn('"$GENERATION/engine-release-transaction.sh" --run-id "$RUN_KEY"', wrapper)
        for owner in owners:
            results = [node for node in ast.walk(owner) if isinstance(node, ast.Dict) and
                       any(isinstance(key, ast.Constant) and key.value == 'completedAt' for key in node.keys)]
            self.assertTrue(results)
            for result in results:
                fields = {key.value: value for key, value in zip(result.keys, result.values)
                          if isinstance(key, ast.Constant)}
                self.assertEqual(ast.literal_eval(fields['schema']), 1)
                self.assertEqual(ast.unparse(fields['completedAt']), 'int(time.time())')




class InspectorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='owned-inspector-', dir=ROOT.parent)
        self.root = Path(self.temp.name)
        d = self.root / 'engine-release-requests'; d.mkdir(); self.d = d
        self.request = {**REQUEST, 'mode': 'legacy_checkpoint_inspector'}
        self.intent = {'instance':'1-1234abcd','container':'c'*64,'startedAt':'2026-10-29T20:00:00.000Z',
            'hostPid':1234,'source':R.EED,'runId':REQUEST['runKey'],'controlSha':'b'*40,'at':1793307300.0,'retryAllowed':False}
        self.identity = {'container':'c'*64,'image':'sha256:'+'d'*64,'running':'true',
            'startedAt':self.intent['startedAt'],'hostPid':'1234','restarts':'0'}
        self.health = {'source':R.EED,'instance':self.intent['instance']}
        self.url = 'ws://127.0.0.1:9229/12345678-1234-1234-1234-123456789abc'
        self.digest = R.hashlib.sha256(self.url.encode()).hexdigest()
        self.native = {'pid':1,'usedHeapBytes':100000000,'availableHeapBytes':200000000,
            'heapLimitBytes':4000000000,'availableProcessBytes':1000000000}
        self.write_intent()
        rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/38268897283',
            'private actor', '/usr/local/lib/club-arena/engine-control-generations/'+'b'*40,'b'*40,'1793399999']
        for suffix in ['.request','.intent']:
            p=d/(REQUEST['runKey']+suffix);p.write_text('\n'.join(rows)+'\n');p.chmod(0o600)
        self.patches = [patch.object(R,'STATE_ROOT',self.root),patch.object(R,'inspector_identity',return_value=self.identity),
            patch.object(R,'inspector_health',return_value=self.health)]
        for p in self.patches:p.start()
        self.calls=[]
    def tearDown(self):
        for p in reversed(self.patches):p.stop()
        self.temp.cleanup()
    def write_intent(self):
        self.path=self.d/(REQUEST['runKey']+'.legacy-checkpoint-intent')
        self.path.write_text(json.dumps(self.intent));self.path.chmod(0o600)
    def command(self,args,deadline,**kwargs):
        self.calls.append(args)
        if args[1:3]==['image','inspect']:return (R.EED+'\n').encode()
        if args[1]=='logs':return ('2026-10-29T20:55:01.000000000Z Debugger listening on '+self.url+'\nprivate ignored log\n').encode()
        raise AssertionError(args)
    def run_probe(self, probes):
        with patch.object(R,'inspector_command',side_effect=self.command),patch.object(R,'inspector_probe',side_effect=probes) as probe:
            result=R.remote(self.request)
        self.assertEqual(R.validate_reply(result,self.request),result)
        return result,probe
    def test_closed_proves_only_absence_without_logs_or_websocket(self):
        v,p=self.run_probe([{'state':'closed','endpointSha256':None}])
        self.assertEqual(v['status'],'closed');self.assertIsNone(v['nativeMemory']);self.assertEqual(p.call_count,1)
        self.assertFalse(any(x[1]=='logs' for x in self.calls))
    def test_owned_exact_original_endpoint_exports_only_scalar_provenance(self):
        v,p=self.run_probe([{'state':'open','endpointSha256':self.digest},{'state':'owned','endpointSha256':self.digest,'native':self.native}])
        self.assertEqual(v['status'],'owned');self.assertTrue(v['nativeMemory']['predicateSatisfied'])
        self.assertEqual(p.call_args.args[-1],self.digest)
        for text in [self.url,'private','1234','c'*64,'/app']:
            if text=='1234':continue
            self.assertNotIn(text,json.dumps(v))
        self.assertEqual(v['readiness'],'unknown_not_certified_by_metadata')
    def test_original_inspector_history_and_bookends_share_owner_fourfold_allowance(self):
        deadlines=[]
        def command(args,deadline,**kwargs):
            deadlines.append(deadline)
            return self.command(args,deadline,**kwargs)
        with patch.object(R.time,'monotonic',return_value=1000), \
             patch.object(R,'inspector_command',side_effect=command), \
             patch.object(R,'inspector_probe',side_effect=[
                 {'state':'open','endpointSha256':self.digest},
                 {'state':'owned','endpointSha256':self.digest,'native':self.native}]) as probe:
            value=R.remote(self.request)
        self.assertEqual(value['status'],'owned')
        self.assertEqual(deadlines,[1072,1072])
        self.assertEqual([call.args[1] for call in probe.call_args_list],[1072,1072])
        for observer in (R.inspector_identity,R.inspector_health):
            self.assertEqual([call.args[0] for call in observer.call_args_list],[1072,1072])

    def test_only_original_inspector_transport_receives_120_seconds(self):
        value,_=self.run_probe([{'state':'closed','endpointSha256':None}])
        event=self.root/'event.json'
        event.write_text(json.dumps({'action':'audit-production-integrity',
            'client_payload':{'release_recovery_observation':self.request}}))
        def execute(args,**kwargs):
            if args[0]=='ssh-keygen':return types.SimpleNamespace(returncode=0)
            self.assertEqual(args[0],'ssh')
            self.assertEqual(kwargs['timeout'],120)
            self.assertIn('StrictHostKeyChecking=yes',args)
            return types.SimpleNamespace(returncode=0,stdout=json.dumps(value).encode())
        environment={'GITHUB_EVENT_NAME':'repository_dispatch','GITHUB_EVENT_PATH':str(event),
            'HETZNER_HOST':'configured.example','HETZNER_SSH_PRIVATE_KEY':'opaque-test-key',
            'HETZNER_HOST_KEY':'opaque-test-pin','RUNNER_TEMP':str(self.root)}
        old=Path.cwd()
        try:
            os.chdir(self.root)
            with patch.dict(os.environ,environment),patch.object(R.subprocess,'run',execute), \
                 patch.object(R.sys,'argv',['reader']):R.main()
            exported=(self.root/'artifacts/release-recovery-observation/observation.json').read_text()
            self.assertEqual(json.loads(exported)['status'],'closed')
            self.assertNotIn('opaque-test',exported)
            self.assertEqual(list(self.root.glob('release-recovery-read-*')),[])
        finally:os.chdir(old)
        workflow=(ROOT/'.github/workflows/production-integrity-audit.yml').read_text()
        job=workflow.split('\n  scoped_release_recovery:',1)[1].split('\n  scoped_operator_hold_image:',1)[0]
        self.assertIn('timeout-minutes: 4',job)
    def test_foreign_endpoint_never_attaches(self):
        v,p=self.run_probe([{'state':'open','endpointSha256':'e'*64}]);self.assertEqual(v['status'],'foreign');self.assertEqual(p.call_count,1)
    def test_foreign_client_never_exports_memory(self):
        v,_=self.run_probe([{'state':'open','endpointSha256':self.digest},{'state':'foreign','endpointSha256':self.digest}]);self.assertEqual(v['reason'],'established_inspector_client');self.assertIsNone(v['nativeMemory'])
    def test_missing_log_is_unproved_and_never_attaches(self):
        with patch.object(R,'inspector_endpoint',side_effect=ValueError('missing')):
            v,p=self.run_probe([{'state':'open','endpointSha256':self.digest}])
        self.assertEqual(v['status'],'unproved');self.assertEqual(v['reason'],'historical_endpoint_unavailable');self.assertEqual(p.call_count,1)
    def test_missing_intent_is_refused_not_empty(self):
        self.path.unlink()
        with self.assertRaises(R.ScopedRefusal) as caught:R.remote(self.request)
        self.assertEqual((caught.exception.phase,caught.exception.code),('inspector','intent_unavailable'))
    def test_intent_candidate_control_and_original_identity_mismatch_refuse(self):
        for key,value in [('runId','1-1'),('source','a'*40),('controlSha','e'*40),('retryAllowed',True),('hostPid',True),('at',float('nan'))]:
            original=dict(self.intent);self.intent[key]=value;self.write_intent()
            with self.subTest(key=key),self.assertRaises(ValueError):R.remote(self.request)
            self.intent=original
        self.write_intent()
    def test_changed_identity_rejects_even_closed_result(self):
        with patch.object(R,'inspector_identity',side_effect=[self.identity,{**self.identity,'hostPid':'5678'}]),self.assertRaises(ValueError):
            self.run_probe([{'state':'closed','endpointSha256':None}])
    def test_permissions_and_symlink_intent_refused(self):
        self.path.chmod(0o644)
        with self.assertRaises(ValueError):R.remote(self.request)
        self.path.unlink();self.path.symlink_to(self.d/'other')
        with self.assertRaises(R.ScopedRefusal):R.remote(self.request)
    def test_historical_exact_line_ambiguous_foreign_oversize_and_time(self):
        line=('2026-10-29T20:55:01Z Debugger listening on '+self.url+'\n').encode()
        self.assertEqual(R.inspector_endpoint(line,self.intent['at']),self.digest)
        for raw in [b'',line+line,line.replace(b'127.0.0.1',b'evil.local'),b'x'*65537,line.replace(b'20:55:01',b'20:56:01')]:
            with self.subTest(raw=raw[:40]),self.assertRaises(ValueError):R.inspector_endpoint(raw,self.intent['at'])
    def test_missing_nonfinite_wrong_pid_and_overflow_memory_refuse(self):
        for key,value in [('pid',2),('pid',True),('availableProcessBytes',None),('usedHeapBytes',float('inf')),('availableHeapBytes',-1),('usedHeapBytes',9007199254740991)]:
            with self.subTest(key=key,value=value),self.assertRaises(ValueError):R.inspector_memory({**self.native,key:value})
    def test_predicate_boundary_is_exact_32MiB_8x_but_not_readiness(self):
        n={**self.native,'availableHeapBytes':133554432,'availableProcessBytes':833554432}
        self.assertTrue(R.inspector_memory(n)['predicateSatisfied'])
        for key in ['availableHeapBytes','availableProcessBytes']:
            self.assertFalse(R.inspector_memory({**n,key:n[key]-1})['predicateSatisfied'])
    def test_scalar_forgery_extra_fields_and_unknown_as_owned_refused(self):
        v,_=self.run_probe([{'state':'closed','endpointSha256':None}])
        for change in [{'nativeMemory':self.native},{'status':'owned'},{'endpointSha256':self.digest},{'raw':'private'},{'readiness':'ready'},{'originalSourceSha':None},{'reason':'evidence_unavailable'}]:
            with self.subTest(change=change),self.assertRaises(ValueError):R.validate_reply({**v,**change},self.request)
    def test_bounded_native_child_deadline_and_oversize(self):
        with self.assertRaises(ValueError):R.inspector_command(['python3','-c','print("x"*1000)'],R.time.monotonic()+2,limit=100)
        with self.assertRaises(ValueError):R.inspector_command(['python3','-c','import time;time.sleep(1)'],R.time.monotonic()+.02)
    def test_probe_closed_unknown_and_native_payload_bound(self):
        for row in [{'state':'closed','endpointSha256':'a'*64},{'state':'open','endpointSha256':None},{'state':'whatever','endpointSha256':None},{'state':'owned','endpointSha256':'a'*64,'native':{},'raw':'private'}]:
            with patch.object(R,'inspector_command',return_value=json.dumps(row).encode()),self.subTest(row=row),self.assertRaises(ValueError):R.inspector_probe('c'*64,123)


    def test_inspector_known_boundaries_roundtrip_remote_refusal_without_private_text(self):
        # Exercise the actual remote selection and final refusal validator;
        # only maintained literal boundary messages may acquire typed codes.
        known = {message: code for message, (phase, code) in R.REFUSALS.items()
                 if phase == 'inspector'}
        self.assertEqual(len(known), 27)
        for message, code in known.items():
            with self.subTest(code=code), patch.object(R, 'inspector_remote', side_effect=ValueError(message)):
                with self.assertRaises(ValueError) as caught:
                    R.remote(self.request)
                exported = R.refusal(self.request, caught.exception)
                validated = R.validate_refusal(exported, self.request)
                self.assertEqual((validated.phase, validated.code), ('inspector', code))
                self.assertNotIn(message, json.dumps(exported))
                self.assertEqual(set(exported), {'schema','readOnly','runKey','releaseSha','mode','phase','code'})
        with patch.object(R, 'inspector_remote', side_effect=ValueError('/private/raw stderr secret')):
            with self.assertRaises(ValueError) as caught:
                R.remote(self.request)
            exported = R.refusal(self.request, caught.exception)
            self.assertEqual(R.validate_refusal(exported,self.request).code, 'evidence_refused')
            self.assertNotIn('secret', json.dumps(exported))

    def test_literal_command_stages_roundtrip_without_exporting_arguments(self):
        for stage in R.INSPECTOR_COMMAND_STAGES:
            for message, code in R.INSPECTOR_COMMAND_ERRORS.items():
                with self.subTest(stage=stage, code=code), patch.object(R, '_inspector_command', side_effect=ValueError(message)):
                    with patch.object(R, 'inspector_remote', side_effect=lambda *args: R.inspector_command(['private command secret'],123,stage=stage)):
                        with self.assertRaises(R.ScopedRefusal) as caught:
                            R.remote(self.request)
                    exported = R.refusal(self.request,caught.exception)
                    answer = R.validate_refusal(exported,self.request)
                    self.assertEqual((answer.phase,answer.code),('inspector_'+stage,code))
                    self.assertNotIn('private',json.dumps(exported))
        with patch.object(R,'_inspector_command') as child, self.assertRaises(ValueError):
            R.inspector_command(['secret'],123,stage='unreviewed_private')
        child.assert_not_called()

    def test_native_child_idle_poll_is_not_the_absolute_deadline(self):
        # A real child stays silent past the old three-second polling slice.
        started = R.time.monotonic()
        raw = R.inspector_command([R.sys.executable, '-c',
            'import time;time.sleep(3.1);print("bounded reply")'], started + 6)
        self.assertEqual(raw, b'bounded reply\n')
        self.assertGreaterEqual(R.time.monotonic() - started, 3.1)
        self.assertLess(R.time.monotonic() - started, 6)

    def test_native_command_refusals_roundtrip_deadline_size_and_nonzero(self):
        for code, command, seconds, limit in [
            ('command_deadline', 'import time;time.sleep(2)', .05, 100),
            ('command_size', 'print("x"*1000)', 2, 100),
            ('command_nonzero', 'import sys;sys.stderr.write("private secret");sys.exit(7)', 2, 100),
        ]:
            with self.subTest(code=code), self.assertRaises(ValueError) as caught:
                R.inspector_command([R.sys.executable, '-c', command], R.time.monotonic()+seconds, limit=limit)
            exported = R.refusal(self.request, caught.exception)
            self.assertEqual(R.validate_refusal(exported,self.request).code, code)
            self.assertNotIn('private',json.dumps(exported))

    def test_actual_inspector_observer_child_isolates_inherited_options_in_both_phases(self):
        import socket
        node=os.environ.get('RELEASE_RECOVERY_TEST_NODE','node')
        for expected in [None,self.digest]:
            with patch.object(R,'inspector_command',return_value=b'{"state":"closed","endpointSha256":null}') as command:
                result=R.inspector_probe(self.identity['container'],123,expected)
            self.assertEqual(result,{'state':'closed','endpointSha256':None})
            self.assertEqual(command.call_args.args[0],['docker','exec','-i','-e','NODE_OPTIONS=',
                self.identity['container'],'node','--no-inspect','--input-type=module','-',
                'read' if expected else 'probe',expected or ''])
            self.assertEqual(command.call_args.args[1],123)
            self.assertEqual(command.call_args.kwargs,
                {'input_bytes':R.INSPECTOR_NODE.encode(),'limit':16384,'stage':'probe'})
        with socket.socket() as closed:
            closed.bind(('127.0.0.1',0));port=closed.getsockname()[1]
        source=R.INSPECTOR_NODE.replace('9229',str(port)).encode()
        inherited={**os.environ,'NODE_OPTIONS':'--inspect=127.0.0.1:'+str(port)}
        before=subprocess.run([node,'--input-type=module','-','probe',''],input=source,
            capture_output=True,env=inherited,timeout=5)
        self.assertEqual(before.returncode,0,before.stderr)
        self.assertIn(b'Debugger listening',before.stderr)
        self.assertEqual(json.loads(before.stdout)['state'],'open')
        after=subprocess.run([node,'--no-inspect','--input-type=module','-','probe',''],input=source,
            capture_output=True,env={**inherited,'NODE_OPTIONS':''},timeout=5)
        self.assertEqual(after.returncode,0,after.stderr)
        self.assertNotIn(b'Debugger listening',after.stderr)
        self.assertEqual(json.loads(after.stdout),{'state':'closed','endpointSha256':None})

    def test_actual_native_scalar_read_and_proxy_environment_independence(self):
        # Actual native inspector evaluation in an isolated child. Linux PID 1
        # binding is separately pinned in the maintained transport; this local
        # process deliberately is not a production container or target.
        import re
        expression = re.search(r'const evaluate="(.*)";', R.INSPECTOR_NODE)[1]
        script = "import inspector from 'node:inspector';const s=new inspector.Session();s.connect();s.post('Runtime.evaluate'," + json.dumps({'expression':expression,'returnByValue':True,'timeout':500}) + ",(e,r)=>{if(e||r.exceptionDetails)process.exitCode=1;else console.log(JSON.stringify(r.result.value));s.disconnect()});"
        node = os.environ.get('RELEASE_RECOVERY_TEST_NODE', 'node')
        reply = R.subprocess.run([node,'--input-type=module','-e',script],capture_output=True,timeout=5,
            env={**os.environ,'HTTP_PROXY':'http://invalid.example:1','HTTPS_PROXY':'http://invalid.example:1','ALL_PROXY':'http://invalid.example:1'})
        self.assertEqual(reply.returncode,0,reply.stderr)
        value=json.loads(reply.stdout);self.assertGreater(value['pid'],0)
        self.assertTrue(all(type(v) is int and v>0 for v in value.values()))
        self.assertIn("agent:false,timeout:1000",R.INSPECTOR_NODE)
        self.assertNotIn('fetch(',R.INSPECTOR_NODE)
        self.assertIn("socket.close()",R.INSPECTOR_NODE)
        self.assertNotIn('node:inspector',R.INSPECTOR_NODE.split('finally{')[0])
        self.assertIn("if(connections()!==0)",R.INSPECTOR_NODE)
        self.assertIn("if(connections()!==1)",R.INSPECTOR_NODE)
        self.assertIn("Buffer.byteLength(event.data)>4096",R.INSPECTOR_NODE)
        self.assertIn("setTimeout(()=>reject(Error('deadline')),1500)",R.INSPECTOR_NODE)
        self.assertIn("if(await target()!==url||connections()!==1)",R.INSPECTOR_NODE)


    def test_actual_bounded_http_and_websocket_scalar_transport(self):
        # Real inspector HTTP/WS in our own tiny child; fixture substitutes the
        # ephemeral port/PID and Linux socket-table seam only. No live target.
        import re
        node=os.environ.get('RELEASE_RECOVERY_TEST_NODE', 'node')
        target=R.subprocess.Popen([node,'--input-type=module','-e',
            "import inspector from 'node:inspector';import readline from 'node:readline';console.log(JSON.stringify({ready:'fixture-ready',closed:inspector.url()===undefined}));readline.createInterface({input:process.stdin}).once('line',line=>{if(line!=='open')process.exit(2);inspector.open(0,'127.0.0.1');console.log(JSON.stringify({url:inspector.url(),pid:process.pid}));});"],
            stdin=R.subprocess.PIPE,stdout=R.subprocess.PIPE,stderr=R.subprocess.PIPE)
        def fixture_line(seconds):
            deadline=R.time.monotonic()+seconds
            out=bytearray();err=bytearray()
            with R.selectors.DefaultSelector() as selector:
                selector.register(target.stdout,R.selectors.EVENT_READ,'out')
                selector.register(target.stderr,R.selectors.EVENT_READ,'err')
                while R.time.monotonic()<deadline:
                    events=selector.select(max(0,deadline-R.time.monotonic()))
                    for key,_ in events:
                        chunk=os.read(key.fileobj.fileno(),4096)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        selected=out if key.data=='out' else err
                        selected.extend(chunk)
                        self.assertLessEqual(len(selected),4096,'isolated fixture output bound')
                        if b'\n' in out:
                            line,extra=out.split(b'\n',1)
                            self.assertFalse(extra,'unexpected fixture output')
                            return json.loads(line)
                    if not selector.get_map():break
            self.fail('isolated fixture deadline/exit: '+str(target.poll())+' stderr='+err.decode(errors='replace'))
        try:
            self.assertEqual(fixture_line(5),{'ready':'fixture-ready','closed':True})
            target.stdin.write(b'open\n');target.stdin.flush()
            selected=fixture_line(2)
            port=int(selected['url'].split(':')[2].split('/')[0])
            source=R.INSPECTOR_NODE.replace(':9229',':'+str(port)).replace('v?.pid!==1','v?.pid!=='+str(selected['pid']))
            source=re.sub(r'const connections=\(\)=>\{.*?\n\};', 'let nativeConnectionReads=0;const connections=()=>Math.min(nativeConnectionReads++,1);',source,flags=re.S)
            digest=R.hashlib.sha256(selected['url'].encode()).hexdigest()
            reply=R.subprocess.run([node,'--no-inspect','--experimental-websocket','--input-type=module','-','read',digest],input=source.encode(),capture_output=True,timeout=5,
                env={**os.environ,'NODE_OPTIONS':'','HTTP_PROXY':'http://invalid.example:1','ALL_PROXY':'http://invalid.example:1'})
            self.assertEqual(reply.returncode,0,reply.stderr)
            value=json.loads(reply.stdout)
            self.assertEqual(value['state'],'owned');self.assertEqual(value['native']['pid'],selected['pid'])
            self.assertEqual(value['endpointSha256'],digest)
            self.assertGreater(value['native']['usedHeapBytes'],0)
            self.assertIsNone(target.poll(),'reader must not stop its target')
        finally:
            target.kill();target.wait(timeout=2);target.stdin.close();target.stdout.close();target.stderr.close()


    def retired(self):
        for suffix in ['.request','.intent']:(self.d/(REQUEST['runKey']+suffix)).unlink()
        directory=self.root/'engine-release-results';directory.mkdir()
        self.receipt=directory/(REQUEST['runKey']+'.json')
        self.failed={'schema':1,'runId':REQUEST['runKey'],'result':'failed','sha':REQUEST['releaseSha'],
            'controlSha':self.intent['controlSha'],'invocationId':'f'*32,'transactionExitStatus':1,
            'recoveredDesiredSha':R.EED,'recoveredDesiredImageId':self.identity['image'],'completedAt':int(self.intent['at'])+30}
        self.write_failed()
    def write_failed(self):
        self.receipt.write_text(json.dumps(self.failed));self.receipt.chmod(0o600)
    def test_retired_failure_preserves_original_closed_and_owned_read(self):
        self.retired()
        v,_=self.run_probe([{'state':'closed','endpointSha256':None}]);self.assertEqual(v['status'],'closed')
        v,_=self.run_probe([{'state':'open','endpointSha256':self.digest},{'state':'owned','endpointSha256':self.digest,'native':self.native}]);self.assertEqual(v['status'],'owned')
        self.assertNotIn('invocationId',json.dumps(v));self.assertNotIn('transactionExitStatus',json.dumps(v))
    def test_retired_missing_receipt_refuses_before_any_probe(self):
        self.retired();self.receipt.unlink()
        with patch.object(R,'inspector_probe') as probe,self.assertRaises(R.ScopedRefusal):R.remote(self.request)
        probe.assert_not_called()
    def test_retired_wrong_control_target_and_desired_refuse(self):
        self.retired()
        for key,value in [('controlSha','e'*40),('sha','e'*40),('runId','1-1'),('recoveredDesiredSha','e'*40),('result','sealed')]:
            original=dict(self.failed);self.failed[key]=value;self.write_failed()
            with patch.object(R,'inspector_probe') as probe,self.subTest(key=key),self.assertRaises(R.ScopedRefusal):R.remote(self.request)
            probe.assert_not_called();self.failed=original
    def test_retired_wrong_image_and_failure_metadata_refuse(self):
        self.retired()
        for key,value in [('recoveredDesiredImageId','sha256:'+'e'*64),('schema',True),('transactionExitStatus',0),('transactionExitStatus',True),('invocationId','bad'),('completedAt',self.intent['at']-1),('completedAt',4102444800),('raw','private')]:
            original=dict(self.failed);self.failed[key]=value;self.write_failed()
            with patch.object(R,'inspector_probe') as probe,self.subTest(key=key),self.assertRaises(R.ScopedRefusal):R.remote(self.request)
            probe.assert_not_called();self.failed=original
    def test_partial_request_records_never_fall_back_to_valid_failure(self):
        self.retired()
        for suffix in ['.request','.intent']:
            path=self.d/(REQUEST['runKey']+suffix);path.write_text('private invalid retained record');path.chmod(0o600)
            with patch.object(R,'inspector_probe') as probe,self.subTest(suffix=suffix),self.assertRaises(R.ScopedRefusal):R.remote(self.request)
            probe.assert_not_called();path.unlink()
    def test_changed_retired_receipt_invalidates_closed_observation(self):
        self.retired()
        def change(*args):
            self.failed['invocationId']='e'*32;self.write_failed()
            return {'state':'closed','endpointSha256':None}
        with patch.object(R,'inspector_command',side_effect=self.command),patch.object(R,'inspector_probe',side_effect=change),self.assertRaises(R.ScopedRefusal) as caught:R.remote(self.request)
        self.assertEqual(caught.exception.code,'identity_changed')
    def test_retired_receipt_permissions_symlinks_and_oversize_refuse(self):
        self.retired();self.receipt.chmod(0o644)
        with self.assertRaises(R.ScopedRefusal):R.remote(self.request)
        self.write_failed();self.receipt.write_text('x'*65537)
        with self.assertRaises(R.ScopedRefusal):R.remote(self.request)
        self.receipt.unlink();self.receipt.symlink_to(self.path)
        with self.assertRaises(R.ScopedRefusal):R.remote(self.request)




class PendingTcpTests(unittest.TestCase):
    def setUp(self):
        self.identity={'container':'c'*64,'image':'sha256:'+'d'*64,'running':'true',
            'startedAt':'2026-10-30T01:00:00.000Z','hostPid':'123','restarts':'0'}
        self.health={'source':'a'*40,'instance':'1-12345678'}

    def test_native_tcp_closed_and_listening_send_no_payload(self):
        import socket
        import threading
        node=os.environ.get('RELEASE_RECOVERY_TEST_NODE','node')
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0));port=listener.getsockname()[1]
        source=R.TCP_PRESENCE_NODE.replace('9229',str(port))
        reply=subprocess.run([node,'--input-type=module','-'],input=source.encode(),capture_output=True,timeout=5)
        self.assertEqual(reply.returncode,0,reply.stderr)
        self.assertEqual(json.loads(reply.stdout),{'state':'closed','code':'connection_refused'})
        received=[]
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0));listener.listen();listener.settimeout(3)
            port=listener.getsockname()[1]
            def accept():
                conn,_=listener.accept()
                with conn:
                    conn.settimeout(2);received.append(conn.recv(1))
            thread=threading.Thread(target=accept);thread.start()
            source=R.TCP_PRESENCE_NODE.replace('9229',str(port))
            reply=subprocess.run([node,'--input-type=module','-'],input=source.encode(),capture_output=True,timeout=5)
            thread.join(timeout=3)
            self.assertFalse(thread.is_alive())
        self.assertEqual(reply.returncode,0,reply.stderr)
        self.assertEqual(json.loads(reply.stdout),{'state':'listening','code':'connection_established'})
        self.assertEqual(received,[b''])
        for forbidden in ['node:inspector','Runtime.evaluate','WebSocket','node:http','socket.write','process.kill']:
            self.assertNotIn(forbidden,R.TCP_PRESENCE_NODE)

    def test_native_tcp_child_options_cannot_create_its_own_listener_or_load_preloads(self):
        import socket
        import threading
        node=os.environ.get('RELEASE_RECOVERY_TEST_NODE','node')
        with socket.socket() as closed:
            closed.bind(('127.0.0.1',0));port=closed.getsockname()[1]
        source=R.TCP_PRESENCE_NODE.replace('9229',str(port)).encode()
        inherited={**os.environ,'NODE_OPTIONS':'--inspect=127.0.0.1:'+str(port)}
        # Demonstrate the actual inherited-options counterexample in isolation.
        before=subprocess.run([node,'--input-type=module','-'],input=source,
            capture_output=True,env=inherited,timeout=5)
        self.assertEqual(before.returncode,0,before.stderr)
        self.assertIn(b'Debugger listening',before.stderr)
        self.assertEqual(json.loads(before.stdout)['state'],'listening')
        isolated={**inherited,'NODE_OPTIONS':''}
        after=subprocess.run([node,'--no-inspect','--input-type=module','-'],input=source,
            capture_output=True,env=isolated,timeout=5)
        self.assertEqual(after.returncode,0,after.stderr)
        self.assertNotIn(b'Debugger listening',after.stderr)
        self.assertEqual(json.loads(after.stdout),{'state':'closed','code':'connection_refused'})
        self.assertEqual(inherited['NODE_OPTIONS'],'--inspect=127.0.0.1:'+str(port))
        with tempfile.TemporaryDirectory(prefix='tcp-preload-',dir=ROOT.parent) as temp:
            marker=Path(temp)/'preload-ran';preload=Path(temp)/'preload.cjs'
            preload.write_text("require('node:fs').writeFileSync("+json.dumps(str(marker))+",'fixture');")
            inherited={**os.environ,'NODE_OPTIONS':'--require='+str(preload)}
            before=subprocess.run([node,'--input-type=module','-'],input=source,
                capture_output=True,env=inherited,timeout=5)
            self.assertEqual(before.returncode,0,before.stderr)
            self.assertEqual(marker.read_text(),'fixture');marker.unlink()
            after=subprocess.run([node,'--no-inspect','--input-type=module','-'],input=source,
                capture_output=True,env={**inherited,'NODE_OPTIONS':''},timeout=5)
            self.assertEqual(after.returncode,0,after.stderr)
            self.assertFalse(marker.exists(),'probe must not execute inherited preloads')
        # Clearing child options must still see a genuine, separate listener.
        received=[]
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0));listener.listen();listener.settimeout(3)
            port=listener.getsockname()[1]
            def accept():
                conn,_=listener.accept()
                with conn:conn.settimeout(2);received.append(conn.recv(1))
            thread=threading.Thread(target=accept);thread.start()
            after=subprocess.run([node,'--no-inspect','--input-type=module','-'],
                input=R.TCP_PRESENCE_NODE.replace('9229',str(port)).encode(),
                capture_output=True,env={**os.environ,'NODE_OPTIONS':''},timeout=5)
            thread.join(timeout=3);self.assertFalse(thread.is_alive())
        self.assertEqual(after.returncode,0,after.stderr)
        self.assertNotIn(b'Debugger listening',after.stderr)
        self.assertEqual(json.loads(after.stdout),{'state':'listening','code':'connection_established'})
        self.assertEqual(received,[b''])

    def run_bound_probe(self, probe, *, after=None, after_health=None, failure=None, owner='unknown', owner_error=None, expected_owner='unknown', include_evidence=False, expected_evidence=None):
        identity=' '.join(self.identity.values()).encode()
        health=json.dumps({'status':'ok','running':True,'releaseSha':self.health['source'],
            'version':self.health['source'][:8],'instanceId':self.health['instance']}).encode()
        rows=[identity,health,self.health['source'].encode(),json.dumps(probe).encode(),identity,health]
        if after is not None:rows[4]=' '.join(after.values()).encode()
        if after_health is not None:rows[5]=json.dumps(after_health).encode()
        if failure is not None:rows[failure[0]]=failure[1]
        with patch.object(R,'inspector_command',side_effect=rows) as native, \
                patch.object(R,'pending_socket_owner_details',return_value=(owner,kernel_evidence(owner)),side_effect=owner_error) as kernel:
            observed=R.pending_tcp_presence(include_owner_evidence=True) if include_evidence else R.pending_tcp_presence()
            answer,observed_owner=observed[:2]
            self.assertEqual(len(observed),3 if include_evidence else 2)
            if include_evidence:self.assertEqual(observed[2],expected_evidence)
        self.last_kernel_read=kernel
        self.assertEqual(observed_owner,expected_owner)
        if kernel.called:
            self.assertEqual(kernel.call_args.args,(self.identity,native.call_args_list[0].args[1]))
        self.assertNotIn(self.identity['container'],json.dumps(answer))
        self.assertNotIn('private',json.dumps(answer))
        return answer,native

    def test_kernel_role_uses_existing_tcp_deadline_and_never_survives_binding_change(self):
        probe={'state':'listening','code':'connection_established'}
        expected={'state':'listening','code':'connection_established','binding':'matched'}
        for role in ['main','other_container_process']:
            for include_evidence in [False,True]:
                answer,_=self.run_bound_probe(probe,owner=role,expected_owner=role,include_evidence=include_evidence,expected_evidence=kernel_evidence(role))
                self.assertEqual(answer,expected);self.last_kernel_read.assert_called_once()
        answer,_=self.run_bound_probe(probe,owner='main',after={**self.identity,'hostPid':'124'},include_evidence=True,expected_evidence={'stage':'not_observed','code':'tcp_unproved'})
        self.assertEqual(answer,{'state':'unknown','binding':'unproved','code':'identity_changed'})
        changed={'status':'ok','running':True,'releaseSha':self.health['source'],
            'version':self.health['source'][:8],'instanceId':'1-87654321'}
        answer,_=self.run_bound_probe(probe,owner='main',after_health=changed)
        self.assertEqual(answer['code'],'identity_changed')
        answer,_=self.run_bound_probe(probe,owner_error=PermissionError('private proc path'),include_evidence=True,expected_evidence={'stage':'snapshot','code':'unavailable'})
        self.assertEqual(answer,expected)
        answer,_=self.run_bound_probe({'state':'closed','code':'connection_refused'},owner='main',include_evidence=True,expected_evidence={'stage':'not_observed','code':'not_listening'})
        self.assertEqual(answer['state'],'closed');self.last_kernel_read.assert_not_called()

    def test_tcp_binds_current_runtime_before_and_after_without_legacy_intent(self):
        for state,code in [('closed','connection_refused'),('listening','connection_established')]:
            answer,native=self.run_bound_probe({'state':state,'code':code})
            self.assertEqual(answer,{'state':state,'code':code,'binding':'matched'})
            self.assertEqual(native.call_count,6)
            calls=native.call_args_list
            self.assertEqual(calls[3].args[0],['docker','exec','-i','-e','NODE_OPTIONS=',self.identity['container'],'node','--no-inspect','--input-type=module','-'])
            self.assertEqual(calls[3].kwargs['input_bytes'],R.TCP_PRESENCE_NODE.encode())
            shared=[call.args[1] for call in calls if call is not calls[3]]
            self.assertTrue(all(value==shared[0] for value in shared))
            self.assertLessEqual(calls[3].args[1],shared[0])
        for key,value in [('container','e'*64),('image','sha256:'+'f'*64),('hostPid','124'),('restarts','1')]:
            answer,_=self.run_bound_probe({'state':'closed','code':'connection_refused'},after={**self.identity,key:value})
            self.assertEqual(answer,{'state':'unknown','binding':'unproved','code':'identity_changed'})
        changed={'status':'ok','running':True,'releaseSha':self.health['source'],
            'version':self.health['source'][:8],'instanceId':'1-87654321'}
        answer,_=self.run_bound_probe({'state':'closed','code':'connection_refused'},after_health=changed)
        self.assertEqual(answer['code'],'identity_changed')

    def test_tcp_native_startup_failure_deadline_and_bad_health_stay_unknown(self):
        for error,code in [(ValueError('Inspector read deadline'),'command_deadline'),
                           (ValueError('Inspector read size'),'command_size'),
                           (ValueError('Inspector native unavailable'),'command_nonzero')]:
            answer,_=self.run_bound_probe({'state':'closed','code':'connection_refused'},failure=(3,error))
            self.assertEqual(answer,{'state':'unknown','binding':'unproved','code':code})
        for index,bad,code in [(0,b'private unknown','container_unproved'),
                               (1,b'{"running":true}','health_unproved'),
                               (2,b'private wrong image','image_unproved'),
                               (3,b'{"state":"closed","code":"private"}','probe_unproved')]:
            answer,_=self.run_bound_probe({'state':'closed','code':'connection_refused'},failure=(index,bad))
            self.assertEqual(answer,{'state':'unknown','binding':'unproved','code':code})

    def test_tcp_schema_rejects_false_binding_private_fields_and_future_codes(self):
        for value in [
            {'state':'closed','binding':'unproved','code':'connection_refused'},
            {'state':'unknown','binding':'matched','code':'probe_unproved'},
            {'state':'listening','binding':'matched','code':'connection_refused'},
            {'state':'unknown','binding':'unproved','code':'secret error'},
            {'state':'closed','binding':'matched','code':'connection_refused','container':'private'}]:
            with self.subTest(value=value),self.assertRaises(ValueError):R.validate_pending_tcp(value)
        for state,code in [('closed','connection_refused'),('listening','connection_established')]:
            R.validate_pending_tcp({'state':state,'binding':'matched','code':code})
        R.validate_pending_tcp({'state':'unknown','binding':'unproved','code':'not_read'})



class KernelOwnerTests(unittest.TestCase):
    def setUp(self):
        self.identity={'container':'c'*64,'hostPid':'123'}
        self.deadline=R.time.monotonic()+3
        self.snapshot={'members':('123','124'),'processes':(('123','10'),('124','20')),
            'namespace':'net:[123456]','inode':'456789','owners':('123',)}

    def test_kernel_docker_top_accepts_only_bounded_unique_pid_membership(self):
        with patch.object(R,'inspector_command',return_value=b'PID\n124\n123\n') as native:
            self.assertEqual(R._kernel_members(self.identity,self.deadline),('123','124'))
        self.assertEqual(native.call_args.args,(['docker','top','c'*64,'-eo','pid'],self.deadline))
        self.assertEqual(native.call_args.kwargs,{'limit':4096})
        for data in [b'PID COMMAND\n123 private\n',b'PID\n124\n',b'PID\n123\n123\n',
                     b'PID\n0\n123\n',b'PID\n123\n-2\n',b'PID\n123\n124 extra\n',
                     ('PID\n'+'\n'.join(str(i) for i in range(1,258))).encode()]:
            with self.subTest(data=data[:30]),patch.object(R,'inspector_command',return_value=data),self.assertRaises(ValueError):
                R._kernel_members(self.identity,self.deadline)

    def test_kernel_native_file_bound_symlink_and_expired_deadline(self):
        with tempfile.TemporaryDirectory(prefix='kernel-owner-file-',dir=ROOT.parent) as temp:
            path=Path(temp)/'fixed';path.write_bytes(b'12345678')
            self.assertEqual(R._kernel_read(path,8,self.deadline),b'12345678')
            path.write_bytes(b'123456789')
            with self.assertRaises(ValueError):R._kernel_read(path,8,self.deadline)
            link=Path(temp)/'linked';link.symlink_to(path)
            with self.assertRaises(OSError):R._kernel_read(link,8,self.deadline)
            with patch.object(R.os,'open') as opened,self.assertRaises(ValueError):
                R._kernel_read(path,8,R.time.monotonic()-1)
            opened.assert_not_called()

    def test_kernel_stat_starttime_handles_private_comm_without_export(self):
        record=('123 (private ) comm (name)) S '+' '.join(['0']*18+['98765']+['0']*30)).encode()
        with patch.object(R,'_kernel_read',return_value=record) as read:
            self.assertEqual(R._kernel_pid_stat('123',self.deadline),'98765')
        self.assertEqual(read.call_args.args,(R.KERNEL_PROC_ROOT/'123'/'stat',4096,self.deadline))
        # Linux emits opaque comm bytes; only the numeric suffix is ASCII.
        for comm in [b'n\xc3\xb8de',b'private \xff ) name (']:
            record=b'123 ('+comm+b') S '+b' '.join([b'0']*18+[b'98765']+[b'0']*30)
            with self.subTest(comm=comm),patch.object(R,'_kernel_read',return_value=record):
                self.assertEqual(R._kernel_pid_stat('123',self.deadline),'98765')
        for pid in ['../123','0','123/private','-1']:
            with self.subTest(pid=pid),patch.object(R,'_kernel_read') as read,self.assertRaises(ValueError):
                R._kernel_pid_stat(pid,self.deadline)
            read.assert_not_called()
        for record in [b'124 (private) S '+b'0 '*18+b'98765',b'123 (private) S 0',
                       b'123 (private) S '+b'0 '*18+b'private']:
            with patch.object(R,'_kernel_read',return_value=record),self.assertRaises(ValueError):
                R._kernel_pid_stat('123',self.deadline)

    @staticmethod
    def socket_table(*rows):
        return ('sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode\n'+''.join(
            '0: 0100007F:%04X 00000000:0000 %s 00000000:00000000 00:00000000 00000000 1000 0 %s\n'%row
            for row in rows)).encode()

    def test_kernel_listener_is_fixed_port_listen_only_and_exclusive_inode(self):
        empty=self.socket_table()
        with patch.object(R,'_kernel_read',side_effect=[self.socket_table((9228,'0A','7'),(9229,'01','8'),(9229,'0A','9')),empty]) as read:
            self.assertEqual(R._kernel_listeners('123',self.deadline),'9')
        self.assertEqual([call.args[0] for call in read.call_args_list],
            [R.KERNEL_PROC_ROOT/'123'/'net'/'tcp',R.KERNEL_PROC_ROOT/'123'/'net'/'tcp6'])
        for first,second in [(empty,empty),
            (self.socket_table((9229,'0A','9'),(9229,'0A','10')),empty),
            (self.socket_table((9229,'0A','9')),self.socket_table((9229,'0A','10'))),
            (self.socket_table((9229,'0A','0')),empty),
            (b'private malformed',empty),
            (self.socket_table(*[(9229,'0A',str(i)) for i in range(1,11)]),empty)]:
            with patch.object(R,'_kernel_read',side_effect=[first,second]),self.assertRaises(ValueError):
                R._kernel_listeners('123',self.deadline)

    def test_kernel_two_snapshots_bind_owner_and_refuse_race_permission_or_deadline(self):
        with patch.object(R.sys,'platform','linux'):
            for owners,expected in [(('123',),'main'),(('124',),'other_container_process')]:
                snapshot={**self.snapshot,'owners':owners}
                with patch.object(R,'_socket_owner_snapshot',return_value=snapshot) as read:
                    result,evidence=R.pending_socket_owner_details(self.identity,self.deadline)
                self.assertEqual(result,expected);self.assertEqual(evidence,kernel_evidence(expected));self.assertEqual(read.call_count,2)
                self.assertNotIn('123',json.dumps(result));self.assertNotIn('private',json.dumps(result))
            for changed in [{'members':('123','125')},{'processes':(('123','11'),('124','20'))},
                            {'namespace':'net:[999]'},{'inode':'456790'},{'owners':('124',)}]:
                with self.subTest(changed=changed),patch.object(R,'_socket_owner_snapshot',side_effect=[self.snapshot,{**self.snapshot,**changed}]):
                    self.assertEqual(R.pending_socket_owner_details(self.identity,self.deadline),('unknown',{'stage':'snapshot','code':'changed'}))
            for error,code in [(PermissionError('private path'),'permission_denied'),(FileNotFoundError('private process'),'changed'),(ValueError('private overflow'),'unproved'),
                          (subprocess.TimeoutExpired(['private'],1),'deadline')]:
                with patch.object(R,'_socket_owner_snapshot',side_effect=error):
                    self.assertEqual(R.pending_socket_owner_details(self.identity,self.deadline),('unknown',{'stage':'snapshot','code':code}))
            with patch.object(R,'_socket_owner_snapshot',return_value=self.snapshot):
                self.assertEqual(R.pending_socket_owner_details(self.identity,R.time.monotonic()-1),('unknown',{'stage':'snapshot','code':'deadline'}))
        with patch.object(R.sys,'platform','darwin'),patch.object(R,'_socket_owner_snapshot') as read:
            self.assertEqual(R.pending_socket_owner_details(self.identity,self.deadline),('unknown',{'stage':'identity','code':'unsupported'}))
        read.assert_not_called()
        with patch.object(R.sys,'platform','linux'),patch.object(R,'_socket_owner_snapshot') as read:
            self.assertEqual(R.pending_socket_owner_details({},self.deadline),('unknown',{'stage':'identity','code':'unproved'}))
        read.assert_not_called()
        with patch.object(R,'pending_socket_owner_details',return_value=('main',kernel_evidence('main'))):
            self.assertEqual(R.pending_socket_owner(self.identity,self.deadline),'main')

    def test_kernel_wire_role_requires_matched_listening_and_never_accepts_private_fields(self):
        listening={'state':'listening','binding':'matched','code':'connection_established'}
        for role in ['main','other_container_process','unknown']:R.validate_pending_owner(role,listening)
        for role in ['123',{'pid':123},True,None,'foreign/private']:
            with self.subTest(role=role),self.assertRaises(ValueError):R.validate_pending_owner(role,listening)
        for tcp in [{'state':'closed','binding':'matched','code':'connection_refused'},
                    {'state':'unknown','binding':'unproved','code':'probe_unproved'}]:
            R.validate_pending_owner('unknown',tcp)
            for role in ['main','other_container_process']:
                with self.assertRaises(ValueError):R.validate_pending_owner(role,tcp)
        for owner in ['main','other_container_process']:
            self.assertEqual(R.validate_kernel_owner_evidence(kernel_evidence(owner),owner),kernel_evidence(owner))
        for stage in ['identity','members','process_stat','namespace','listeners','descriptors','recheck_process','recheck_members','recheck_listeners','snapshot']:
            evidence={'stage':stage,'code':'unproved'}
            self.assertEqual(R.validate_kernel_owner_evidence(evidence,'unknown'),evidence)
        unread={'stage':'not_observed','code':'not_read'}
        self.assertEqual(R.validate_kernel_owner_evidence(unread,'unknown',allow_not_observed=True),unread)
        for value,owner in [(None,'unknown'),({},'unknown'),({'stage':'private','code':'unproved'},'unknown'),
                ({'stage':'snapshot','code':'private'},'unknown'),({'stage':'snapshot','code':'unproved','pid':123},'unknown'),
                ({'stage':True,'code':'unproved'},'unknown'),(kernel_evidence('main'),'unknown'),
                (kernel_evidence(),'main'),(unread,'unknown'),({'stage':'snapshot','code':'not_read'},'unknown')]:
            with self.subTest(value=value,owner=owner),self.assertRaises(ValueError):
                R.validate_kernel_owner_evidence(value,owner)
        self.assertEqual(R.PENDING_SCHEMA,'existing-release-pending-observation/v7')

    def test_kernel_snapshot_bounds_shared_unmapped_descriptors_and_process_races(self):
        # Native Linux components below exercise /proc; these finite adversarial
        # records qualify refusal branches without touching this host's processes.
        def run(*,fd_targets=('socket:[456789]',),names=('3',),stats=('10','20','10','20'),
                members=(('123','124'),('123','124')),listeners=('456789','456789'),networks=('net:[123456]','net:[123456]'),end_networks=None,other_targets=(),budget=None,details=False):
            entries=[types.SimpleNamespace(name=name,path='/private/'+name) for name in names]
            with patch.object(R,'_kernel_members',side_effect=members), \
                    patch.object(R,'_kernel_pid_stat',side_effect=stats), \
                    patch.object(R,'_kernel_listeners',side_effect=listeners), \
                    patch.object(R.os,'readlink',side_effect=[*networks,*fd_targets,*other_targets,*(end_networks or networks)]), \
                    patch.object(R.os,'scandir',side_effect=[contextlib.nullcontext(iter(entries)),contextlib.nullcontext(iter([types.SimpleNamespace(name=str(i+8),path='/private/other'+str(i)) for i in range(len(other_targets))]))]):
                if details:
                    with patch.object(R.sys,'platform','linux'):
                        return R.pending_socket_owner_details(self.identity,self.deadline)
                return R._socket_owner_snapshot(self.identity,self.deadline,budget)
        self.assertEqual(run()['owners'],('123',))
        shared_budget={'fds':16383}
        self.assertEqual(run(budget=shared_budget)['owners'],('123',))
        self.assertEqual(shared_budget['fds'],16384)
        with self.assertRaises(ValueError):run(budget=shared_budget)
        for kwargs in [dict(fd_targets=('socket:[999]',)),dict(names=('private',)),
                       dict(fd_targets=(PermissionError('private'),)),
                       dict(stats=('10','20','11','20')),dict(members=(('123','124'),('123',))),
                       dict(listeners=('456789','999')),dict(networks=('net:[123456]','net:[999]')),
                       dict(end_networks=('net:[123456]','net:[999]')),dict(other_targets=('socket:[456789]',))]:
            with self.subTest(kwargs=str(kwargs)),self.assertRaises((OSError,ValueError)):
                run(**kwargs)
        reasons=[
            (dict(members=(PermissionError('private'),)),'members','permission_denied'),
            (dict(members=(ValueError('Inspector native unavailable'),)),'members','command_failed'),
            (dict(members=(ValueError('Inspector read deadline'),)),'members','deadline'),
            (dict(members=(ValueError('Inspector read size'),)),'members','bound'),
            (dict(stats=(UnicodeDecodeError('ascii',b'\xff',0,1,'private'),)),'process_stat','invalid_encoding'),
            (dict(networks=(PermissionError('private'),)),'namespace','permission_denied'),
            (dict(listeners=(ValueError('Kernel owner file bound'),)),'listeners','bound'),
            (dict(fd_targets=(FileNotFoundError('private'),)),'descriptors','changed'),
            (dict(fd_targets=('x'*4097,)),'descriptors','bound'),
            (dict(fd_targets=('socket:[999]',)),'descriptors','ambiguous'),
            (dict(stats=('10','20','11','20')),'recheck_process','changed'),
            (dict(end_networks=('net:[123456]','net:[999]')),'recheck_process','changed'),
            (dict(members=(('123','124'),('123',))),'recheck_members','changed'),
            (dict(listeners=('456789','999')),'recheck_listeners','changed'),
            (dict(other_targets=('socket:[456789]',)),'descriptors','ambiguous')]
        for kwargs,stage,code in reasons:
            with self.subTest(stage=stage,code=code):
                result=run(**kwargs,details=True)
                self.assertEqual(result,('unknown',{'stage':stage,'code':code}))
                self.assertNotIn('private',json.dumps(result))
        entries=(types.SimpleNamespace(name=str(i),path='/private/'+str(i)) for i in range(16385))
        with patch.object(R,'_kernel_members',return_value=('123',)), \
                patch.object(R,'_kernel_pid_stat',return_value='10'), \
                patch.object(R,'_kernel_listeners',return_value='456789'), \
                patch.object(R.os,'readlink',side_effect=lambda path:'net:[123456]' if str(path).endswith('/ns/net') else '/private/ignored'), \
                patch.object(R.os,'scandir',return_value=contextlib.nullcontext(entries)),self.assertRaises(ValueError):
            R._socket_owner_snapshot(self.identity,self.deadline)


@unittest.skipUnless(R.sys.platform=='linux','actual Linux proc/socket qualification required; unavailable on Mac')
class LinuxKernelOwnerTests(unittest.TestCase):
    # Owned fork fixtures only. The Docker-top boundary supplies exactly the
    # fixture members; socket tables, stat, namespaces and descriptor links are
    # read from the real Linux kernel by the maintained implementation.
    FIXTURE=r"""
import ctypes,json,os,signal,socket,sys
role=sys.argv[1]
opaque_comm=len(sys.argv)>2 and sys.argv[2]=='opaque'
srv=None;child=None;control=None;ack=None;port=None;guard=None
def listen_v4():
 # A port free on 127.0.0.1 can still be LISTENING on ::1 (another process,
 # another test). The reader then sees two listeners for one port and rightly
 # answers "listener ambiguous", which read as a random 'unknown' role. Hold
 # the IPv6 side of the same port with a bound, never-listening v6-only socket
 # for the fixture's whole life, so the only listener on the port is ours.
 for _ in range(64):
  s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',0));p=s.getsockname()[1]
  g=socket.socket(socket.AF_INET6,socket.SOCK_STREAM);g.setsockopt(socket.IPPROTO_IPV6,socket.IPV6_V6ONLY,1)
  try:g.bind(('::',p))
  except OSError:
   g.close();s.close();continue
  s.listen();return s,g,p
 raise RuntimeError('no port was free on both address families')
try:
 if role in ('main','shared'):
  srv,guard,port=listen_v4()
 if role in ('other','shared'):
  read,write=os.pipe();ready_read,ready_write=os.pipe();child=os.fork()
  if child==0:
   os.close(write);os.close(ready_read)
   saved_name=None;prctl=None
   try:
    if opaque_comm:
     prctl=ctypes.CDLL(None,use_errno=True).prctl
     prctl.argtypes=[ctypes.c_int,ctypes.c_void_p,ctypes.c_ulong,ctypes.c_ulong,ctypes.c_ulong]
     prctl.restype=ctypes.c_int
     previous=ctypes.create_string_buffer(16)
     if prctl(16,previous,0,0,0)!=0:raise RuntimeError('owned fixture comm read unavailable')
     saved_name=previous
     own_name=ctypes.create_string_buffer(b'own-\xc3\xb8-\xff')
     if prctl(15,own_name,0,0,0)!=0:raise RuntimeError('owned fixture comm change unavailable')
    if role=='other':
     srv,guard,port=listen_v4()
    os.write(ready_write,(str(port)+'\n').encode());os.close(ready_write)
    while True:
     command=os.read(read,1)
     if command in (b'',b'q'):break
     if command==b'c':
      srv.close();srv=None
      os.write(1,b'{"childClosed":true}\n')
   finally:
    # Only this owned child changes its comm, and restores it before exit.
    if saved_name is not None and prctl(15,saved_name,0,0,0)!=0:
     raise RuntimeError('owned fixture comm restore unavailable')
   os._exit(0)
  os.close(read);os.close(ready_write);control=write
  raw=b''
  while not raw.endswith(b'\n'):raw+=os.read(ready_read,32)
  os.close(ready_read);port=int(raw)
 print(json.dumps({'main':os.getpid(),'child':child,'port':port}),flush=True)
 for line in sys.stdin:
  if line.strip()=='quit':break
  if line.strip() in ('close','replace'):
   if child:raise RuntimeError('commands are main fixture only')
   if srv:srv.close();srv=None
   if line.strip()=='replace':
    srv=socket.socket();srv.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);srv.bind(('127.0.0.1',port));srv.listen()
   print(json.dumps({'replaced':True} if srv else {'closed':True}),flush=True)
finally:
 if child:
  os.write(control,b'q');os.close(control);os.waitpid(child,0)
 if srv:srv.close()
 if guard:guard.close()
"""

    @contextlib.contextmanager
    def fixture(self,role,opaque_comm=False):
        import signal
        child=subprocess.Popen([R.sys.executable,'-u','-c',self.FIXTURE,role,'opaque' if opaque_comm else 'plain'],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        def line():
            deadline=R.time.monotonic()+5;data=bytearray()
            with R.selectors.DefaultSelector() as selector:
                selector.register(child.stdout,R.selectors.EVENT_READ)
                while R.time.monotonic()<deadline:
                    if not selector.select(max(0,deadline-R.time.monotonic())):break
                    part=os.read(child.stdout.fileno(),4096)
                    if not part:break
                    data.extend(part);self.assertLessEqual(len(data),4096)
                    if b'\n' in data:
                        raw,extra=data.split(b'\n',1);self.assertFalse(extra)
                        return json.loads(raw)
            self.fail('owned Linux fixture readiness deadline; exit='+str(child.poll()))
        try:
            ready=line();main=str(ready['main']);members=tuple(str(pid) for pid in [ready['main'],ready['child']] if pid)
            identity={'container':'c'*64,'hostPid':main}
            with patch.object(R,'_kernel_members',return_value=tuple(sorted(members,key=int))), \
                    patch.object(R,'KERNEL_INSPECTOR_PORT',ready['port']):
                yield identity,child,line
        finally:
            if child.poll() is None:
                child.stdin.write(b'quit\n');child.stdin.flush()
                try:child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    # Fault cleanup may only kill this isolated fixture group.
                    os.killpg(child.pid,signal.SIGKILL);child.wait(timeout=2)
            child.stdin.close();child.stdout.close();child.stderr.close()

    def test_real_linux_serving_wrapper_uses_actual_proc_socket_role(self):
        # Docker/health are explicit metadata seams; actual owned process,
        # socket, proc stat/ns/net/FD joins and two snapshots stay native.
        with self.fixture('main') as (owned,_,__):
            identity={**owned,'image':'sha256:'+'d'*64,'running':'true',
                'startedAt':'2026-10-30T01:00:00.000Z','restarts':'0'}
            request={'mode':'current_serving_inspector_role','releaseSha':R.EED,'instanceId':'1-12345678'}
            with patch.object(R,'inspector_identity',return_value=identity), \
                    patch.object(R,'pending_tcp_health',return_value={'source':R.EED,'instance':request['instanceId']}), \
                    patch.object(R,'inspector_command',return_value=(R.EED+'\n').encode()), \
                    patch.object(R,'pending_tcp_presence',side_effect=AssertionError('TCP forbidden')):
                answer=R.remote(request)
            self.assertEqual(answer['inspectorOwner'],'main')
            self.assertEqual(R.validate_reply(answer,request),answer)
            self.assertEqual(set(answer), {'schema','readOnly','mode','releaseSha',
                'instanceId','inspectorOwner','inspectorOwnerEvidence','limitation'})
            self.assertNotIn('hostPid',answer)
            self.assertNotIn('container',answer)

    def test_real_linux_main_and_child_listener_roles(self):
        for fixture,expected,opaque in [('main','main',False),
                                       ('other','other_container_process',False),
                                       ('other','other_container_process',True)]:
            with self.subTest(role=fixture,opaque_comm=opaque),self.fixture(fixture,opaque) as (identity,_,__):
                role,evidence=R.pending_socket_owner_details(identity,R.time.monotonic()+3)
                # The evidence names the stage and reason, never a pid, so a
                # failure says why the reader refused.
                self.assertEqual(role,expected,json.dumps(evidence))
                self.assertEqual(evidence,{'stage':'complete','code':'exclusive'})
                self.assertNotIn(identity['hostPid'],json.dumps((role,evidence)))
                self.assertNotIn('own-',json.dumps((role,evidence)))

    def test_real_linux_shared_parent_child_descriptor_is_unknown(self):
        with self.fixture('shared') as (identity,_,__):
            self.assertEqual(R.pending_socket_owner(identity,R.time.monotonic()+3),'unknown')

    def test_real_linux_disappearing_and_replaced_listener_between_snapshots_is_unknown(self):
        for command,ack in [(b'close\n',{'closed':True}),(b'replace\n',{'replaced':True})]:
            with self.subTest(command=command),self.fixture('main') as (identity,child,line):
                original=R._socket_owner_snapshot
                calls=0
                def snapshot(*args):
                    nonlocal calls
                    calls+=1;value=original(*args)
                    if calls==1:
                        child.stdin.write(command);child.stdin.flush()
                        self.assertEqual(line(),ack)
                    return value
                with patch.object(R,'_socket_owner_snapshot',side_effect=snapshot):
                    self.assertEqual(R.pending_socket_owner(identity,R.time.monotonic()+3),'unknown')
                self.assertEqual(calls,2)



class MainRetirementRecordTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='retirement-files-', dir=ROOT.parent)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.requests = self.root / 'engine-release-requests'; self.requests.mkdir()
        self.results = self.root / 'engine-release-results'; self.results.mkdir()
        self.request = dict(REQUEST, mode='main_inspector_retirement')
        self.control = 'b' * 40
        self.rows = [REQUEST['releaseSha'], 'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/' + REQUEST['runKey'].split('-')[0],
                     'fixture private actor', '/usr/local/lib/club-arena/engine-control-generations/' + self.control,
                     self.control, '1793389999']
        self.proposal = {'schema':'main-inspector-retirement/v1',
            'endpoint':'ws://127.0.0.1:9229/12345678-1234-1234-1234-123456789abc',
            'binding':{'schema':'main-inspector-socket-binding/v1','pid':1,'startTicks':'123',
                'namespace':'net:[44]','listener':{'family':'tcp','local':'0100007F:240D','inode':'555'}}}
        self.claim = {'schema':'main-inspector-retirement-claim/v1','runId':REQUEST['runKey'],
            'invocationId':'c'*32,'controlSha':self.control,'requestDeadline':1793389999,
            'target':REQUEST['releaseSha'],'requestSha256':R.hashlib.sha256(('\n'.join(self.rows)+'\n').encode()).hexdigest(),
            'nativeUnit':{'InvocationID':'c'*32,'ActiveState':'activating','SubState':'start'},
            'source':R.EED,'instance':'1-a474c9ca','containerIdentity':'d'*64+' '+R.RETIREMENT_IMAGE+' true 2026-10-30T13:38:28.940Z 12345',
            'proposal':self.proposal,'proposalSha256':R.hashlib.sha256(json.dumps(self.proposal,separators=(',',':')).encode()).hexdigest(),
            'deadlineMs':1793389900000,'retryAllowed':False}
        self.outcome = dict.fromkeys(R.RETIREMENT_PREDICATES,True)
        self.outcome.update(stage='complete',reason='native_close_observed',retryAllowed=False)
        self.failed = {'schema':1,'runId':REQUEST['runKey'],'result':'failed','sha':REQUEST['releaseSha'],
            'controlSha':self.control,'invocationId':'c'*32,'transactionExitStatus':1,
            'recoveredDesiredSha':R.EED,'recoveredDesiredImageId':R.RETIREMENT_IMAGE,'completedAt':1793389910}
        self.patch = patch.object(R,'STATE_ROOT',self.root);self.patch.start();self.addCleanup(self.patch.stop)
        # Actual filesystem IO remains native; only root UID metadata is mapped
        # for unprivileged Mac/hosted test users. Production always requires UID0.
        self.fstat = os.fstat
        def owned(fd):
            value = list(self.fstat(fd));value[4] = 0
            return os.stat_result(value)
        self.owner = patch.object(R.os,'fstat',side_effect=owned);self.owner.start();self.addCleanup(self.owner.stop)
        for name in ['pending_remote','inspector_remote','serving_role_remote','pending_tcp_presence',
                     'pending_socket_owner_details','inspector_command','pending_unit','pending_journal']:
            p = patch.object(R,name,side_effect=AssertionError('pure file mode cannot call '+name));p.start();self.addCleanup(p.stop)

    def write(self, name, value, result=False):
        path = (self.results if result else self.requests) / (REQUEST['runKey']+name)
        path.write_text(value if isinstance(value,str) else json.dumps(value));path.chmod(0o600)
        return path

    def bind(self, terminal=True):
        if terminal:self.write('.json',self.failed,True)
        else:
            for suffix in ('.request','.intent'):self.write(suffix,'\n'.join(self.rows)+'\n')

    def records(self):
        self.write('.main-inspector-retirement-intent',self.claim)
        self.write('.main-inspector-retirement-receipt',{'claim':self.claim,'outcome':self.outcome,'observedAt':1793389901.5})

    def read(self):
        value=R.remote(self.request)
        self.assertEqual(R.validate_reply(value,self.request),value)
        return value

    def test_mode_admits_only_exact_run_source_and_closed_selector(self):
        self.assertEqual(R.selection(self.request),self.request)
        for bad in [dict(self.request,path='/etc/passwd'),dict(self.request,instanceId='1-a474c9ca'),
                    dict(self.request,runKey='../run'),dict(self.request,releaseSha='x'*40),
                    {'mode':'main_inspector_retirement'}]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):R.selection(bad)

    def test_terminal_binding_distinguishes_actual_absence_without_action_authority(self):
        self.bind();value=self.read()
        self.assertEqual(value['status'],'both_absent_at_read')
        self.assertEqual(value['intentPresence'],'absent_at_read')
        self.assertEqual(value['bindingKind'],'terminal_failure')
        self.assertFalse(value['positiveReceipt']);self.assertFalse(value['retryAllowed'])
        self.assertIsNone(value['claimIdentity'])

    def test_native_actual_files_bind_success_and_drop_every_private_identity(self):
        for terminal in (True,False):
            with self.subTest(terminal=terminal):
                self.bind(terminal);self.records();value=self.read()
                self.assertTrue(value['positiveReceipt']);self.assertTrue(value['receiptMatchesClaim'])
                self.assertEqual(value['status'],'bound_positive_historical_receipt')
                self.assertEqual(value['claimIdentity']['proposalSha256'],self.claim['proposalSha256'])
                for secret in [self.proposal['endpoint'],'fixture private actor','/usr/local/',self.claim['containerIdentity'],'12345','net:[44]']:
                    self.assertNotIn(secret,json.dumps(value))
                for path in self.requests.iterdir():path.unlink()
        self.proposal['binding']['listener'].update(family='tcp6',local='00000000000000000000000001000000:240D')
        self.claim['proposalSha256']=R.hashlib.sha256(json.dumps(self.proposal,separators=(',',':')).encode()).hexdigest()
        self.bind();self.records();self.assertTrue(self.read()['positiveReceipt'])

    def test_partial_negative_and_mismatched_receipts_stay_unknown(self):
        self.bind();intent=self.write('.main-inspector-retirement-intent',self.claim)
        value=self.read();self.assertEqual(value['status'],'unknown');self.assertIsNotNone(value['claimIdentity'])
        self.outcome['ok']=False;self.records();value=self.read()
        self.assertEqual(value['status'],'unknown');self.assertFalse(value['positiveReceipt'])
        self.assertFalse(value['outcomePredicates']['ok'])
        wrong=dict(self.claim,controlSha='e'*40)
        self.write('.main-inspector-retirement-receipt',{'claim':wrong,'outcome':self.outcome,'observedAt':1793389901})
        self.assertFalse(self.read()['receiptMatchesClaim'])
        intent.unlink();self.assertEqual(self.read()['status'],'unknown')

    def test_binding_is_required_even_when_both_retirement_files_are_absent(self):
        self.assertEqual(self.read()['status'],'unknown')
        self.bind();bad=dict(self.failed,invocationId='not-an-invocation')
        self.write('.json',bad,True);self.assertEqual(self.read()['status'],'unknown')
        self.write('.request','\n'.join(self.rows)+'\n')
        self.assertIsNone(self.read()['bindingKind'])

    def test_unsafe_file_metadata_json_bounds_and_symlinks_are_not_absence(self):
        self.bind();path=self.write('.main-inspector-retirement-intent',self.claim)
        path.chmod(0o644);self.assertEqual(self.read()['intentPresence'],'unknown')
        path.chmod(0o600);path.write_text('x'*32769);self.assertEqual(self.read()['intentPresence'],'unknown')
        path.unlink();path.symlink_to(self.results/(REQUEST['runKey']+'.json'))
        self.assertEqual(self.read()['intentPresence'],'unknown')
        path.unlink();self.write('.main-inspector-retirement-intent','{broken')
        self.assertEqual(self.read()['status'],'unknown')
        self.owner.stop()
        # On unprivileged test users actual UID is rejected; no root impersonation.
        if os.geteuid()!=0:self.assertEqual(self.read()['intentPresence'],'unknown')
        self.owner.start()
        self.records()
        loads=R.json.loads
        changed=False
        def change_after_snapshot(raw,*args,**kwargs):
            nonlocal changed
            if not changed and isinstance(raw,bytes) and b'main-inspector-retirement-claim/v1' in raw:
                changed=True
                self.write('.main-inspector-retirement-intent',dict(self.claim,instance='1-87654321'))
            return loads(raw,*args,**kwargs)
        with patch.object(R.json,'loads',side_effect=change_after_snapshot):value=self.read()
        self.assertTrue(changed);self.assertEqual(value['status'],'unknown')
        self.assertIsNone(value['claimIdentity']);self.assertIsNone(value['bindingKind'])
        self.assertEqual(value['intentPresence'],'unknown')

    def test_exact_terminal_and_claim_identity_mismatch_never_export_claim(self):
        self.bind();self.records()
        for field,bad in [('runId','999-1'),('target','e'*40),('controlSha','e'*40),
                          ('invocationId','e'*32),('source','e'*40),('proposalSha256','0'*64),
                          ('containerIdentity','private invalid identity')]:
            claim=dict(self.claim,**{field:bad});self.write('.main-inspector-retirement-intent',claim)
            with self.subTest(field=field):self.assertIsNone(self.read()['claimIdentity'])
        self.write('.main-inspector-retirement-intent',self.claim)
        self.write('.json',dict(self.failed,sha='e'*40),True)
        self.assertEqual(self.read()['status'],'unknown')
        self.write('.json',self.failed,True)
        for observed in ['private time',float('nan'),float('inf'),self.claim['requestDeadline']+1,self.failed['completedAt']+1]:
            self.write('.main-inspector-retirement-receipt',{'claim':self.claim,'outcome':self.outcome,'observedAt':observed})
            with self.subTest(observed=observed):self.assertFalse(self.read()['positiveReceipt'])
        # Integer terminal timestamps represent a whole recorded second.
        self.write('.main-inspector-retirement-receipt',{'claim':self.claim,'outcome':self.outcome,'observedAt':self.failed['completedAt']+0.5})
        self.assertTrue(self.read()['positiveReceipt'])
        (self.results/(REQUEST['runKey']+'.json')).unlink()
        self.bind(False);self.records();bad=dict(self.claim,requestDeadline=self.claim['requestDeadline']-1)
        self.write('.main-inspector-retirement-intent',bad)
        self.assertIsNone(self.read()['claimIdentity'])

    def test_export_validator_rejects_authority_extra_fields_and_fabricated_positive(self):
        self.bind();value=self.read()
        for bad in [dict(value,retryAllowed=True),dict(value,endpoint=self.proposal['endpoint']),
                    dict(value,positiveReceipt=True),dict(value,status='bound_positive_historical_receipt'),
                    dict(value,claimIdentity={'raw':self.claim})]:
            with self.subTest(bad=bad),self.assertRaises((ValueError,TypeError)):R.validate_reply(bad,self.request)

    def test_remote_serialization_is_bounded_and_strictly_pure_file(self):
        self.bind();self.records()
        # Existing --remote transport calls this same dispatcher and encoder;
        # roundtrip its actual bytes through the normal reply validator.
        output=io.StringIO()
        encoded=base64.b64encode(json.dumps(self.request).encode()).decode()
        with patch.object(R.sys,'argv',['reader','--remote',encoded]),contextlib.redirect_stdout(output):
            R.main()
        raw=output.getvalue().encode()
        self.assertLess(len(raw),4096)
        self.assertEqual(R.validate_reply(json.loads(raw),self.request)['readOnly'],True)
        self.assertNotIn(b'endpoint',raw);self.assertNotIn(b'containerIdentity"',raw)


class CancellationRecordsTests(unittest.TestCase):
    def setUp(self):
        self.request={'mode':'cancellation_records','runKey':'41177442979-1','releaseSha':'bd11ad35ca27843fd2f4910e5a8fc6a76d8c9d4e'}

    def test_absence_is_read_without_writes_or_original_request(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(R,'STATE_ROOT',Path(folder)), patch.object(R,'subprocess') as calls:
            answer=R.remote(self.request)
            self.assertTrue(all(v['status']=='absent_at_read' for v in answer['records'].values()))
            self.assertEqual(answer['bindingStatus'],'unknown'); self.assertFalse(answer['retryAllowed'])
            self.assertEqual(list(Path(folder).iterdir()),[]); calls.run.assert_not_called()

    def test_exact_durable_receipt_binds_after_original_request_cleanup(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(R,'STATE_ROOT',Path(folder)):
            directory=Path(folder)/'engine-release-cancellations'; directory.mkdir()
            bound={'mode':'cancel_expired_announcement','runKey':self.request['runKey'],'releaseSha':self.request['releaseSha'],
                   'controlSha':self.request['releaseSha'],'desiredSha':'c'*40,'instanceId':'1-1234abcd'}
            schema='expired-announcement-cancellation/empty-retry-v1'
            intent={'schema':schema,'request':bound,'private':'SECRET','container':{'id':'a'*64}}
            encode=lambda value:json.dumps(value,sort_keys=True,separators=(',',':'))+'\n'
            issued={'schema':schema,'intentHash':R.hashlib.sha256(encode(intent).encode()).hexdigest(),'stopDisposition':'not-needed-already-quiescent'}
            receipt={'schema':schema,'request':bound,'result':'cancelled-expired-announcement','servingInstanceUnchanged':True,
                     'originalTerminalEdgesRetired':True,'quiescent':True,'stopDisposition':issued['stopDisposition']}
            quiet={'schema':schema,'actualUnitStates':[{'MainPID':'0','ActiveState':'inactive'} for _ in range(3)]}
            receipt.update(actualUnitStates=quiet['actualUnitStates'],container=intent['container'])
            for name,value in [('intent',intent),('stop-issued',issued),('quiescent',quiet),('receipt',receipt)]:
                path=directory/(self.request['runKey']+'.'+name+'.json');path.write_text(encode(value));path.chmod(0o600)
            answer=R.remote(self.request)
            self.assertEqual(answer['bindingStatus'],'bound_original_records');self.assertEqual(answer['receiptResult'],'cancelled-expired-announcement')
            self.assertNotIn('SECRET',json.dumps(answer));R.validate_reply(answer,self.request)
            quiet_path=directory/(self.request['runKey']+'.quiescent.json')
            quiet_path.unlink()
            absent=R.remote(self.request);self.assertIsNone(absent['receiptResult'])
            quiet_path.write_text(encode(quiet));quiet_path.chmod(0o600)
            issued['intentHash']='0'*64
            (directory/(self.request['runKey']+'.stop-issued.json')).write_text(encode(issued))
            answer=R.remote(self.request);self.assertEqual(answer['bindingStatus'],'unknown');self.assertIsNone(answer['receiptResult'])

    def test_symlink_and_changed_records_are_unknown(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(R,'STATE_ROOT',Path(folder)):
            directory=Path(folder)/'engine-release-cancellations';directory.mkdir()
            (directory/(self.request['runKey']+'.intent.json')).symlink_to('/missing')
            answer=R.remote(self.request);self.assertEqual(answer['records']['intent']['status'],'unknown')
            with self.assertRaises(ValueError):R.validate_reply(answer|{'raw':'SECRET'},self.request)


class NativeScaleRecordsTests(unittest.TestCase):
    def setUp(self):
        self.request=dict(R.SCALE_REQUEST)
        self.serving={'container':'c'*64,'image':'sha256:'+'d'*64,'revision':R.EED,
            'startedAt':'2026-10-31T16:33:49.000Z','instanceId':'1-12e48c04'}
        self.intent={'binding':R.SCALE_BINDING,'container':R.SCALE_NAME,'runId':self.request['runKey'],'private':'SECRET'}
        self.result={'schema':'legacy-native-scale-fixture/v1','ok':True,'count':35000000,
            'queryMs':1234,'prototypeRestored':True,'private':'SECRET',
            'before':{'used':3913011648,'available':320000000,'private':'SECRET'}}
        self.receipt={'binding':R.SCALE_BINDING,'runId':self.request['runKey'],
            'candidate':{'image':R.SCALE_IMAGE,'revision':self.request['releaseSha'],
                'serverTree':R.SCALE_TREE,'buildContract':'clean-server-archive-v1'},
            'status':'refused','cleanupProved':False,'executionAcknowledged':True,
            'observedOwnedContainer':False,'elapsedMs':37000,'hostAvailableBytes':48000000000,
            'servingBefore':self.serving,'servingAfter':self.serving,
            'result':self.result,'error':'owned disposable container state unknown; SECRET',
            'private':{'capsule':'SECRET'}}
        self.absent={'status':'absent_at_read','code':'exact_container_missing','exitCode':1,
            'stderrBytes':12,'stderrSHA256':'b'*64}

    @contextlib.contextmanager
    def fixture(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)
            for suffix,value in [('intent',self.intent),('json',self.receipt),('output',self.result)]:
                file=path/(R.SCALE_KEY+'.'+suffix);file.write_text(json.dumps(value));file.chmod(0o600)
            fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY)
            try:
                with patch.object(R,'scale_serving',return_value=self.serving),patch.object(R,'scale_docker',return_value=self.absent): yield path,fd
            finally:os.close(fd)

    def test_exact_selector_and_source_derived_key(self):
        self.assertEqual(R.selection(self.request),self.request)
        self.assertEqual(R.SCALE_KEY,'41dc67789de090a39d2100b275b5127668b70573bc2b184692d9f8f15d001e17')
        for key in self.request:
            with self.assertRaises(ValueError):R.selection(self.request|{key:'other'})
        with self.assertRaises(ValueError):R.selection(self.request|{'command':'docker rm'})

    def test_bound_receipt_preserves_failed_cleanup_and_actual_result_without_private_data(self):
        with self.fixture() as (_,fd):answer=R.scale_records(self.request,fd)
        self.assertEqual(answer['bindingStatus'],'bound_original_records')
        self.assertTrue(answer['receipt']['result']['ok']);self.assertFalse(answer['receipt']['cleanupProved'])
        self.assertEqual(answer['receipt']['error']['categories'],['owned disposable container state unknown'])
        self.assertFalse(answer['retryAllowed']);self.assertNotIn('SECRET',json.dumps(answer))
        self.assertEqual(R.validate_reply(answer,self.request),answer)
        self.assertLess(len(json.dumps(answer)),8192)

    def test_wrong_run_binding_candidate_or_intent_refuses_result(self):
        mutations=[(self.intent,'runId','other'),(self.intent,'container','other'),
            (self.receipt,'binding',{}),(self.receipt,'candidate',{}),(self.receipt,'runId','other')]
        for record,key,value in mutations:
            old=record[key];record[key]=value
            with self.fixture() as (_,fd):answer=R.scale_records(self.request,fd)
            self.assertEqual(answer['bindingStatus'],'unknown');self.assertIsNone(answer['receipt'])
            record[key]=old

    def test_absent_intent_never_certifies_cleanup_or_retry(self):
        with self.fixture() as (path,fd):
            (path/(R.SCALE_KEY+'.intent')).unlink();answer=R.scale_records(self.request,fd)
        self.assertEqual(answer['bindingStatus'],'unknown');self.assertIsNone(answer['receipt']);self.assertFalse(answer['retryAllowed'])

    def test_no_follow_fifo_permissions_and_oversize(self):
        with self.fixture() as (path,fd):
            file=path/(R.SCALE_KEY+'.json');file.unlink();file.symlink_to(path/(R.SCALE_KEY+'.intent'))
            self.assertEqual(R.scale_snapshot(fd)['json'][0],'unknown');file.unlink();os.mkfifo(file)
            self.assertEqual(R.scale_snapshot(fd)['json'][0],'unknown');file.unlink();file.write_bytes(b'x'*131073)
            self.assertEqual(R.scale_snapshot(fd)['json'][0],'unknown');file.write_text('{}');file.chmod(0o666)
            self.assertEqual(R.scale_snapshot(fd)['json'][0],'unknown')

    def test_duplicate_json_and_non_json_output_do_not_leak(self):
        with self.fixture() as (path,fd):
            (path/(R.SCALE_KEY+'.output')).write_text('SECRET traceback')
            answer=R.scale_records(self.request,fd);self.assertEqual(answer['output']['format'],'non_json_or_unqualified')
            self.assertNotIn('SECRET',json.dumps(answer));(path/(R.SCALE_KEY+'.json')).write_text('{"status":1,"status":2}')
            self.assertEqual(R.scale_records(self.request,fd)['bindingStatus'],'unknown')

    def test_changed_files_container_or_production_tuple_remain_unknown(self):
        with self.fixture() as (_,fd):
            before=R.scale_snapshot(fd);after=dict(before);after['output']=('unknown',None,None)
            for helper,values in [('scale_snapshot',[before,after]),('scale_docker',[self.absent,{'status':'unknown','code':'metadata_unbound'}]),('scale_serving',[self.serving,self.serving|{'instanceId':'1-11ea1175'}])]:
                with patch.object(R,helper,side_effect=values):answer=R.scale_records(self.request,fd)
                self.assertEqual(answer['bindingStatus'],'changed_or_deadline');self.assertIsNone(answer['receipt'])

    def test_selected_docker_missing_daemon_permission_and_unknown_stderr(self):
        rows=[('Error: No such object: '+R.SCALE_NAME,'exact_container_missing','absent_at_read'),
            ('Cannot connect to the Docker daemon','daemon_unavailable','unknown'),
            ('permission denied SECRET','permission_denied','unknown'),('SECRET','unclassified_nonzero','unknown')]
        for stderr,code,status in rows:
            with patch.object(R,'_inspector_command',return_value=subprocess.CompletedProcess([],1,b'',stderr.encode())) as call:
                answer=R.scale_docker(R.time.monotonic()+5)
            self.assertEqual(answer['code'],code);self.assertEqual(answer['status'],status);self.assertNotIn('SECRET',json.dumps(answer))
            args=call.call_args.args[0];self.assertEqual(args[:4],['docker','inspect','--type','container']);self.assertEqual(args[-1],R.SCALE_NAME)
            self.assertNotIn('Env',' '.join(args));self.assertNotIn('exec',args)

    def test_selected_docker_exact_metadata_and_binding(self):
        values=['a'*64,R.SCALE_IMAGE,'exited',False,0,False,38654705664,38654705664,1000000000,32,True,'none',R.SCALE_KEY]
        with patch.object(R,'_inspector_command',return_value=subprocess.CompletedProcess([],0,' '.join(map(json.dumps,values)).encode(),b'')):
            answer=R.scale_docker(R.time.monotonic()+5)
        self.assertEqual(answer['status'],'bound_container_at_read');self.assertEqual(answer['memoryBytes'],38654705664)
        values[-1]='other'
        with patch.object(R,'_inspector_command',return_value=subprocess.CompletedProcess([],0,' '.join(map(json.dumps,values)).encode(),b'')):
            self.assertEqual(R.scale_docker(R.time.monotonic()+5)['code'],'metadata_unbound')

    def test_every_export_branch_refuses_unknown_fields_and_private_values(self):
        with self.fixture() as (_,fd):answer=R.scale_records(self.request,fd)
        for key in ('receipt','output','container'):
            changed=json.loads(json.dumps(answer));changed[key]['capsule']='SECRET'
            with self.assertRaises(ValueError):R.validate_reply(changed,self.request)
        for key,value in [('state','SECRET'),('code','SECRET')]:
            changed=json.loads(json.dumps(answer));changed['container'][key]=value
            with self.assertRaises(ValueError):R.validate_reply(changed,self.request)
        changed=json.loads(json.dumps(answer));changed['receipt']['result']['private']='SECRET'
        with self.assertRaises(ValueError):R.validate_reply(changed,self.request)

    def test_bounded_native_returncode_stderr_and_size_preserve_old_fail_closed_behavior(self):
        args=[R.sys.executable,'-c','import sys;sys.stderr.write("fixture");sys.exit(7)']
        reply=R._inspector_command(args,R.time.monotonic()+2,limit=256,return_result=True)
        self.assertEqual(reply.returncode,7);self.assertEqual(reply.stderr,b'fixture')
        with self.assertRaises(ValueError):R._inspector_command(args,R.time.monotonic()+2,limit=256)
        with self.assertRaises(ValueError):
            R._inspector_command([R.sys.executable,'-c','print("x"*4096)'],R.time.monotonic()+2,limit=256,return_result=True)
        with self.assertRaises(ValueError):R._inspector_command(args,R.time.monotonic()-1,return_result=True)

    def test_absent_directory_and_expired_shared_read_never_grant_authority(self):
        with patch.object(R,'scale_serving',return_value=self.serving),patch.object(R,'scale_docker',return_value=self.absent):
            answer=R.scale_records(self.request,None)
        self.assertTrue(all(row['status']=='absent_at_read' for row in answer['records'].values()))
        self.assertEqual(answer['bindingStatus'],'unknown');self.assertFalse(answer['retryAllowed'])
        with self.fixture() as (_,fd),patch.object(R.time,'monotonic',side_effect=[10,19]):
            answer=R.scale_records(self.request,fd)
        self.assertEqual(answer['bindingStatus'],'changed_or_deadline');self.assertIsNone(answer['receipt'])

    def test_current_scale_identity_accepts_200_or_degraded503_only_without_business_export(self):
        identity={'container':self.serving['container'],'image':self.serving['image'],
            'startedAt':self.serving['startedAt'],'hostPid':'123','restarts':'0','running':'true'}
        payload={'running':True,'releaseSha':R.EED,'version':R.EED[:8],
            'instanceId':self.serving['instanceId'],'business':{'capsule':'SECRET'}}
        for status in (b'200',b'503',b'404',b'500'):
            with patch.object(R,'inspector_identity',return_value=identity),patch.object(R,'inspector_health',side_effect=AssertionError('old200onlyhelper')), \
                 patch.object(R,'_inspector_command',side_effect=[json.dumps(payload).encode()+b'\n'+status,(R.EED+'\n').encode()]) as read:
                answer=R.scale_serving(R.time.monotonic()+3)
            if status in (b'200',b'503'):
                self.assertEqual(answer,self.serving);self.assertNotIn('SECRET',json.dumps(answer))
                self.assertNotIn('--fail',read.call_args_list[0].args[0])
            else:self.assertIsNone(answer)
        for field,value in [('running',False),('releaseSha','a'*40),('version','wrong'),('instanceId','wrong')]:
            with patch.object(R,'inspector_identity',return_value=identity),patch.object(R,'_inspector_command',return_value=json.dumps(payload|{field:value}).encode()+b'\n503'):
                self.assertIsNone(R.scale_serving(R.time.monotonic()+3))

    def test_native_mode_routes_without_sealed_or_inspector_requirements(self):
        with self.fixture() as (_,fd):answer=R.scale_records(self.request,fd)
        with patch.object(R,'scale_remote',return_value=answer) as read,patch.object(R.os,'open',side_effect=AssertionError('other files')):
            self.assertEqual(R.remote(self.request),answer)
        read.assert_called_once_with(self.request)


class NativeCheckpointIntentTests(unittest.TestCase):
    def native_intent(self):
        q={'runKey':'41233374402-1','releaseSha':'b1f2a037f70d2361dbe1775f8599a11d9a914124'}
        root='/app/.legacy-census-checkpoint-'+q['runKey']+'/legacy-census.node'
        return {'instance':'1-11ea1175','container':'a'*64,'startedAt':'2026-10-31T18:18:56.378Z',
            'hostPid':123,'source':R.EED,'runId':q['runKey'],'controlSha':q['releaseSha'],'at':1793476511.0,
            'retryAllowed':False,'nativeCensus':{'schema':'legacy-native-census-artifact/v1','path':root,
            'manifestPath':root+'.json','binarySHA256':'b'*64,'manifestSHA256':'c'*64,'sourceSHA256':'d'*64,
            'candidateSHA':q['releaseSha'],'candidateImageId':'sha256:'+'e'*64,'candidateSourceTree':'f'*40}}

    def test_native_and_old_intents_are_exact_and_spoof_refused(self):
        q={'runKey':'41233374402-1','releaseSha':'b1f2a037f70d2361dbe1775f8599a11d9a914124'};value=self.native_intent()
        with patch.object(R,'read_json',return_value=value):self.assertEqual(R.inspector_intent(q,0),value)
        cache={**value,'nativeCensus':{**value['nativeCensus'],'prototypeCacheBytes':1048576}}
        with patch.object(R,'read_json',return_value=cache):self.assertEqual(R.inspector_intent(q,0),cache)
        for invalid in [None,True,1048575,1048577,1048576.0,'1048576']:
            broken={**value,'nativeCensus':{**value['nativeCensus'],'prototypeCacheBytes':invalid}}
            with patch.object(R,'read_json',return_value=broken),self.assertRaises(ValueError):R.inspector_intent(q,0)
        old={k:v for k,v in value.items() if k!='nativeCensus'}
        with patch.object(R,'read_json',return_value=old):self.assertEqual(R.inspector_intent(q,0),old)
        for broken in ({**value,'extra':True},{**value,'custody':[]},
                       {**value,'nativeCensus':{**value['nativeCensus'],'candidateSHA':'a'*40}}):
            with patch.object(R,'read_json',return_value=broken),self.assertRaises(ValueError):R.inspector_intent(q,0)





class ControlInventoryTests(unittest.TestCase):
    def test_actual_remote_entry_selects_inventory_without_legacy_state_read(self):
        with tempfile.TemporaryDirectory() as folder:
            parent,generation,source=self.fixture(folder)
            with patch.object(R.subprocess,'run',side_effect=self.git(source)):
                value=R._control_inventory_at(R.CONTROL_REQUEST,parent,parent/'repo')
            with patch.object(R,'control_inventory',return_value=value) as inventory,patch.object(R.os,'open',side_effect=AssertionError('legacy state must not open')):
                self.assertEqual(R.remote(R.CONTROL_REQUEST),value)
            inventory.assert_called_once_with(R.CONTROL_REQUEST)

    def test_manifest_race_before_entry_snapshot_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            parent,generation,source=self.fixture(folder)
            original_stat=R.os.stat;changed=False
            def race(path,*args,**kwargs):
                nonlocal changed
                if path=='control-sha' and kwargs.get('dir_fd') is not None and not changed:
                    changed=True
                    manifest=generation/'generation-files'
                    manifest.write_text(manifest.read_text()+'engine-up.sh\n')
                return original_stat(path,*args,**kwargs)
            with patch.object(R.subprocess,'run',side_effect=self.git(source)),patch.object(R.os,'stat',side_effect=race),self.assertRaisesRegex(ValueError,'Control inventory refused'):
                R._control_inventory_at(R.CONTROL_REQUEST,parent,parent/'repo')
            self.assertTrue(changed)

    def fixture(self, folder):
        # Resolve macOS /var -> /private/var TMPDIR symlinks so parent matches
        # _control_inventory_at's strict canonical link.resolve(strict=True) check.
        parent=Path(folder).resolve();sha='a'*40
        generation=parent/'engine-control-generations'/sha;generation.mkdir(parents=True)
        source={name:b'# exact immutable fixture\n' for name in R.CONTROL_CORE}
        for name,raw in source.items(): (generation/name).write_bytes(raw)
        (generation/'control-sha').write_text(sha+'\n')
        (generation/'generation-files').write_text('\n'.join(sorted(source))+'\n')
        (parent/'engine-control').symlink_to(generation)
        return parent,generation,source

    def git(self, source):
        def call(args, **kwargs):
            self.assertEqual(args[0],'git')
            self.assertFalse(any(k.startswith('GIT_') and k not in {'GIT_NO_REPLACE_OBJECTS','GIT_NO_LAZY_FETCH','GIT_OPTIONAL_LOCKS'} for k in kwargs['env']))
            self.assertEqual({k:kwargs['env'].get(k) for k in ['GIT_NO_REPLACE_OBJECTS','GIT_NO_LAZY_FETCH','GIT_OPTIONAL_LOCKS']},
                             {'GIT_NO_REPLACE_OBJECTS':'1','GIT_NO_LAZY_FETCH':'1','GIT_OPTIONAL_LOCKS':'0'})
            if 'merge-base' in args: return subprocess.CompletedProcess(args,0)
            name=args[-1].split(':server/scripts/')[-1]
            raw=source.get(name)
            return subprocess.CompletedProcess(args,0 if raw is not None else 1,
                stdout=(str(len(raw)).encode() if '-s' in args and raw is not None else raw or b''))
        return call

    def test_poisoned_git_routing_cannot_touch_private_sentinel(self):
        with tempfile.TemporaryDirectory() as folder:
            sentinel=Path(folder)/'sentinel';sentinel.mkdir()
            clean={k:v for k,v in os.environ.items() if not k.startswith('GIT_')}
            def git(*args):
                return subprocess.run(['git','-C',str(sentinel),*args],env=clean,check=True,capture_output=True).stdout.strip().decode()
            git('init','--quiet');(sentinel/'retained.txt').write_text('private sentinel working file')
            git('add','retained.txt');tree=git('write-tree')
            identity={**clean,'GIT_AUTHOR_NAME':'Sentinel','GIT_AUTHOR_EMAIL':'fixture@example.invalid','GIT_COMMITTER_NAME':'Sentinel','GIT_COMMITTER_EMAIL':'fixture@example.invalid'}
            sha=subprocess.run(['git','-C',str(sentinel),'commit-tree',tree,'-m','Sentinel'],env=identity,check=True,capture_output=True).stdout.strip().decode()
            git('update-ref','refs/remotes/origin/main',sha)
            config=sentinel/'private-config';config.write_text('[core]\n bare = true\n')
            poison={**clean,'GIT_DIR':str(sentinel/'.git'),'GIT_COMMON_DIR':str(sentinel/'.git'),
                    'GIT_WORK_TREE':str(sentinel),'GIT_INDEX_FILE':str(sentinel/'.git/index'),
                    'GIT_OBJECT_DIRECTORY':str(sentinel/'.git/objects'),
                    'GIT_ALTERNATE_OBJECT_DIRECTORIES':str(sentinel/'.git/objects'),
                    'GIT_CONFIG_SYSTEM':str(config),'GIT_CONFIG_GLOBAL':str(config),
                    'GIT_CONFIG_COUNT':'1','GIT_CONFIG_KEY_0':'core.bare','GIT_CONFIG_VALUE_0':'true'}
            def snapshot():
                return {str(p.relative_to(sentinel)):(p.read_bytes(),p.stat().st_mode,p.stat().st_mtime_ns)
                        for p in sentinel.rglob('*') if p.is_file()}
            before=snapshot()
            error=None
            try:
                with patch.dict(os.environ,poison,clear=True):
                    self.test_actual_git_immutable_comparison()
                    # Exercise the production fixed-repository Git calls under the same poison.
                    with tempfile.TemporaryDirectory() as generation_root:
                        parent,generation,source=self.fixture(generation_root)
                        with patch.object(R.subprocess,'run',side_effect=self.git(source)):
                            R._control_inventory_at(R.CONTROL_REQUEST,parent,parent/'repo')
            except Exception as exc: error=exc
            self.assertEqual(snapshot(),before)
            if error is not None: raise error

    def test_actual_git_immutable_comparison(self):
        with tempfile.TemporaryDirectory() as folder:
            parent,generation,source=self.fixture(folder)
            repo=parent/'repo';repo.mkdir()
            env={**{k:v for k,v in os.environ.items() if not k.startswith('GIT_')},'GIT_AUTHOR_NAME':'Native Fixture','GIT_AUTHOR_EMAIL':'fixture@example.invalid',
                 'GIT_COMMITTER_NAME':'Native Fixture','GIT_COMMITTER_EMAIL':'fixture@example.invalid'}
            def git(*args):
                return subprocess.run(['git','-C',str(repo),*args],env=env,check=True,capture_output=True).stdout.strip().decode()
            git('init','--quiet');(repo/'server/scripts').mkdir(parents=True)
            for name,raw in source.items(): (repo/'server/scripts'/name).write_bytes(raw)
            git('add','server/scripts');tree=git('write-tree');sha=git('commit-tree',tree,'-m','Isolated immutable fixture')
            git('update-ref','refs/remotes/origin/main',sha)
            target=generation.with_name(sha);generation.rename(target)
            (parent/'engine-control').unlink();(parent/'engine-control').symlink_to(target)
            (target/'control-sha').write_text(sha+'\n')
            result=R._control_inventory_at(R.CONTROL_REQUEST,parent,repo)
            self.assertTrue(all(row['sourceMatches'] for row in result['entries'] if row['name'] in source))
            (target/'engine-up.sh').write_text('changed bytes')
            result=R._control_inventory_at(R.CONTROL_REQUEST,parent,repo)
            self.assertFalse(next(row for row in result['entries'] if row['name']=='engine-up.sh')['sourceMatches'])

    def test_exact_filesystem_and_transport_binding(self):
        with tempfile.TemporaryDirectory() as folder:
            parent,generation,source=self.fixture(folder)
            with patch.object(R.subprocess,'run',side_effect=self.git(source)):
                value=R._control_inventory_at(R.CONTROL_REQUEST,parent,parent/'repo')
            self.assertTrue(value['manifestValid'] and value['entrySetMatches'] and value['allRegular'])
            self.assertTrue(value['controlShaMatches'])
            self.assertTrue(all(r['sourceMatches'] for r in value['entries'] if r['name'] in source))
            self.assertEqual(R.validate_reply(value,R.CONTROL_REQUEST),value)
            self.assertEqual(R.selection(R.CONTROL_REQUEST),R.CONTROL_REQUEST)
            for key in ['runKey','releaseSha']:
                with self.assertRaises(ValueError): R.selection({**R.CONTROL_REQUEST,key:'b'*40})
            with self.assertRaises(ValueError): R.validate_reply({**value,'contents':'forbidden'},R.CONTROL_REQUEST)

    def test_manifest_extra_missing_type_and_hash_are_distinct(self):
        for case in ['symlink-manifest','duplicate','missing-core','extra-directory','extra-symlink','missing-file','changed-bytes','mode-only']:
            with self.subTest(case=case),tempfile.TemporaryDirectory() as folder:
                parent,generation,source=self.fixture(folder)
                manifest=generation/'generation-files';selected=generation/'engine-up.sh'
                if case=='symlink-manifest':
                    manifest.unlink();manifest.symlink_to(generation/'engine-up.sh')
                if case=='duplicate': manifest.write_text(manifest.read_text()+'engine-up.sh\n')
                if case=='missing-core': manifest.write_text(manifest.read_text().replace('engine-up.sh\n',''))
                if case=='extra-directory': (generation/'__pycache__').mkdir()
                if case=='extra-symlink': (generation/'other').symlink_to(selected)
                if case=='missing-file': selected.unlink()
                if case=='changed-bytes': selected.write_text('changed')
                if case=='mode-only': selected.chmod(0o600)
                with patch.object(R.subprocess,'run',side_effect=self.git(source)):
                    value=R._control_inventory_at(R.CONTROL_REQUEST,parent,parent/'repo')
                R.validate_reply(value,R.CONTROL_REQUEST)
                if case in {'symlink-manifest','duplicate','missing-core'}: self.assertFalse(value['manifestValid'])
                if case in {'extra-directory','extra-symlink','missing-file'}: self.assertFalse(value['entrySetMatches'])
                if case in {'extra-directory','extra-symlink'}: self.assertFalse(value['allRegular'])
                if case=='changed-bytes': self.assertFalse(next(r for r in value['entries'] if r['name']=='engine-up.sh')['sourceMatches'])
                if case=='mode-only': self.assertTrue(value['entrySetMatches'] and value['allRegular'])

    def test_bounds_and_symlink_reads_refused(self):
        for case in ['oversized','too-many-entries','invalid-name']:
            with self.subTest(case=case),tempfile.TemporaryDirectory() as folder:
                parent,generation,source=self.fixture(folder)
                if case=='oversized': (generation/'engine-up.sh').write_bytes(b'x'*1048577)
                if case=='symlink-manifest':
                    manifest=generation/'generation-files';manifest.unlink();manifest.symlink_to(generation/'engine-up.sh')
                if case=='too-many-entries':
                    for i in range(65): (generation/('x'+str(i))).touch()
                if case=='invalid-name': (generation/'bad name').touch()
                with patch.object(R.subprocess,'run',side_effect=self.git(source)),self.assertRaises((ValueError,OSError)):
                    R._control_inventory_at(R.CONTROL_REQUEST,parent,parent/'repo')

class CompositionScaleRecordsTests(unittest.TestCase):
    def fixture(self, folder):
        path=Path(folder);request=dict(R.COMPOSITION_SCALE_REQUEST)
        receipt={'binding':R.COMPOSITION_SCALE_BINDING,'runId':request['runKey'],
            'candidate':{'image':R.COMPOSITION_SCALE_IMAGE,'revision':request['releaseSha'],
                'serverTree':R.COMPOSITION_SCALE_TREE,'buildContract':'clean-server-archive-v1'},
            'status':'refused','error':'Expecting value: line 1 column 1 (char 0) PRIVATE',
            'cleanupProved':True,'executionAcknowledged':True,'observedOwnedContainer':True,
            'elapsedMs':1234,'hostAvailableBytes':50*1024**3,'servingBefore':None,'servingAfter':None,
            'privatePayload':'PRIVATE'}
        receipt['result']=None
        receipt['freshRemeasurement']='none'
        receipt['attempts']=[{'attempt':1,'exitCode':0,'timedOut':False,'result':None,
            **{k:receipt[k] for k in ('error','cleanupProved','executionAcknowledged','observedOwnedContainer','elapsedMs','hostAvailableBytes')}}]
        intent={'binding':R.COMPOSITION_SCALE_BINDING,'runId':request['runKey'],
            'container':'ca-native-scale-'+R.COMPOSITION_SCALE_KEY[:32]}
        output=b'Debugger listening on ws://127.0.0.1:1/PRIVATE\nFor help, see: https://nodejs.org/en/docs/inspector\n{"ok":true,"private":"PRIVATE"}'
        for suffix,raw in [('intent',json.dumps(intent).encode()),('json',json.dumps(receipt).encode()),('output',output)]:
            file=path/(R.COMPOSITION_SCALE_KEY+'.'+suffix);file.write_bytes(raw);file.chmod(0o600)
        return request,receipt,intent,output

    def test_fixed_identity_original_key_and_sanitized_mixed_output(self):
        self.assertEqual(R.COMPOSITION_SCALE_KEY,'d5410aed0e347f20481434afa9aaa04fed701fe522f18167ebbf453b62f2bea7')
        old=dict(R.SCALE_REQUEST)
        self.assertEqual(R.selection(old),old)
        self.assertEqual(R.SCALE_KEY,'41dc67789de090a39d2100b275b5127668b70573bc2b184692d9f8f15d001e17')
        with tempfile.TemporaryDirectory() as folder:
            request,_,_,raw=self.fixture(folder);fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY)
            try: reply=R.composition_scale_records(request,fd)
            finally:os.close(fd)
        self.assertEqual(R.validate_reply(reply,request),reply)
        self.assertEqual(reply['bindingStatus'],'bound_original_records')
        self.assertEqual(reply['output']['sha256'],hashlib.sha256(raw).hexdigest())
        self.assertEqual(reply['output']['bytes'],len(raw))
        self.assertIs(reply['output']['inspectorBanner'],True)
        self.assertEqual((reply['output']['jsonStatus'],reply['output']['jsonErrorLine'],reply['output']['jsonErrorColumn']),('invalid_document',1,1))
        self.assertEqual(reply['receipt']['attempts'][0]['exitCode'],0)
        self.assertIs(reply['receipt']['attempts'][0]['timedOut'],False)
        self.assertIs(reply['receipt']['attempts'][0]['resultPresent'],False)
        self.assertEqual(reply['receipt']['freshRemeasurement'],'none')
        self.assertIs(reply['retryAllowed'],False)
        self.assertNotIn('PRIVATE',json.dumps(reply));self.assertNotIn('ws://',json.dumps(reply))
        self.assertNotIn('privatePayload',json.dumps(reply))
        for field in ('mode','runKey','releaseSha'):
            bad={**request,field:'other'}
            with self.subTest(field=field),self.assertRaises(ValueError):R.selection(bad)
        with self.assertRaises(ValueError):R.selection({**request,'image':R.COMPOSITION_SCALE_IMAGE})
        with tempfile.TemporaryDirectory() as folder:
            request,receipt,intent,_=self.fixture(folder)
            receipt['attempts'].append({**receipt['attempts'][0],'attempt':2,'exitCode':-9})
            receipt['attempts'][0]['timedOut']=True
            receipt['freshRemeasurement']='used'
            (Path(folder)/(R.COMPOSITION_SCALE_KEY+'.json')).write_text(json.dumps(receipt))
            fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY)
            try:second=R.composition_scale_records(request,fd)
            finally:os.close(fd)
            self.assertEqual(R.validate_reply(second,request),second)
            self.assertEqual(second['receipt']['freshRemeasurement'],'used')
            self.assertEqual(second['receipt']['attempts'][1]['exitCode'],-9)


    def test_unbound_duplicate_changed_and_oversized_original_records_refuse_projection(self):
        for mutation in ('wrong-run','wrong-image','wrong-controller','duplicate','oversized','symlink','changed'):
            with self.subTest(mutation=mutation),tempfile.TemporaryDirectory() as folder:
                request,receipt,intent,_=self.fixture(folder);path=Path(folder)
                if mutation=='wrong-run':intent['runId']='1-1'
                if mutation=='wrong-image':intent=copy.deepcopy(intent);intent['binding']['image']='sha256:'+'f'*64
                if mutation=='wrong-controller':intent=copy.deepcopy(intent);intent['binding']['controllerSHA256']='f'*64
                (path/(R.COMPOSITION_SCALE_KEY+'.intent')).write_text(json.dumps(intent))
                file=path/(R.COMPOSITION_SCALE_KEY+'.output')
                if mutation=='duplicate':(path/(R.COMPOSITION_SCALE_KEY+'.json')).write_text('{"status":1,"status":2}')
                if mutation=='oversized':file.write_bytes(b'x'*131073)
                if mutation=='symlink':file.unlink();file.symlink_to(path/(R.COMPOSITION_SCALE_KEY+'.intent'))
                fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY)
                try:
                    if mutation=='changed':
                        original=R.composition_scale_snapshot;count=0
                        def snapshot(selected):
                            nonlocal count
                            count+=1
                            if count==2:file.write_bytes(b'changed')
                            return original(selected)
                        with patch.object(R,'composition_scale_snapshot',side_effect=snapshot):reply=R.composition_scale_records(request,fd)
                    else:reply=R.composition_scale_records(request,fd)
                finally:os.close(fd)
                self.assertIsNone(reply['receipt']);self.assertIsNone(reply['output'])
                self.assertEqual(R.validate_reply(reply,request),reply)

    def test_transport_rejects_extra_private_fields_coercion_and_forged_binding(self):
        with tempfile.TemporaryDirectory() as folder:
            request,_,_,_=self.fixture(folder);fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY)
            try:reply=R.composition_scale_records(request,fd)
            finally:os.close(fd)
        for key,value in [('raw','PRIVATE'),('image','sha256:'+'f'*64),('bindingKey','f'*64),('retryAllowed',True)]:
            with self.subTest(key=key),self.assertRaises(ValueError):R.validate_reply({**reply,key:value},request)
        for key,value in [('inspectorBanner',1),('jsonErrorLine',True),('bytes',131073),('sha256','f'*64),('raw','PRIVATE')]:
            bad=copy.deepcopy(reply);bad['output'][key]=value
            with self.subTest(key=key),self.assertRaises(ValueError):R.validate_reply(bad,request)
        for field,value in [('attempt',2),('exitCode',True),('exitCode',256),('timedOut',0),('resultPresent',True),('raw','PRIVATE')]:
            bad=copy.deepcopy(reply);bad['receipt']['attempts'][0][field]=value
            with self.subTest(attemptField=field),self.assertRaises(ValueError):R.validate_reply(bad,request)
        for field,value in [('attempts',[]),('attempts',reply['receipt']['attempts']*3),('freshRemeasurement','available'),('freshRemeasurement','used')]:
            bad=copy.deepcopy(reply);bad['receipt'][field]=value
            with self.subTest(receiptField=field),self.assertRaises(ValueError):R.validate_reply(bad,request)
        bad=copy.deepcopy(reply);bad['receipt']['raw']='PRIVATE'
        with self.assertRaises(ValueError):R.validate_reply(bad,request)
        bad=copy.deepcopy(reply);bad['receipt']['servingBefore']={'container':'c'*64,'image':'sha256:'+'d'*64,'revision':R.EED,'startedAt':'2026-11-01T17:00:00Z','instanceId':'1-12345678','raw':'PRIVATE'}
        with self.assertRaises(ValueError):R.validate_reply(bad,request)


class IntakeCustodyTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.deadline=lambda:R.time.monotonic()+5
        self.unit={'status':'observed','properties':{'LoadState':'loaded','ActiveState':'failed','SubState':'failed','UnitFileState':'enabled','Result':'exit-code','ExecMainStatus':'1','MainPID':'0','InvocationID':'a'*32}}
        self.path_unit={'status':'observed','properties':{k:v for k,v in self.unit['properties'].items() if k not in {'MainPID','ExecMainStatus','Result'}}}
        self.patch=patch.object(R,'intake_unit',side_effect=lambda unit,deadline:self.path_unit if unit.endswith('.path') else self.unit);self.patch.start();self.addCleanup(self.patch.stop)
    def write(self, parts, raw, mode=0o600):
        p=self.root.joinpath(*parts);p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(raw);p.chmod(mode)
        if parts[0]=='control-staging': (self.root/'control-staging/41339482095-1').chmod(0o700)
        return p
    def request(self):
        raw=('\n'.join([R.INTAKE_REQUEST['releaseSha']]*2+['https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/41339482095','PUBLIC_ACTOR','1793563200'])+'\n').encode()
        p=self.write(('engine-intake-requests','41339482095-1.intent'),raw)
        os.link(p,p.with_suffix('.request'))
        return p
    def read(self):return R.validate_intake_reply(R.intake_records_at(R.INTAKE_REQUEST,self.root),R.INTAKE_REQUEST)
    def test_intake_exact_selector_refuses_any_changed_or_extra_identity(self):
        self.assertEqual(R.selection(R.INTAKE_REQUEST),R.INTAKE_REQUEST)
        for key in R.INTAKE_REQUEST:
            with self.assertRaises(ValueError):R.selection({**R.INTAKE_REQUEST,key:'wrong'})
        with self.assertRaises(ValueError):R.selection({**R.INTAKE_REQUEST,'controlSha':R.INTAKE_REQUEST['releaseSha']})
    def test_intake_native_fivefield_hardlinked_records_and_no_private_export(self):
        self.request();reply=self.read()
        self.assertEqual(reply['intakeBinding'],'matched');self.assertEqual(reply['units']['intakeService']['properties']['UnitFileState'],'enabled')
        self.assertNotIn('PUBLIC_ACTOR',json.dumps(reply));self.assertNotIn('https:',json.dumps(reply))
        self.assertEqual(reply['intakeResultContract'],'not_produced');self.assertFalse(reply['retryAllowed'])
    def test_intake_missing_is_distinct_from_unknown_symlink(self):
        self.assertEqual(self.read()['records']['request']['status'],'absent')
        p=self.request();p.unlink();p.symlink_to('/not/read')
        self.assertEqual(self.read()['records']['intent']['status'],'unknown')
    def test_intake_writable_private_record_is_unknown(self):
        p=self.request();p.chmod(0o664)
        self.assertEqual(self.read()['records']['intent']['status'],'unknown')
        self.assertEqual(self.read()['intakeBinding'],'unavailable')
    def test_intake_changed_or_conflicting_request_refused(self):
        p=self.request();p.with_suffix('.request').unlink();self.write(('engine-intake-requests','41339482095-1.request'),b'conflict')
        with self.assertRaises(ValueError):self.read()
    def test_intake_parent_symlink_or_writable_directory_not_followed(self):
        p=self.request();p.parent.chmod(0o777)
        self.assertEqual(self.read()['records']['request']['status'],'unknown')
        p.parent.chmod(0o700);p.unlink();p.with_suffix('.request').unlink();p.parent.rmdir();p.parent.symlink_to(self.root,target_is_directory=True)
        self.assertEqual(self.read()['records']['request']['status'],'unknown')
    def test_intake_stage_hashes_are_fixed_and_mismatch_not_hidden(self):
        name=next(iter(R.INTAKE_FILES));self.write(('control-staging','41339482095-1','server','scripts',name),b'changed public source',0o755)
        reply=self.read();self.assertFalse(reply['stageFiles'][name]['sourceMatches'])
        self.assertEqual(reply['stageFiles'][name]['mode'],0o755)
        p=self.root/'control-staging/41339482095-1/server/scripts'/name;p.chmod(0o664)
        with patch.object(R.os,'read',wraps=os.read) as reads:
            row=R.intake_record(self.root,('control-staging','41339482095-1','server','scripts',name),False,self.deadline())[0]
            self.assertEqual(reads.call_count,0)
        self.assertEqual(row['status'],'metadata_only');self.assertEqual(row['mode'],0o664);self.assertTrue(row['ownerQualified']);self.assertIsNone(row['sha256'])
        reply=self.read();self.assertEqual(reply['stageFiles'][name]['code'],'unsafe_mode')
        p.chmod(0o755);p.parent.chmod(0o775)
        self.assertEqual(self.read()['stageFiles'][name]['status'],'metadata_only')
        p.parent.chmod(0o755)
        # Independently retained hashes of the original 0045 Git blobs. The
        # production reader's default-depth checkout need not retain old objects.
        self.assertEqual(R.INTAKE_FILES,{
            'engine-release-intake.sh':'b78e3de906d645173a28a89db76b16b0f68c5c0e3042ffd2f0e3e5a05c333abf',
            'install-engine-intake.sh':'5476d126add86e299728488c97eb0f47c2bdeddb3b0b28d680db6535eea47f1b',
            'install-engine-supervisor.sh':'b47aaaca69f749a60e72ef983719b4d18c00b75d7c1d19958508a45930d0fa96',
            'quarantine-generated-control-cache.py':'fd35b78cd3d15c5222d7a80e0bd5c2a655c2980b2adbe0efb8aa21b3c81e77a4'})
    def test_intake_existing_floor_entry_shape_binding_and_no_creation(self):
        path=('engine-release-requests','41339482095-1.activation-entry')
        v={'schema':'engine-release-activation-floor/v3-phase1','runId':R.INTAKE_REQUEST['runKey'],'targetSha':R.INTAKE_REQUEST['releaseSha'],'controlSha':R.INTAKE_REQUEST['releaseSha'],'manifestSha256':'b'*64,'phase':'announcement'}
        self.write(path,json.dumps(v).encode());self.assertEqual(self.read()['activationEntry']['phase'],'announcement')
        v['controlSha']='f'*40;self.write(path,json.dumps(v).encode())
        with self.assertRaises(ValueError):self.read()
    def test_intake_release_result_only_existing_producer_identity(self):
        path=('engine-release-results','41339482095-1.json')
        v={'runId':R.INTAKE_REQUEST['runKey'],'sha':R.INTAKE_REQUEST['releaseSha'],'controlSha':R.INTAKE_REQUEST['releaseSha'],'schema':1,'result':'failed','invocationId':'a'*32,'transactionExitStatus':1,'completedAt':1793563200,'secret':'NEVER_EXPORT'}
        self.write(path,json.dumps(v).encode());self.assertEqual(self.read()['releaseResult'],{'result':'failed','transactionExitStatus':1});self.assertNotIn('NEVER_EXPORT',json.dumps(self.read()))
        v['runId']='1-1';self.write(path,json.dumps(v).encode())
        with self.assertRaises(ValueError):self.read()
    def test_intake_pre_post_unit_or_inode_change_refuses(self):
        self.request();original=R.intake_snapshot;calls=[]
        def changed(*args):
            answer=original(*args);calls.append(1)
            if len(calls)==1:
                p=self.root/'engine-intake-requests/41339482095-1.intent';raw=p.read_bytes();p.unlink();p.write_bytes(raw);p.chmod(0o600)
            return answer
        with patch.object(R,'intake_snapshot',side_effect=changed):
            with self.assertRaises(ValueError):self.read()
    def test_intake_export_tampering_and_unknown_units_refused(self):
        self.request();reply=self.read()
        for path,value in [('retryAllowed',True),('intakeBinding','unavailable'),('extra','PRIVATE')]:
            bad=copy.deepcopy(reply);bad[path]=value
            with self.assertRaises(ValueError):R.validate_intake_reply(bad,R.INTAKE_REQUEST)
        bad=copy.deepcopy(reply);bad['intakeBinding']='unavailable';bad['requestDeadlineEpoch']='PRIVATE'
        with self.assertRaises(ValueError):R.validate_intake_reply(bad,R.INTAKE_REQUEST)
        bad=copy.deepcopy(reply);bad['units']['intakeService']['properties']['ActiveState']='invented'
        with self.assertRaises(ValueError):R.validate_intake_reply(bad,R.INTAKE_REQUEST)
        bad=copy.deepcopy(reply);bad['stageFiles'][next(iter(R.INTAKE_FILES))]['sourceMatches']=True
        with self.assertRaises(ValueError):R.validate_intake_reply(bad,R.INTAKE_REQUEST)
    def test_intake_actual_child_bounded_unit_read_and_timeout_drain(self):
        self.patch.stop()
        props=''.join(k+'='+v+'\n' for k,v in self.unit['properties'].items())
        original=R.subprocess.Popen;children=[]
        def child(args,**kwargs):
            self.assertEqual(args[:2],['systemctl','show']);self.assertIn('club-arena-engine-intake-v1@41339482095-1.service',args)
            p=original([R.sys.executable,'-c','import sys;sys.stdout.write('+repr(props)+')'],**kwargs);children.append(p);return p
        with patch.object(R.subprocess,'Popen',side_effect=child):
            self.assertEqual(R.intake_unit('club-arena-engine-intake-v1@41339482095-1.service',self.deadline()),self.unit)
        path_props=''.join(k+'='+v+'\n' for k,v in self.path_unit['properties'].items())
        def path_child(args,**kwargs):
            self.assertEqual(args[-1],'--property=LoadState,ActiveState,SubState,UnitFileState,InvocationID')
            p=original([R.sys.executable,'-c','import sys;sys.stdout.write('+repr(path_props)+')'],**kwargs);children.append(p);return p
        with patch.object(R.subprocess,'Popen',side_effect=path_child):
            self.assertEqual(R.intake_unit('club-arena-engine-intake-v1@41339482095-1.path',self.deadline()),self.path_unit)
        def hung(args,**kwargs):
            p=original([R.sys.executable,'-c','import time;time.sleep(20)'],**kwargs);children.append(p);return p
        with patch.object(R.subprocess,'Popen',side_effect=hung):
            self.assertEqual(R.intake_unit('club-arena-engine-intake-v1@41339482095-1.service',self.deadline()),{'status':'unknown','properties':None})
        self.assertTrue(all(p.poll() is not None and p.stdout.closed for p in children))


class CanonicalRoutineOwnerTests(unittest.TestCase):
    def fixture(self, root):
        root.chmod(0o700)
        (root / 'engine-release-results').mkdir(mode=0o700)
        start = 1793570400  # Fixed real UTC hour; never a current admission.
        start -= start % 3600
        cycle = {'runId': '41349091113-1', 'sha': '3e3c6d4752cd587fad0db521ebd262f1b485514c',
                 'controlSha': '3e3c6d4752cd587fad0db521ebd262f1b485514c',
                 'policyId': 'phase1-hourly-01a1944f', 'policyDigest': 'a' * 64,
                 'kind': 'hourly-reset', 'status': 'reserved', 'startsAt': start, 'endsAt': start + 300}
        result = {'schema': 1, 'runId': cycle['runId'], 'sha': cycle['sha'],
                  'controlSha': cycle['controlSha'], 'result': 'failed', 'completedAt': start - 60,
                  'private_capsule': 'NEVER-EXPORT-THIS-BODY'}
        cycle['failure'] = copy.deepcopy(result)
        state = {'schema': 1, 'generation': 44,
                 'desired': {'sha': R.EED, 'imageId': 'sha256:' + 'b' * 64},
                 'committedRuns': {}, 'routineMaintenanceCycles': {str(start): cycle},
                 'pending': None, 'finalization': None}
        self.write(root / 'engine-release-seal.json', state)
        self.write(root / 'engine-release-results' / (cycle['runId'] + '.json'), result)
        return state, cycle, result

    def write(self, path, value):
        path.write_text(json.dumps(value)); path.chmod(0o600)

    def read(self, root):
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try: return R.routine_remote(dict(R.ROUTINE_REQUEST), fd)
        finally: os.close(fd)

    def test_exact_failed_selector_and_dispatch_decoder(self):
        self.assertEqual(R.selection(R.ROUTINE_REQUEST), R.ROUTINE_REQUEST)
        for key, value in [('runKey', '41349091113-1'), ('releaseSha', R.EED), ('path', '/private')]:
            request = R.ROUTINE_REQUEST | {key: value}
            with self.assertRaises(ValueError): R.selection(request)
        source = (ROOT / 'scripts/ci/read-scoped-release-recovery.py').read_text()
        self.assertIn("return routine_remote(request, root_fd)", source)
        self.assertIn("return validate_routine_reply(value, request)", source)

    def test_actual_private_files_identify_original_owner_without_cleanup_authority(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); _, cycle, _ = self.fixture(root)
            before = {str(p.relative_to(root)): (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
                      for p in root.rglob('*') if p.is_file()}
            answer = self.read(root)
            self.assertEqual(answer['owners'][0]['runId'], cycle['runId'])
            self.assertTrue(answer['owners'][0]['result']['identityMatches'])
            self.assertTrue(answer['owners'][0]['result']['cycleFailureMatches'])
            self.assertEqual(answer['limitation'], R.ROUTINE_LIMITATION)
            self.assertNotIn('NEVER-EXPORT', json.dumps(answer))
            self.assertEqual(R.validate_reply(answer, R.ROUTINE_REQUEST), answer)
            after = {str(p.relative_to(root)): (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
                     for p in root.rglob('*') if p.is_file()}
            self.assertEqual(before, after)
            self.assertTrue(answer['owners'][0]['unresolvedOwner'])
            self.assertFalse(answer['owners'][0]['failureResolution']['present'])
            self.assertNotIn('retryAllowed', answer['owners'][0]['failureResolution'])
            for target, key, value in [(answer, 'retryAllowed', True),
                    (answer['owners'][0], 'status', 'cleared'),
                    (answer['owners'][0]['result'], 'identityMatches', 'true')]:
                bad = copy.deepcopy(answer)
                if target is answer: bad[key] = value
                elif target is answer['owners'][0]: bad['owners'][0][key] = value
                else: bad['owners'][0]['result'][key] = value
                with self.assertRaises(ValueError): R.validate_reply(bad, R.ROUTINE_REQUEST)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, result, resolution, path, digest = self.resolution_fixture(root)
            before = {str(p.relative_to(root)): (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
                      for p in root.rglob('*') if p.is_file()}
            with patch.object(R, 'FAILED_CUSTODY_FAILURE', digest):
                answer = self.read(root)
                row = answer['owners'][0]
                self.assertFalse(row['unresolvedOwner']); self.assertEqual(row['status'], 'reserved')
                self.assertTrue(row['failureResolution']['present'])
                self.assertTrue(row['failureResolution']['receiptMatches'])
                self.assertNotIn('retryAllowed', row['failureResolution'])
                self.assertEqual(row['failureResolution']['sha256'], R.routine_digest(resolution))
                self.assertEqual(row['failureResolution']['receiptSha256'], hashlib.sha256(path.read_bytes()).hexdigest())
                self.assertEqual(R.validate_reply(answer, R.ROUTINE_REQUEST), answer)
                for key, value in [('unresolvedOwner', True), ('failureResolution', {})]:
                    bad = copy.deepcopy(answer); bad['owners'][0][key] = value
                    with self.assertRaises(ValueError): R.validate_reply(bad, R.ROUTINE_REQUEST)
                for key, value in [('retryAllowed', True), ('observedAt', True),
                                   ('receiptMatches', False), ('invocationSha256', 'bad')]:
                    bad = copy.deepcopy(answer); bad['owners'][0]['failureResolution'][key] = value
                    with self.assertRaises(ValueError): R.validate_reply(bad, R.ROUTINE_REQUEST)
            self.assertNotIn('NEVER-EXPORT', json.dumps(answer))
            self.assertNotIn(resolution['invocationId'], json.dumps(answer))
            self.assertEqual(before, {str(p.relative_to(root)): (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
                                     for p in root.rglob('*') if p.is_file()})

    def test_aggregate_history_exceeds_one_receipt_without_exporting_private_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, _ = self.fixture(root)
            state['retained_private_history'] = 'NEVER-EXPORT-' * 6000
            path = root / 'engine-release-seal.json'
            self.write(path, state)
            before = path.read_bytes()
            self.assertGreater(len(before), 65536)
            answer = self.read(root)
            self.assertEqual(answer['sealSha256'], hashlib.sha256(before).hexdigest())
            self.assertEqual(answer['owners'][0]['runId'], cycle['runId'])
            self.assertNotIn('NEVER-EXPORT', json.dumps(answer))
            self.assertEqual(path.read_bytes(), before)

    def test_aggregate_bound_does_not_widen_individual_receipts(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, result = self.fixture(root)
            path = root / 'engine-release-seal.json'
            raw = path.read_bytes()
            path.write_bytes(raw + b' ' * (R.ROUTINE_SEAL_MAX_BYTES - len(raw)))
            answer = self.read(root)
            self.assertEqual(answer['sealSha256'], hashlib.sha256(path.read_bytes()).hexdigest())
            with path.open('ab') as stream: stream.write(b' ')
            with self.assertRaises(R.ScopedRefusal) as caught: self.read(root)
            self.assertEqual((caught.exception.phase,caught.exception.code),('routine_seal_read','file_size'))
            self.write(path, state)
            result['private_capsule'] = 'x' * 65536
            self.write(root / 'engine-release-results' / (cycle['runId'] + '.json'), result)
            with self.assertRaises(R.ScopedRefusal) as caught: self.read(root)
            self.assertEqual((caught.exception.phase,caught.exception.code),('routine_results','file_size'))

    def resolution_fixture(self, root):
        state, cycle, result = self.fixture(root)
        cycle['policyDigest'] = '203626ce907eed185e27fac659cc391b16d6b5814fe446b4c0257207d2ba0578'
        result['completedAt'] = 1793569102
        cycle['failure'] = copy.deepcopy(result)
        digest = R.routine_digest(result)
        value = {'schema': 1, 'result': 'failed-custody-resolved', 'originalCycle': copy.deepcopy(cycle),
                 'failureDigest': digest, 'verifiedByRunId': '41365000000-1',
                 'controlSha': 'c' * 40, 'targetSha': 'd' * 40, 'invocationId': 'e' * 32,
                 'observedAt': 1793575000,
                 'proof': {'noAnnouncement': True, 'databaseIdle': True,
                           'private_proof': 'NEVER-EXPORT-PRIVATE-PROOF-PID-PATH'}}
        state['routineFailureResolutions'] = {cycle['runId']: value}
        self.write(root / 'engine-release-seal.json', state)
        self.write(root / 'engine-release-results' / (cycle['runId'] + '.json'), result)
        path = root / 'engine-release-results' / (cycle['runId'] + '.' + value['verifiedByRunId'] + '.' +
                                                 value['invocationId'] + '.custody-resolution.json')
        self.write(path, value)
        return state, cycle, result, value, path, digest

    def test_missing_and_mismatched_original_result_remain_visible_unknown_or_false(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); _, cycle, result = self.fixture(root)
            path = root / 'engine-release-results' / (cycle['runId'] + '.json')
            result['sha'] = 'c' * 40; self.write(path, result)
            answer = self.read(root)['owners'][0]['result']
            self.assertFalse(answer['identityMatches']); self.assertFalse(answer['cycleFailureMatches'])
            path.unlink()
            answer = self.read(root)['owners'][0]['result']
            self.assertFalse(answer['present']); self.assertIsNone(answer['identityMatches'])

    def test_no_follow_private_mode_bounds_duplicate_json_and_malformed_cycle(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, _ = self.fixture(root)
            path = root / 'engine-release-seal.json'
            for key, value in [('startsAt', True), ('endsAt', cycle['endsAt'] + 1),
                    ('policyDigest', 'bad'), ('status', 'withdrawn'),
                    ('window', {'announcedAt': 1, 'startsAt': 2, 'endsAt': 3, 'verified': True})]:
                bad = copy.deepcopy(state); bad['routineMaintenanceCycles'][str(cycle['startsAt'])][key] = value
                self.write(path, bad)
                with self.assertRaises(ValueError): self.read(root)
            self.write(path, state); path.chmod(0o644)
            with self.assertRaises(ValueError): self.read(root)
            path.chmod(0o600); path.write_text('{"schema":1,"schema":1}')
            with self.assertRaises(ValueError): self.read(root)
            path.write_bytes(b'x' * (R.MAX_BYTES + 1))
            with self.assertRaises(ValueError): self.read(root)
            path.unlink(); path.symlink_to('/does-not-exist')
            with self.assertRaises(R.ScopedRefusal) as caught: self.read(root)
            self.assertEqual((caught.exception.phase,caught.exception.code),('routine_seal_read','evidence_refused'))

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, result, resolution, receipt, digest = self.resolution_fixture(root)
            seal = root / 'engine-release-seal.json'
            with patch.object(R, 'FAILED_CUSTODY_FAILURE', digest):
                for key, value in [('schema', True), ('verifiedByRunId', '../escape'),
                                   ('invocationId', '../escape'), ('failureDigest', '0' * 64),
                                   ('originalCycle', {}), ('observedAt', True),
                                   ('targetSha', R.FAILED_CUSTODY_CONTROL), ('proof', {'noAnnouncement': True})]:
                    bad = copy.deepcopy(state); bad['routineFailureResolutions'][cycle['runId']][key] = value
                    self.write(seal, bad)
                    with self.subTest(resolution_field=key), self.assertRaises(ValueError): self.read(root)
                for value in [None, [], {cycle['runId']: None}, {'123-1': resolution}]:
                    bad = copy.deepcopy(state); bad['routineFailureResolutions'] = value; self.write(seal, bad)
                    with self.assertRaises(ValueError): self.read(root)
                bad = copy.deepcopy(state); bad['routineMaintenanceCycles'][str(cycle['startsAt'])]['status'] = 'sealed'
                self.write(seal, bad)
                with self.assertRaises(ValueError): self.read(root)
                self.write(seal, state)
                self.write(receipt, {})
                with self.assertRaises(ValueError): self.read(root)
                self.write(receipt, resolution); receipt.chmod(0o644)
                with self.assertRaises(ValueError): self.read(root)
                receipt.chmod(0o600); receipt.write_bytes(b'x' * (R.MAX_BYTES + 1))
                with self.assertRaises(ValueError): self.read(root)
                receipt.unlink()
                with self.assertRaises(R.ScopedRefusal) as caught: self.read(root)
                self.assertEqual((caught.exception.phase,caught.exception.code),('routine_disposition','file_missing'))
                receipt.symlink_to('/does-not-exist')
                with self.assertRaises(R.ScopedRefusal) as caught: self.read(root)
                self.assertEqual((caught.exception.phase,caught.exception.code),('routine_disposition','evidence_refused'))

    def test_racing_canonical_file_and_new_result_are_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, result = self.fixture(root)
            original = R.read_json; count = 0
            def changed(fd, name, **kwargs):
                nonlocal count
                value = original(fd, name, **kwargs)
                if name == 'engine-release-seal.json':
                    count += 1
                    if count == 1:
                        state['generation'] += 1; self.write(root / name, state)
                return value
            with patch.object(R, 'read_json', side_effect=changed):
                with self.assertRaises(ValueError): self.read(root)
            self.write(root / 'engine-release-seal.json', state)
            path = root / 'engine-release-results' / (cycle['runId'] + '.json'); path.unlink()
            original_stat = R.os.stat; result_reads = 0
            def appearing(name, *args, **kwargs):
                nonlocal result_reads
                if name == cycle['runId'] + '.json':
                    result_reads += 1
                    if result_reads == 2: self.write(path, result)
                return original_stat(name, *args, **kwargs)
            with patch.object(R.os, 'stat', side_effect=appearing):
                with self.assertRaises(ValueError): self.read(root)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state, cycle, result, resolution, receipt, digest = self.resolution_fixture(root)
            original = R.read_json; changed = False
            def changed_receipt(fd, name, **kwargs):
                nonlocal changed
                value = original(fd, name, **kwargs)
                if name == receipt.name and not changed:
                    changed = True
                    self.write(receipt, resolution | {'observedAt': resolution['observedAt'] + 1})
                return value
            with patch.object(R, 'FAILED_CUSTODY_FAILURE', digest), patch.object(R, 'read_json', side_effect=changed_receipt):
                with self.assertRaises(ValueError): self.read(root)



class FailedRoutineCustodyTests(unittest.TestCase):
    def canonical(self):
        return {'sealSha256': '8' * 64}

    def sources(self, root):
        parent, systemd = root / 'control', root / 'systemd'
        generation = parent / 'engine-control-generations' / R.FAILED_CUSTODY_CONTROL
        generation.mkdir(parents=True); systemd.mkdir()
        for name in R.FAILED_CUSTODY_SOURCE:
            source = ROOT / 'tests/fixtures/release-recovery-prior-control' / name
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), R.FAILED_CUSTODY_SOURCE[name])
            (generation / name).write_bytes(source.read_bytes())
        (parent / 'engine-release-unit-wrapper-v1.sh').write_bytes((generation / 'engine-release-unit-wrapper.sh').read_bytes())
        for source, marker, target in [
            ('install-engine-supervisor.sh', 'cat > "$UNIT_STAGE/club-arena-engine-release-v1@.service" <<UNIT\n', 'club-arena-engine-release-v1@.service'),
            ('install-engine-intake.sh', 'cat > "$UNIT_STAGE" <<\'UNIT\'\n', 'club-arena-engine-intake-v1@.service'),
            ('install-engine-intake.sh', 'cat > "$PATH_STAGE" <<\'UNIT\'\n', 'club-arena-engine-intake-v1@.path')]:
            body = (generation / source).read_text().split(marker, 1)[1].split('\nUNIT\n', 1)[0] + '\n'
            body = body.replace('$UNIT_WRAPPER_V1', '/usr/local/lib/club-arena/engine-release-unit-wrapper-v1.sh').replace('\\$', '$')
            (systemd / target).write_text(body)
        return parent, systemd

    def state(self, root):
        root.mkdir(mode=0o700)
        for parts in R.FAILED_CUSTODY_FILES.values():
            if len(parts) > 1: (root / parts[0]).mkdir(mode=0o700, exist_ok=True)
        return root

    def run_reader(self, root, parent, systemd):
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            return R.failed_custody_remote(R.FAILED_CUSTODY_REQUEST, fd, state_root=root,
                                          control_parent=parent, systemd=systemd)
        finally: os.close(fd)

    def test_exact_selector_and_actual_canonical_binding_negative_controls(self):
        self.assertEqual(R.selection(R.FAILED_CUSTODY_REQUEST), R.FAILED_CUSTODY_REQUEST)
        for key, value in [('runKey', '41353218793-1'), ('releaseSha', R.EED), ('command', 'anything')]:
            with self.assertRaises(ValueError): R.selection(R.FAILED_CUSTODY_REQUEST | {key: value})
        row = {'runId': '41349091113-1', 'sha': R.FAILED_CUSTODY_CONTROL, 'controlSha': R.FAILED_CUSTODY_CONTROL,
               'policyDigest': '203626ce907eed185e27fac659cc391b16d6b5814fe446b4c0257207d2ba0578',
               'status': 'reserved', 'startsAt': 1793570400, 'endsAt': 1793570700, 'window': None,
               'failureSha256': R.FAILED_CUSTODY_FAILURE, 'result': {'sha256': R.FAILED_CUSTODY_FAILURE,
               'outcome': 'failed', 'identityMatches': True, 'cycleFailureMatches': True}, 'committed': {'present': False}}
        witness = {'desiredSha': R.EED, 'desiredImageId': R.FAILED_CUSTODY_IMAGE,
                   'pending': {'present': False}, 'finalization': {'present': False}, 'owners': [row]}
        with patch.object(R, 'routine_remote', return_value=witness):
            self.assertEqual(R.failed_custody_canonical(0), witness)
        for key, value in [('runId', '123-1'), ('startsAt', 1793574000), ('status', 'sealed'),
                           ('failureSha256', '0' * 64), ('window', {})]:
            bad = copy.deepcopy(witness); bad['owners'][0][key] = value
            with patch.object(R, 'routine_remote', return_value=bad), self.assertRaises(ValueError):
                R.failed_custody_canonical(0)

    def test_missing_source_prevents_every_native_probe_and_exports_unknown(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); state = self.state(base / 'state')
            with patch.object(R, 'failed_custody_canonical', return_value=self.canonical()), \
                 patch.object(R, 'inspector_command') as probe:
                answer = self.run_reader(state, base / 'missing', base / 'missing-units')
            probe.assert_not_called()
            self.assertFalse(answer['sourceQualified'])
            self.assertTrue(all((v['status'], v['phase'], v['reason']) == ('unknown', 'source', 'source_unproved') for v in answer['units'].values()))
            self.assertEqual(answer['databaseFreezeThaw'], 'not_observed')
            self.assertFalse(answer['retryAllowed'])
            R.validate_reply(answer, R.FAILED_CUSTODY_REQUEST)
            for key, value in [('retryAllowed', True), ('databaseFreezeThaw', 'clear'), ('noEntry', True)]:
                bad = copy.deepcopy(answer); bad[key] = value
                with self.assertRaises(ValueError): R.validate_reply(bad, R.FAILED_CUSTODY_REQUEST)

    def test_genuine_fixed_source_templates_and_private_files_remain_readonly(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); state = self.state(base / 'state'); parent, systemd = self.sources(base)
            path = state / 'engine-release-requests' / '41349091113-1.request'
            path.write_text(R.FAILED_CUSTODY_CONTROL + '\nhttps://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/41349091113\nprivate-not-exported\n' + str('/usr/local/lib/club-arena/engine-control-generations/' + R.FAILED_CUSTODY_CONTROL) + '\n' + R.FAILED_CUSTODY_CONTROL + '\n1793579999\n'); path.chmod(0o600)
            stable = {str(p): (p.read_bytes(), p.stat().st_mtime_ns) for p in base.rglob('*') if p.is_file()}
            observed = lambda unit, deadline: ({'status': 'observed', 'phase': 'complete', 'reason': 'observed', 'inactive': True, 'noJob': True, 'disabled': True,
                         'noMainOrControlPid': None if unit.endswith('.path') else True,
                         'processEnumerationEmpty': None if unit.endswith('.path') else True, 'cgroup': 'not-applicable' if unit.endswith('.path') else 'manager-empty'}, '9' * 64)
            with patch.object(R, 'failed_custody_canonical', return_value=self.canonical()), \
                 patch.object(R, 'failed_custody_unit', side_effect=observed), \
                 patch.object(R, 'inspector_identity', return_value={'image': R.FAILED_CUSTODY_IMAGE}), \
                 patch.object(R, 'pending_tcp_health', return_value={'source': R.EED, 'instance': '1-12345678'}):
                answer = self.run_reader(state, parent, systemd)
            self.assertTrue(answer['sourceQualified'])
            self.assertEqual(answer['records']['request']['identityBinding'], 'original-request-bound')
            self.assertNotIn('private-not-exported', json.dumps(answer))
            self.assertEqual(stable, {str(p): (p.read_bytes(), p.stat().st_mtime_ns) for p in base.rglob('*') if p.is_file()})
            original_request = path.read_text()
            for old, new in [('41349091113', '41349091114'), ('1793579999', 'bad'), ('private-not-exported', 'invalid actor')]:
                path.write_text(original_request.replace(old, new))
                self.assertEqual(R.failed_custody_files(state, R.time.monotonic() + 3)[0]['request']['identityBinding'], 'unproved')
            path.write_text(original_request)
            (systemd / 'club-arena-engine-intake-v1@.path').write_text('changed')
            self.assertFalse(R.failed_custody_sources(parent, systemd, R.time.monotonic() + 3)[0])

    def test_original_native_metadata_and_typed_manager_enumeration(self):
        for unit in R.FAILED_CUSTODY_UNITS.values():
            fields = {'LoadState': 'loaded', 'ActiveState': 'inactive', 'SubState': 'dead',
                      'UnitFileState': 'disabled', 'Job': '', 'MainPID': '' if unit.endswith('.path') else '0',
                      'ControlPID': '' if unit.endswith('.path') else '0', 'ControlGroup': '',
                      'FragmentPath': '/etc/systemd/system/' + unit.split('@', 1)[0] + '@.' + unit.rsplit('.', 1)[1], 'DropInPaths': ''}
            if unit.endswith('.path'):
                fields = {k: fields[k] for k in ('LoadState', 'ActiveState', 'SubState', 'UnitFileState', 'Job', 'FragmentPath', 'DropInPaths')}
            for field, value in [('FragmentPath', '/foreign/owner'), ('DropInPaths', '/foreign/override.conf')]:
                bad = dict(fields, **{field: value})
                wrong = '\n'.join(k + '=' + v for k, v in bad.items()).encode()
                with patch.object(R, 'inspector_command', return_value=wrong) as refused:
                    row = R.failed_custody_unit(unit, R.time.monotonic() + 3)[0]
                    self.assertEqual((row['status'], row['phase'], row['reason']), ('unknown', 'metadata_source', 'source_refused'))
                self.assertEqual(refused.call_count, 1)
            raw = '\n'.join(k + '=' + v for k, v in fields.items()).encode()
            with patch.object(R, 'inspector_command', side_effect=[raw, b'a(sus) 0']) as probe:
                row, _ = R.failed_custody_unit(unit, R.time.monotonic() + 3)
            self.assertEqual((row['status'], row['phase'], row['reason']), ('observed', 'complete', 'observed')); self.assertTrue(row['inactive'])
            # Closed phase/reason diagnostics never expose native output/errors.
            for error, code in [(ValueError('Inspector read deadline'), 'command_deadline'),
                                (ValueError('Inspector read size'), 'command_size'),
                                (ValueError('Inspector native unavailable'), 'command_nonzero'),
                                (OSError('private path'), 'native_unavailable')]:
                with patch.object(R, 'inspector_command', side_effect=error):
                    failed, binding = R.failed_custody_unit(unit, R.time.monotonic() + 3)
                self.assertEqual((failed['status'], failed['phase'], failed['reason']), ('unknown', 'metadata_read', code))
                self.assertIsNone(binding); self.assertNotIn('private', json.dumps(failed))
                self.assertTrue(all(failed[k] is None for k in ('inactive', 'noJob', 'disabled', 'noMainOrControlPid', 'processEnumerationEmpty')))
                if not unit.endswith('.path'):
                    with patch.object(R, 'inspector_command', side_effect=[raw, error]):
                        failed, binding = R.failed_custody_unit(unit, R.time.monotonic() + 3)
                    self.assertEqual((failed['phase'], failed['reason']), ('process_read', code))
                    self.assertIsNone(binding); self.assertIsNone(failed['processEnumerationEmpty'])
            bad_metadata = [(b'\xff', 'metadata_decode', 'decode_refused'),
                            (raw + b'\nUnexpected=private', 'metadata_fields', 'fields_refused'),
                            (raw.replace(b'ActiveState=inactive', b'ActiveState=private'), 'metadata_state', 'value_refused')]
            if not unit.endswith('.path'):
                bad_metadata.append((raw.replace(b'MainPID=0', b'MainPID=private'), 'metadata_pids', 'value_refused'))
            for bad, phase, code in bad_metadata:
                with patch.object(R, 'inspector_command', return_value=bad):
                    failed, binding = R.failed_custody_unit(unit, R.time.monotonic() + 3)
                self.assertEqual((failed['phase'], failed['reason']), (phase, code))
                self.assertIsNone(binding); self.assertNotIn('private', json.dumps(failed))
            if not unit.endswith('.path'):
                with patch.object(R, 'inspector_command', side_effect=[raw, b'\xff']):
                    failed, binding = R.failed_custody_unit(unit, R.time.monotonic() + 3)
                self.assertEqual((failed['phase'], failed['reason']), ('process_decode', 'decode_refused'))
                self.assertIsNone(binding)
            if unit.endswith('.path'):
                self.assertIsNone(row['processEnumerationEmpty']); self.assertIsNone(row['noMainOrControlPid'])
                self.assertEqual(row['cgroup'], 'not-applicable'); self.assertEqual(probe.call_count, 1)
                with patch.object(R, 'inspector_command', return_value=raw + b'\nMainPID=0'):
                    self.assertEqual(R.failed_custody_unit(unit, R.time.monotonic() + 3)[0]['status'], 'unknown')
                continue
            self.assertTrue(row['processEnumerationEmpty']); self.assertEqual(row['cgroup'], 'manager-empty')
            self.assertEqual(probe.call_args_list[1].args[0][-2:], ['s', unit])
            fields['MainPID'] = '123'; fields['Job'] = '9'; fields['ActiveState'] = 'active'; fields['SubState'] = 'running'
            raw = '\n'.join(k + '=' + v for k, v in fields.items()).encode()
            with patch.object(R, 'inspector_command', side_effect=[raw, b'a(sus) 1 "/system.slice/private" 123 "private"']):
                row, _ = R.failed_custody_unit(unit, R.time.monotonic() + 3)
            self.assertFalse(row['inactive']); self.assertFalse(row['noJob']); self.assertFalse(row['processEnumerationEmpty'])
            for malformed in (b'a(sus) malformed', b'a(sus) 00', b'a(sus) 1'):
                with patch.object(R, 'inspector_command', side_effect=[raw, malformed]):
                    failed = R.failed_custody_unit(unit, R.time.monotonic() + 3)[0]
                self.assertEqual((failed['status'], failed['phase'], failed['reason']), ('unknown', 'process_shape', 'shape_refused'))
            with patch.object(R, 'inspector_command', side_effect=ValueError('raw private error')):
                row, _ = R.failed_custody_unit(unit, R.time.monotonic() + 3)
            self.assertEqual(row['status'], 'unknown'); self.assertNotIn('private', json.dumps(row))
        with self.assertRaises(ValueError): R.failed_custody_unit('foreign.service', R.time.monotonic() + 3)

    def test_changed_records_and_native_state_refuse_stable_observation(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); state = self.state(base / 'state'); parent, systemd = self.sources(base)
            result = ({'status': 'unknown', 'phase': 'metadata_read', 'reason': 'command_nonzero', 'inactive': None, 'noJob': None, 'disabled': None,
                       'noMainOrControlPid': None, 'processEnumerationEmpty': None, 'cgroup': 'unknown'}, None)
            calls = 0
            def changed(unit, deadline):
                nonlocal calls
                calls += 1
                if calls == 4: return result[0], '0' * 64
                return result
            with patch.object(R, 'failed_custody_canonical', return_value=self.canonical()), \
                 patch.object(R, 'failed_custody_unit', side_effect=changed), \
                 patch.object(R, 'inspector_identity', side_effect=ValueError('unavailable')):
                with self.assertRaises(ValueError): self.run_reader(state, parent, systemd)
            target = state / 'engine-release-requests' / '41349091113-1.legacy-checkpoint-intent'
            target.symlink_to('/no-follow')
            rows, _ = R.failed_custody_files(state, R.time.monotonic() + 3)
            self.assertEqual(rows['checkpoint']['presence'], 'unknown')

    def test_closed_decoder_refuses_unqualified_native_results_and_raw_body(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); state = self.state(base / 'state')
            with patch.object(R, 'failed_custody_canonical', return_value=self.canonical()):
                answer = self.run_reader(state, base / 'missing', base / 'missing')
            for mutate in (lambda v: v['records']['checkpoint'].update(body='private'),
                           lambda v: v.update(schema='failed-routine-custody-observation/v1'),
                           lambda v: v['units']['intakeService'].update(phase='private'),
                           lambda v: v['units']['intakeService'].update(reason='private'),
                           lambda v: v['units']['intakeService'].update(phase='complete', reason='observed'),
                           lambda v: v['units']['intakeService'].update(phase='process_read', reason='command_nonzero'),
                           lambda v: v['units']['releaseService'].update(status='observed'),
                           lambda v: v['runtime'].update(status='observed'),
                           lambda v: v.update(sourceQualified=True)):
                bad = copy.deepcopy(answer); mutate(bad)
                with self.assertRaises(ValueError): R.validate_failed_custody_reply(bad, R.FAILED_CUSTODY_REQUEST)


class FailedRoutineHistoricalTests(unittest.TestCase):
    def row(self):
        return {'MESSAGE': R.FAILED_CUSTODY_REFUSAL,
                '_SYSTEMD_UNIT': R.FAILED_CUSTODY_UNITS['releaseService'],
                '_SYSTEMD_INVOCATION_ID': 'd' * 32, '__REALTIME_TIMESTAMP': '1793569101000000'}

    def inputs(self):
        return ((R.FAILED_CUSTODY_TRANSACTION_SHA256, ()), ('d' * 32, 1793569102, 'a' * 64, ()))

    def test_exact_native_journal_literal_invocation_timestamp_and_closed_decoder(self):
        row = self.row(); raw = json.dumps(row).encode()
        with patch.object(R, 'bounded_journal', return_value=subprocess.CompletedProcess([], 0, stdout=raw)) as command:
            answer = R.failed_custody_historical(self.inputs(), R.time.monotonic() + 10)
        self.assertEqual(answer['status'], 'observed'); self.assertTrue(answer['beforeFirstNotice'])
        self.assertEqual(answer['observedAtMicros'], 1793569101000000)
        self.assertEqual(command.call_count, 1)
        args = command.call_args.args[0]
        self.assertIn('_SYSTEMD_INVOCATION_ID=' + 'd' * 32, args)
        self.assertIn('--unit=' + R.FAILED_CUSTODY_UNITS['releaseService'], args)
        self.assertIn('--lines=2', args)
        self.assertEqual(R.validate_failed_custody_historical(answer), answer)
        self.assertNotIn(R.FAILED_CUSTODY_REFUSAL, json.dumps(answer))
        self.assertNotIn('d' * 32, json.dumps(answer))
        for mutation in ({'noEntry': True}, {'beforeFirstNotice': 1}, {'observedAtMicros': 1793570280000000}, {'literalSha256': '0' * 64}):
            with self.assertRaises(ValueError): R.validate_failed_custody_historical(answer | mutation)
        for key, value in [('_SYSTEMD_UNIT', 'foreign.service'), ('_SYSTEMD_INVOCATION_ID', 'e' * 32),
                           ('MESSAGE', 'private error'), ('__REALTIME_TIMESTAMP', '1793569103000000'),
                           ('__REALTIME_TIMESTAMP', '1793570280000000'), ('_BOOT_ID', 'bad'), ('raw', 'private')]:
            bad = row | {key: value}
            with patch.object(R, 'bounded_journal', return_value=subprocess.CompletedProcess([], 0, stdout=json.dumps(bad).encode())):
                answer = R.failed_custody_historical(self.inputs(), R.time.monotonic() + 10)
            self.assertEqual(answer['status'], 'unknown'); self.assertIsNone(answer['observedAtMicros'])
            self.assertNotIn('private', json.dumps(answer))
        for raw in (b'', (json.dumps(row) + '\n' + json.dumps(row)).encode(), b'not-json'):
            with patch.object(R, 'bounded_journal', return_value=subprocess.CompletedProcess([], 0, stdout=raw)):
                self.assertEqual(R.failed_custody_historical(self.inputs(), R.time.monotonic() + 10)['status'], 'unknown')
        for inputs in ((None, self.inputs()[1]), (('0' * 64, ()), self.inputs()[1]), (self.inputs()[0], None)):
            with patch.object(R, 'bounded_journal') as command:
                self.assertEqual(R.failed_custody_historical(inputs, R.time.monotonic() + 10)['status'], 'unknown')
                command.assert_not_called()

    def test_purpose_source_reader_allows_original186k_without_widening_common64k(self):
        with tempfile.TemporaryDirectory() as folder:
            parent = Path(folder)
            generation = parent / 'engine-control-generations' / R.FAILED_CUSTODY_CONTROL
            generation.mkdir(parents=True)
            path = generation / 'engine-release-transaction.sh'
            source = (ROOT / 'server/scripts/engine-release-transaction.sh').read_bytes()
            path.write_bytes(source)
            result = R.failed_custody_transaction(parent, R.time.monotonic() + 3)
            # The byte reader hashes its input, which can advance on main.
            # Historical qualification still requires the immutable original.
            self.assertEqual(result[0], hashlib.sha256(source).hexdigest())
            foreign = ('0' * 64, result[1])
            with patch.object(R, 'bounded_journal') as command:
                answer = R.failed_custody_historical((foreign, self.inputs()[1]), R.time.monotonic() + 10)
            self.assertFalse(answer['sourceMatches'])
            self.assertEqual(answer['status'], 'unknown')
            command.assert_not_called()
            self.assertGreater(path.stat().st_size, R.MAX_BYTES)
            row = R.intake_record(parent, ('engine-control-generations', R.FAILED_CUSTODY_CONTROL, path.name), False, R.time.monotonic() + 3)[0]
            self.assertEqual(row['status'], 'unknown')
            path.write_bytes(b'x' * (512 * 1024 + 1))
            self.assertIsNone(R.failed_custody_transaction(parent, R.time.monotonic() + 3))
            path.unlink(); path.symlink_to('/not-followed')
            self.assertIsNone(R.failed_custody_transaction(parent, R.time.monotonic() + 3))

    def test_private_original_failure_binding_and_recheck_are_mandatory(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); root.chmod(0o700)
            results = root / 'engine-release-results'; results.mkdir(mode=0o700)
            path = results / '41349091113-1.json'
            value = {'schema': 1, 'runId': '41349091113-1', 'result': 'failed',
                     'sha': R.FAILED_CUSTODY_CONTROL, 'controlSha': R.FAILED_CUSTODY_CONTROL,
                     'invocationId': 'd' * 32, 'transactionExitStatus': 1,
                     'recoveredDesiredSha': R.EED, 'recoveredDesiredImageId': R.FAILED_CUSTODY_IMAGE,
                     'completedAt': 1793569102}
            path.write_text(json.dumps(value)); path.chmod(0o600)
            fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                with patch.object(R, 'FAILED_CUSTODY_FAILURE', R.routine_digest(value)), \
                     patch.object(R, 'failed_custody_transaction', return_value=self.inputs()[0]):
                    before = R.failed_custody_history_inputs(fd, root, R.time.monotonic() + 3)
                    self.assertEqual(before[1][:2], ('d' * 32, 1793569102))
                    path.write_text(json.dumps(value | {'invocationId': 'e' * 32}))
                    self.assertIsNone(R.failed_custody_history_inputs(fd, root, R.time.monotonic() + 3)[1])
                    self.assertNotEqual(before, R.failed_custody_history_inputs(fd, root, R.time.monotonic() + 3))
                    path.chmod(0o644)
                    self.assertIsNone(R.failed_custody_history_inputs(fd, root, R.time.monotonic() + 3)[1])
            finally:
                os.close(fd)
        source = (ROOT / 'scripts/ci/read-scoped-release-recovery.py').read_text()
        self.assertIn('history_inputs == failed_custody_history_inputs(root_fd, control_parent, deadline)', source)



class OriginalAnnouncementCauseTests(unittest.TestCase):
    def fixture(self, folder):
        root = Path(folder); (root/'engine-release-requests').mkdir(); (root/'engine-release-generation-pins').mkdir()
        control = root/'control'; control.mkdir()
        request = R.ORIGINAL_ANNOUNCEMENT_REQUEST; run = request['runKey']; sha = request['releaseSha']
        rows = [sha,'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/'+run.split('-')[0],
                'private actor',R.ORIGINAL_ANNOUNCEMENT_GENERATION,R.ORIGINAL_ANNOUNCEMENT_CONTROL,'1793640000']
        def write(path, value):
            path.write_text(value); path.chmod(0o600)
        for suffix in ['request','intent']: write(root/'engine-release-requests'/(run+'.'+suffix),'\n'.join(rows)+'\n')
        write(root/'engine-release-generation-pins'/(run+'.generation'),rows[3]+'\n'+rows[4]+'\n')
        write(root/('engine-recovery-window-'+run+'.json'),json.dumps({'runId':run,'sha':sha,'announcedAt':R.ORIGINAL_ANNOUNCEMENT_STAMP,'cause':'urgent'}))
        write(root/'engine-release-requests'/(run+'.activation-entry'),json.dumps({'schema':'engine-release-activation-floor/v3-phase1','runId':run,'targetSha':sha,'controlSha':rows[4],'manifestSha256':'a'*64,'phase':'announcement'}))
        write(control/'control-sha',rows[4]+'\n')
        for name in R.ORIGINAL_ANNOUNCEMENT_SOURCES:
            value="die 'private SECRET diagnostic'\n" if name=='engine-release-transaction.sh' else "die('private control diagnostic')\n" if name=='engine-release-seal.py' else 'source fixture '+name
            write(control/name,value)
        sources={name:hashlib.sha256((control/name).read_bytes()).hexdigest() for name in R.ORIGINAL_ANNOUNCEMENT_SOURCES}
        unit='club-arena-engine-release-v1@'+run+'.service'; stamp=R.ORIGINAL_ANNOUNCEMENT_STAMP
        def row(message, invocation='a'*32, at=stamp+10):
            return {'MESSAGE':message,'_SYSTEMD_INVOCATION_ID':invocation,'_SYSTEMD_UNIT':unit,'__REALTIME_TIMESTAMP':str(at*1000)}
        announce=row('[engine-release-transaction] fixed recovery announcement '+str(stamp)+': accepted; existing certificate and rollback budget remain required')
        fatal=row('[engine-release-transaction] FATAL: private SECRET diagnostic',at=stamp+120010)
        return root,control,sources,announce,fatal

    def read(self, root, control, sources, replies):
        fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY); cfd=os.open(control,os.O_RDONLY|os.O_DIRECTORY)
        try:
            def journal(args, **kwargs):
                data=replies.pop(0)
                if callable(data): data=data()
                return subprocess.CompletedProcess(args,0,stdout=('\n'.join(json.dumps(r) for r in data)).encode())
            with patch.object(R,'ORIGINAL_ANNOUNCEMENT_SOURCES',sources), patch.object(R,'bounded_journal',side_effect=journal):
                return R.original_announcement_evidence(R.ORIGINAL_ANNOUNCEMENT_REQUEST,fd,cfd)
        finally: os.close(fd);os.close(cfd)

    def test_original_invocation_is_distinct_and_private_cause_is_hashed(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder); result=self.read(root,control,sources,[[a],[f]])
            self.assertEqual(result['status'],'observed'); self.assertEqual(result['originalInvocationSha256'],hashlib.sha256(('a'*32).encode()).hexdigest())
            self.assertEqual(result['causes'][0]['category'],'transaction_fatal'); self.assertNotIn('SECRET',json.dumps(result))
            R.validate_original_announcement(result,R.ORIGINAL_ANNOUNCEMENT_REQUEST)

    def test_first_cause_is_complete_chronological_and_unknown_literals_do_not_pass(self):
        for case in ['ordered','truncated','unknown']:
            with self.subTest(case=case),tempfile.TemporaryDirectory() as folder:
                root,control,sources,a,f=self.fixture(folder)
                later={**f,'__REALTIME_TIMESTAMP':str((R.ORIGINAL_ANNOUNCEMENT_STAMP+120020)*1000)}
                rows=[later,f] if case=='ordered' else [f]*17 if case=='truncated' else [{**f,'MESSAGE':'[engine-release-transaction] FATAL: unrecognised private text'}]
                result=self.read(root,control,sources,[[a],rows])
                if case=='ordered':
                    self.assertEqual(result['status'],'observed');self.assertEqual(len(result['causes']),2)
                    self.assertEqual(result['causes'][0]['sourceLine'],1);self.assertEqual(result['causes'][0]['refusalCode'],'transaction_die_line_1')
                    self.assertEqual(result['causes'][0]['observedAtMs'],R.ORIGINAL_ANNOUNCEMENT_STAMP+120010)
                else:
                    self.assertEqual(result['status'],'unknown');self.assertEqual(result['reason'],'journal_truncated' if case=='truncated' else 'unclassified_original_refusal')
                    self.assertEqual(result['causes'],[])

    def test_all_known_and_unclassified_refusals_are_retained_without_exit_causality(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder)
            stamp=R.ORIGINAL_ANNOUNCEMENT_STAMP
            probe={**f,'MESSAGE':'[engine-release-seal] FATAL: private control diagnostic'}
            unknown={**f,'MESSAGE':'shell PRIVATE unclassified error','__REALTIME_TIMESTAMP':str((stamp+120020)*1000)}
            later={**f,'__REALTIME_TIMESTAMP':str((stamp+120030)*1000)}
            result=self.read(root,control,sources,[[a],[later,unknown,probe]])
            self.assertEqual([r['category'] for r in result['causes']],['control_fatal','transaction_fatal'])
            self.assertEqual(len(result['unclassifiedRefusals']),1)
            self.assertEqual(result['transactionExitCause'],'UNKNOWN')
            self.assertNotIn('PRIVATE',json.dumps(result))
            self.assertEqual(result['schema'],'original-announcement-cause/v2')
            self.assertLessEqual(len(json.dumps(result).encode()),8192)

    def test_complete_sixteen_refusals_and_equal_timestamps_are_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder)
            result=self.read(root,control,sources,[[a],[f]*16])
            self.assertEqual(len(result['causes']),16)
            self.assertEqual(result['transactionExitCause'],'UNKNOWN')
            with self.assertRaises(ValueError):R.validate_original_announcement({**result,'transactionExitCause':'seal_die_line_1'},R.ORIGINAL_ANNOUNCEMENT_REQUEST)

    def test_legacy_v1_positive_remains_valid_and_v2_order_is_checked(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder)
            result=self.read(root,control,sources,[[a],[f]])
            legacy={k:v for k,v in result.items() if k not in {'unclassifiedRefusals','transactionExitCause'}}
            legacy['schema']='original-announcement-cause/v1'
            R.validate_original_announcement(legacy,R.ORIGINAL_ANNOUNCEMENT_REQUEST)
            later={**f,'__REALTIME_TIMESTAMP':str((R.ORIGINAL_ANNOUNCEMENT_STAMP+120020)*1000)}
            result=self.read(root,control,sources,[[a],[f,later]])
            with self.assertRaises(ValueError):R.validate_original_announcement({**result,'causes':list(reversed(result['causes']))},R.ORIGINAL_ANNOUNCEMENT_REQUEST)

    def test_missing_and_ambiguous_original_are_unknown(self):
        for ambiguous in [False,True]:
            with self.subTest(ambiguous=ambiguous), tempfile.TemporaryDirectory() as folder:
                root,control,sources,a,f=self.fixture(folder); other={**a,'_SYSTEMD_INVOCATION_ID':'b'*32}
                result=self.read(root,control,sources,[[a,other] if ambiguous else []])
                self.assertEqual(result['status'],'unknown');self.assertEqual(result['reason'],'ambiguous_announcement' if ambiguous else 'announcement_not_retained')

    def test_wrong_original_journal_owner_and_timestamp_are_unknown(self):
        for change in [{'_SYSTEMD_UNIT':'foreign.service'},{'__REALTIME_TIMESTAMP':'1'},{'MESSAGE':'private unrelated message'}]:
            with self.subTest(change=change),tempfile.TemporaryDirectory() as folder:
                root,control,sources,a,f=self.fixture(folder); result=self.read(root,control,sources,[[{**a,**change}]])
                self.assertEqual(result['status'],'unknown')

    def test_cause_from_recovery_invocation_is_not_original(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder);result=self.read(root,control,sources,[[a],[{**f,'_SYSTEMD_INVOCATION_ID':'b'*32}]])
            self.assertEqual(result['status'],'unknown');self.assertEqual(result['causes'],[])

    def test_missing_cause_stays_unknown_even_when_announcement_is_bound(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder);result=self.read(root,control,sources,[[a],[]])
            self.assertEqual(result['status'],'unknown');self.assertEqual(result['reason'],'cause_not_retained');self.assertIsNotNone(result['originalInvocationSha256'])

    def test_changed_request_and_source_never_qualify(self):
        for source in [False,True]:
            with self.subTest(source=source),tempfile.TemporaryDirectory() as folder:
                root,control,sources,a,f=self.fixture(folder)
                def mutate():
                    path=control/next(iter(sources)) if source else root/'engine-release-requests'/(R.ORIGINAL_ANNOUNCEMENT_REQUEST['runKey']+'.request')
                    path.write_text('changed');return [f]
                result=self.read(root,control,sources,[[a],mutate]);self.assertEqual(result['status'],'unknown');self.assertEqual(result['reason'],'binding_changed')

    def test_fixed_selector_and_closed_export_refuse_forgery(self):
        with self.assertRaises(ValueError):R.selection({**R.ORIGINAL_ANNOUNCEMENT_REQUEST,'runKey':'1-1'})
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder);result=self.read(root,control,sources,[[a],[f]])
            for key,value in [('private','SECRET'),('controlSha','f'*40),('status','sealed')]:
                with self.subTest(key=key),self.assertRaises(ValueError):R.validate_original_announcement({**result,key:value},R.ORIGINAL_ANNOUNCEMENT_REQUEST)

    def test_journal_size_and_deadline_remain_unknown(self):
        with tempfile.TemporaryDirectory() as folder:
            root,control,sources,a,f=self.fixture(folder)
            with patch.object(R,'time') as clock:
                clock.monotonic.side_effect=[0,0,6]
                result=self.read(root,control,sources,[[a],[f]])
            self.assertEqual(result['status'],'unknown')

if __name__ == "__main__":
    unittest.main()
