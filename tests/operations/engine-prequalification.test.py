"""Trust boundaries for reused daytime qualification."""
from datetime import datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
import hashlib
import io
import os
import json
import subprocess
import tempfile
import tarfile
import zipfile
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

root = Path(__file__).resolve().parents[2]
spec = spec_from_file_location("prequal", root / "scripts/ci/read-engine-prequalification.py")
reader = module_from_spec(spec)
spec.loader.exec_module(reader)


class Evidence(unittest.TestCase):
    def setUp(self):
        repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
        self.args = SimpleNamespace(repo=repo, target="a"*40, control="b"*40,
                                    receiver_control="c"*40, cutoff=1700000000)
        name = {"full_name": repo}
        self.run_row = dict(id=99, run_attempt=1, event="push", head_branch="main",
                            path=reader.PATH, head_sha=self.args.target, repository=name,
                            head_repository=name, status="completed", conclusion="success")
        tree = "e"*40
        image = "sha256:" + "1"*64
        rollback = "sha256:" + "2"*64
        names = [f"Qualify exact engine ({n}/8)" for n in range(1, 9)]
        names.append("Retire superseded prequalification runs")
        names.append("Stage immutable candidate and rollback images")
        self.jobs = [dict(name=n, run_id=99, run_attempt=1, head_sha=self.args.target,
                          status="completed", conclusion="success", steps=[],
                          completed_at=datetime.fromtimestamp(1700000000, timezone.utc).isoformat())
                     for n in names]
        self.jobs[-1]["steps"] = [dict(name=f"Prepared image {image} rollback {rollback} tree {tree}", conclusion="success")]
        git = patch.object(reader, "git", side_effect=lambda *a: tree if a[0]=="rev-parse" else "")
        git.start()
        self.addCleanup(git.stop)

    def verify(self, newest=None):
        calls = [{"workflow_runs":[self.run_row]}, {"total_count":len(self.jobs), "jobs":self.jobs},
                 {"workflow_runs":[newest or self.run_row]}]
        with patch.object(reader, "api", side_effect=calls):
            return reader.read(self.args)

    def test_complete_exact_candidate(self):
        self.assertEqual(self.verify()["rollbackImageId"], "sha256:"+"2"*64)

    def test_retire_job_allows_success_neutral_skipped_while_qualify_and_prestage_require_success(self):
        retire_idx = next(
            i for i, j in enumerate(self.jobs) if j["name"] == "Retire superseded prequalification runs"
        )
        for allowed in ("success", "neutral", "skipped"):
            with self.subTest(retire_conclusion=allowed):
                self.jobs[retire_idx]["conclusion"] = allowed
                self.assertEqual(self.verify()["rollbackImageId"], "sha256:" + "2" * 64)
        for denied in ("failure", "cancelled", "timed_out"):
            with self.subTest(retire_denied=denied):
                self.jobs[retire_idx]["conclusion"] = denied
                with self.assertRaises(reader.Unqualified):
                    self.verify()
        self.jobs[retire_idx]["conclusion"] = "success"
        # Every qualify shard and prestage MUST stay strictly "success".
        for idx, job in enumerate(self.jobs):
            if idx == retire_idx:
                continue
            for non_success in ("neutral", "skipped", "failure"):
                with self.subTest(job=job["name"], conclusion=non_success):
                    job["conclusion"] = non_success
                    with self.assertRaises(reader.Unqualified):
                        self.verify()
            job["conclusion"] = "success"

    def test_late_or_superseded_evidence_refuses(self):
        with self.assertRaises(reader.Unqualified):
            self.verify({**self.run_row, "run_attempt":2})
        self.args.cutoff -= 1
        with self.assertRaises(reader.Unqualified):
            self.verify()

    def test_untrusted_runs_refuse(self):
        original = self.run_row
        for k,v in (("head_branch","topic"),("event","pull_request"),("path","wrong"),
                    ("conclusion","failure"),("head_sha","d"*40),("head_repository",{"full_name":"other/repo"})):
            self.run_row = {**original,k:v}
            with self.subTest(k=k), self.assertRaises(reader.Unqualified):
                self.verify()

    def test_missing_or_unsuccessful_shard_refuses(self):
        self.jobs[0]["conclusion"] = "skipped"
        with self.assertRaises(reader.Unqualified):
            self.verify()
        self.jobs.pop(0)
        with self.assertRaises(reader.Unqualified):
            self.verify()

    def test_digest_and_control_must_bind(self):
        self.jobs[-1]["steps"][0]["name"] += " alternate"
        with self.assertRaises(reader.Unqualified):
            self.verify()
        with patch.object(reader, "projection", side_effect=["before","after"]), self.assertRaises(reader.Unqualified):
            self.verify()

    def test_failed_or_incomplete_qualification_refusal_includes_run_id(self):
        self.run_row = {**self.run_row, "id": 44878744051, "status": "completed", "conclusion": "failure"}
        with self.assertRaises(reader.Unqualified) as ctx:
            self.verify()
        self.assertIn("latest qualification is incomplete, unsuccessful or untrusted", str(ctx.exception))
        self.assertIn("run 44878744051", str(ctx.exception))
        self.assertIn("conclusion=failure", str(ctx.exception))

        self.run_row = {**self.run_row, "id": 44878744052, "status": "in_progress", "conclusion": None}
        with self.assertRaises(reader.Unqualified) as ctx2:
            self.verify()
        self.assertIn("run 44878744052", str(ctx2.exception))
        self.assertIn("status=in_progress", str(ctx2.exception))

        # A completed run with a failed shard still reports the failing run id.
        self.run_row = {**self.run_row, "id": 99, "status": "completed", "conclusion": "success"}
        self.jobs[0]["conclusion"] = "failure"
        with self.assertRaises(reader.Unqualified) as ctx3:
            self.verify()
        self.assertIn("run 99", str(ctx3.exception))


class Selection(unittest.TestCase):
    def verify(self, *, altered=False, duplicate=False, late=False, pending=False, early=False, backup=False, owner=False, wrong_owner=False, wrong_stage=False, wrong_event=False, rerun=False,
               stale=False, controls=False, replay=False, event="schedule", sender="User",
               created="2026-11-08T09:35:00Z", attempt=1, title="Original operator daily preparation"):
        repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
        cutoff = int(datetime(2026, 11, 8, 9, 30, tzinfo=timezone.utc).timestamp())
        owner_id = "2026-11-08-horse-study-successor-engine-1720z" if owner else None
        if owner:
            cutoff = int(datetime(2026, 11, 8, 17, 20, tzinfo=timezone.utc).timestamp())
        qualification = {"targetSha":"a"*40, "controlSha":"b"*40, "qualificationRunId":21}
        run = dict(id=22, run_attempt=attempt, event=event, actor={"type":sender}, created_at=created, head_branch="main", status="in_progress",
                   path=".github/workflows/stage-engine-release.yml", head_sha="c"*40,
                   repository={"full_name":repo}, head_repository={"full_name":repo}, display_title=title)
        if early:
            run.update(created_at="2026-11-08T04:30:00Z", display_title="Daily engine reservation")
        if backup:
            run.update(event="workflow_run", display_title="Automatic Backup daily reservation")
        if replay:
            run["run_attempt"] = 2
        if owner:
            run.update(event="push" if wrong_event else "workflow_dispatch", head_sha="b"*40,
                       created_at=datetime.fromtimestamp(cutoff, timezone.utc).isoformat(),
                       run_attempt=2 if rerun else 1)
            qualification["controlSha"] = "d"*40 if wrong_stage else "b"*40
        receipt = dict(schema=1, outcome="selected", cutoffEpoch=cutoff+int(late),
                       qualification=qualification, stageSha=run["head_sha"],
                       targetSha=qualification["targetSha"], controlSha=qualification["controlSha"])
        if owner:
            receipt["ownerWindowId"] = "forged" if wrong_owner else owner_id
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as bundle:
            bundle.writestr("daily-selection.json", json.dumps(receipt))
            if duplicate:
                bundle.writestr("other.json", "{}")
        archive = data.getvalue()
        artifact = dict(id=7, name="owner-engine-selection-" + owner_id if owner else "daily-engine-selection-2026-11-08", expired=False,
                        size_in_bytes=len(archive), digest="sha256:"+hashlib.sha256(archive).hexdigest())
        job = dict(name="Record the daily release evidence", run_id=22, run_attempt=1,
                   head_sha=run["head_sha"], status="completed", conclusion="success" if not pending else None,
                   started_at="2026-11-08T09:30:00Z", completed_at="2026-11-08T09:32:00Z")
        with patch.object(reader, "api", side_effect=[run, {"total_count":1, "jobs":[job]}, {"total_count":1,"artifacts":[artifact]}]), \
             patch.object(reader, "git", side_effect=lambda *a: ("d"*40 if stale else qualification["controlSha"]) if a[0] == "rev-list" else ""), \
             patch.object(reader, "projection", side_effect=["old", "new"] if controls else ["same", "same"]), \
             patch.object(reader, "owner_selection_policy") as policy, \
             patch.object(reader.subprocess, "check_output", return_value=archive + (b"x" if altered else b"")):
            serving = reader.verify_selection(repo, "22", cutoff, qualification, owner_id)
            if owner:
                policy.assert_called_once_with(qualification["targetSha"], run["head_sha"], owner_id, cutoff)
            return serving

    def test_selection_exposes_protected_serving_sha_and_refuses_invalid(self):
        repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
        cutoff = int(datetime(2026, 11, 25, 9, 30, tzinfo=timezone.utc).timestamp())
        serving_sha = "d07cd7d7feec0165fa07008aa46338f57946d2f0"
        qualification = {"targetSha": "a"*40, "controlSha": "b"*40, "qualificationRunId": 21}
        run = dict(id=22, run_attempt=1, event="schedule", actor={"type": "User"},
                   created_at="2026-11-25T09:30:05Z", head_branch="main", status="in_progress",
                   path=".github/workflows/stage-engine-release.yml", head_sha="b"*40,
                   repository={"full_name": repo}, head_repository={"full_name": repo},
                   display_title="Daily engine reservation")
        job = dict(name="Record the daily release evidence", run_id=22, run_attempt=1,
                   head_sha="b"*40, status="completed", conclusion="success",
                   started_at="2026-11-25T09:30:10Z", completed_at="2026-11-25T09:31:00Z")
        for candidate_serving, should_pass in ((serving_sha, True), ("not-a-sha", False)):
            receipt = dict(schema=1, outcome="selected", cutoffEpoch=cutoff,
                           servingSha=candidate_serving, qualification=qualification,
                           stageSha="b"*40, targetSha="a"*40, controlSha="b"*40)
            data = io.BytesIO()
            with zipfile.ZipFile(data, "w") as bundle:
                bundle.writestr("daily-selection.json", json.dumps(receipt))
            archive = data.getvalue()
            artifact = dict(id=7, name="daily-engine-selection-2026-11-25", expired=False,
                            size_in_bytes=len(archive),
                            digest="sha256:" + hashlib.sha256(archive).hexdigest())
            with patch.object(reader, "api", side_effect=[run, {"total_count": 1, "jobs": [job]}, {"total_count": 1, "artifacts": [artifact]}]), \
                 patch.object(reader, "git", side_effect=lambda *a: qualification["controlSha"] if a[0] == "rev-list" else ""), \
                 patch.object(reader, "projection", return_value="same"), \
                 patch.object(reader.subprocess, "check_output", return_value=archive):
                if should_pass:
                    self.assertEqual(reader.verify_selection(repo, "22", cutoff, qualification), serving_sha)
                else:
                    with self.assertRaises(reader.Unqualified):
                        reader.verify_selection(repo, "22", cutoff, qualification)

    def test_owner_requires_original_protected_exact_stage_and_bound_artifact(self):
        self.verify(owner=True)
        for mismatch in ("altered", "duplicate", "late", "pending", "wrong_owner", "wrong_stage", "wrong_event", "rerun"):
            with self.subTest(mismatch=mismatch), self.assertRaises(reader.Unqualified):
                self.verify(owner=True, **{mismatch: True})

    def test_verifies_original_in_window_operator_only(self):
        self.verify(event="repository_dispatch")
        for changes in ({"sender":"Bot"}, {"attempt":2}, {"title":"forged"}, {"created":"2026-11-08T04:31:00Z"}, {"created":"2026-11-08T09:50:00Z"},
                        {"created":"2026-11-07T09:35:00Z"}):
            with self.subTest(changes=changes), self.assertRaises(reader.Unqualified):
                self.verify(event="repository_dispatch", **changes)

    def test_verifies_stage_artifact_and_rejects_changed_archive_or_cutoff(self):
        self.verify()
        self.verify(early=True)
        self.verify(early=True, backup=True)
        for mismatch in ("altered","duplicate","late","pending","stale","controls","replay"):
            with self.subTest(mismatch=mismatch), self.assertRaises(reader.Unqualified):
                self.verify(**{mismatch: True})


class GitHubReadSurvivesOneServerError(unittest.TestCase):
    """Receiver run 46617252088: one HTTP 503 on the selection archive refused the 04:00 cycle."""

    def failure(self, text, binary=True):
        return subprocess.CalledProcessError(1, ["gh", "api"], stderr=text.encode() if binary else text)

    def test_a_5xx_timeout_or_network_error_is_asked_again_and_then_answers(self):
        for first in (self.failure("gh: HTTP 503\n"), self.failure("gh: HTTP 502", binary=False),
                      self.failure("dial tcp: connection reset by peer"),
                      subprocess.TimeoutExpired(["gh", "api"], 30)):
            with patch.object(reader.subprocess, "check_output", side_effect=[first, b"archive"]) as command, \
                 patch.object(reader.time, "sleep") as sleep, patch.object(reader.sys, "stderr"):
                self.assertEqual(reader.gh_api("repos/o/r/actions/artifacts/1/zip"), b"archive")
            self.assertEqual(command.call_count, 2)
            sleep.assert_called_once_with(reader.GH_RETRY_SECONDS[0])

    def test_a_4xx_fails_at_once_and_a_lasting_5xx_fails_after_three_more_asks(self):
        for text in ("gh: Not Found (HTTP 404)", "gh: HTTP 403: rate limit", "gh: HTTP 401"):
            with patch.object(reader.subprocess, "check_output", side_effect=self.failure(text)) as command, \
                 patch.object(reader.time, "sleep") as sleep, patch.object(reader.sys, "stderr"):
                with self.assertRaises(subprocess.CalledProcessError):
                    reader.gh_api("x")
            self.assertEqual((command.call_count, sleep.call_count), (1, 0))
        with patch.object(reader.subprocess, "check_output", side_effect=self.failure("gh: HTTP 503")) as command, \
             patch.object(reader.time, "sleep") as sleep, patch.object(reader.sys, "stderr"):
            with self.assertRaises(subprocess.CalledProcessError):
                reader.gh_api("x")
        self.assertEqual(command.call_count, 4)
        self.assertEqual([c.args[0] for c in sleep.call_args_list], list(reader.GH_RETRY_SECONDS))

    def test_every_github_read_in_the_reader_goes_through_the_one_bounded_call(self):
        source = Path(reader.__file__).read_text()
        self.assertEqual(source.count('"gh", "api"'), 1)
        self.assertLessEqual(sum(reader.GH_RETRY_SECONDS) + 30 * (len(reader.GH_RETRY_SECONDS) + 1), 180)
        with patch.object(reader, "gh_api", return_value='{"ok": true}') as read:
            self.assertEqual(reader.api("repos/o/r"), {"ok": True})
        read.assert_called_once_with("repos/o/r", text=True)


class ReservationDoorOwner(unittest.TestCase):
    def test_early_owner_and_preparation_owner_are_the_same(self):
        spec = spec_from_file_location("window_doors", root / "server/scripts/engine-release-window-doors.py")
        doors = module_from_spec(spec); spec.loader.exec_module(doors)
        early = dict(id=10, event="push", head_branch="main", created_at="2026-11-09T04:31:00Z", display_title="Daily engine reservation")
        legacy_noop = dict(id=9, event="push", head_branch="main", created_at="2026-11-09T04:30:00Z")
        late = dict(id=11, event="schedule", head_branch="main", created_at="2026-11-09T09:31:00Z")
        job = dict(name=doors.INSTALL_JOB, status="in_progress", conclusion=None, html_url="owner-job")
        def read(path):
            if "/workflows/" in path:
                return dict(total_count=3, workflow_runs=[late, early, legacy_noop])
            self.assertIn("/runs/10/jobs", path)
            return dict(jobs=[job])
        with patch.object(doors, "github", side_effect=read):
            self.assertEqual(doors.install_state(datetime(2026,11,9,10,tzinfo=timezone.utc))["url"], "owner-job")
        early.update(event="workflow_run", display_title="Automatic Backup daily reservation")
        with patch.object(doors, "github", side_effect=read):
            self.assertEqual(doors.install_state(datetime(2026,11,9,10,tzinfo=timezone.utc))["url"], "owner-job")
        early.update(event="repository_dispatch", display_title="Original operator daily preparation",
                     actor={"type":"User"}, created_at="2026-11-09T09:30:00Z", run_attempt=1)
        with patch.object(doors, "github", side_effect=read):
            self.assertEqual(doors.install_state(datetime(2026,11,9,10,tzinfo=timezone.utc))["url"], "owner-job")
        early["run_attempt"] = 2
        with patch.object(doors, "github", side_effect=read):
            self.assertIsNone(doors.install_state(datetime(2026,11,9,10,tzinfo=timezone.utc)))

    def test_unreadable_truncated_duplicate_and_naive_reservations_refuse(self):
        spec = spec_from_file_location("window_doors", root / "server/scripts/engine-release-window-doors.py")
        doors = module_from_spec(spec); spec.loader.exec_module(doors)
        run = dict(id=10, event="push", head_branch="main", created_at="2026-11-09T04:31:00Z", display_title="Daily engine reservation")
        for listing in [dict(total_count=1), dict(total_count=1,workflow_runs=[]),
                        dict(total_count=2,workflow_runs=[run,run]),
                        dict(total_count=1,workflow_runs=[{**run,"created_at":"2026-11-09T04:31:00"}])]:
            with self.subTest(listing=listing), patch.object(doors,"github",return_value=listing), self.assertRaises(ValueError):
                doors.install_state(datetime(2026,11,9,10,tzinfo=timezone.utc))


class OwnerPolicy(unittest.TestCase):
    def test_reuses_pinned_validator_and_rejects_wrong_identity_or_interval(self):
        now = int(datetime.now(timezone.utc).timestamp())
        owner = "finite-owner"
        floor = dict(ownerWindowId=owner,
                     activationAt=datetime.fromtimestamp(now-60, timezone.utc).isoformat(),
                     expiresAt=datetime.fromtimestamp(now+600, timezone.utc).isoformat())
        with patch.object(reader, "protected"), patch.object(reader, "git", return_value=json.dumps(floor)), \
             patch.object(reader.subprocess, "check_output", return_value=b"# original protected helper") as command:
            self.assertEqual(reader.owner_selection_policy("a"*40, "a"*40, owner, now), floor)
            call = command.call_args.args[0]
            self.assertEqual(call[3:], ["nov7-owner", "--repo", ".", "--target", "a"*40,
                                       "--control", "a"*40, "--deadline", str(now+600)])
            for target, identity, cutoff in (("a"*40,"forged",now),
                                             ("a"*40,owner,now-61),("a"*40,owner,now+601)):
                with self.assertRaises(reader.Unqualified):
                    reader.owner_selection_policy(target,"a"*40,identity,cutoff)
            # An unrelated protected commit is allowed only with identical controls.
            reader.owner_selection_policy("b"*40, "a"*40, owner, now)
            with patch.object(reader, "projection", side_effect=["old", "changed"]), self.assertRaises(reader.Unqualified):
                reader.owner_selection_policy("b"*40, "a"*40, owner, now)
            command.side_effect = subprocess.CalledProcessError(1, "pinned-validator")
            with self.assertRaises(subprocess.CalledProcessError):
                reader.owner_selection_policy("a"*40,"a"*40,owner,now)


class ControlInputs(unittest.TestCase):
    def test_recorded_names_change_release_and_physical_backup_inputs(self):
        with tempfile.TemporaryDirectory() as folder:
            def git(*args):
                return subprocess.check_output(['git', '-C', folder, *args], text=True).strip()
            git('init', '-q')
            path = Path(folder) / 'scripts/ci/recorded-migrations.manifest.json'
            path.parent.mkdir(parents=True)
            def commit(name):
                path.write_text(json.dumps({'recordings': [{'name': name}]}))
                git('add', '.')
                git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
                    'commit', '-qm', 'recorded name')
                return git('rev-parse', 'HEAD')
            before, after = commit('first'), commit('changed')
            with patch.object(reader, 'git', side_effect=git):
                self.assertNotEqual(reader.projection(before), reader.projection(after))
                self.assertNotEqual(reader.backup_projection(before), reader.backup_projection(after))

    def test_real_git_projection_preserves_unrelated_changes_and_detects_release_inputs(self):
        with tempfile.TemporaryDirectory() as folder:
            def git(*args):
                return subprocess.check_output(["git","-C",folder,*args], text=True, env={
                    "PATH": os.environ["PATH"], "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM":"1",
                }).strip()
            git("init","-q")
            def edit(path, text):
                file = Path(folder)/path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(text)
                git("add",path)
                git("-c","user.name=fixture","-c","user.email=fixture@example.invalid","commit","-qm","fixture")
                return git("rev-parse","HEAD")
            base = edit(reader.PATH,"first")
            with patch.object(reader, "git", side_effect=git):
                project = reader.projection(base)
                for path in ("scripts/unrelated.py", "infra/unrelated", "deploy/unrelated"):
                    self.assertEqual(project, reader.projection(edit(path,"other")))
                strict = reader.projection(base, release_authority=True)
                for path in ("server/release/activation-floor.json", "server/release/owner-maintenance-windows.json"):
                    changed = edit(path, "different protected owner authority")
                    self.assertEqual(project, reader.projection(changed))
                    next_strict = reader.projection(changed, release_authority=True)
                    self.assertNotEqual(strict, next_strict)
                    strict = next_strict
                self.assertNotEqual(project, reader.projection(edit(reader.PATH,"changed")))

    def test_pure_test_files_under_maintenance_and_scripts_do_not_invalidate_projection(self):
        with tempfile.TemporaryDirectory() as folder:
            git_env = {
                "PATH": os.environ["PATH"],
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_AUTHOR_NAME": "fixture",
                "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
                "GIT_COMMITTER_NAME": "fixture",
                "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
            }
            def git(*args):
                return subprocess.check_output(["git", "-C", folder, *args], text=True, env=git_env).strip()
            git("init", "-q")
            def commit_files(files, msg):
                for path, text in files.items():
                    file = Path(folder) / path
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text(text)
                git("add", *files.keys())
                git("commit", "-qm", msg)
                return git("rev-parse", "HEAD")

            base = commit_files({
                reader.PATH: "workflow v1\n",
                "scripts/ci/recorded-migrations.manifest.json": '{"recordings":[]}\n',
                "server/src/maintenance/MaintenanceBreak.ts": "export const v = 1;\n",
                "server/src/maintenance/maintenanceSchedulePolicy.json": '{"frequency":"three-hourly"}\n',
                "server/scripts/engine-release-seal.py": "# seal v1\n",
                "server/scripts/engine-release-transaction.sh": "#!/usr/bin/env bash\n",
            }, "base")

            with patch.object(reader, "git", side_effect=git):
                base_proj = reader.projection(base)
                base_strict = reader.projection(base, release_authority=True)
                base_backup = reader.backup_projection(base)

                pure_tests = (
                    "server/src/maintenance/foo.test.ts",
                    "server/src/maintenance/bar.law.test.ts",
                    "server/src/maintenance/nested/baz.spec.ts",
                    "server/scripts/baz.test.py",
                    "server/scripts/qux.test.mjs",
                    "server/scripts/qux.test.js",
                    "server/scripts/qux.test.cjs",
                    "server/scripts/test_public215_helper.py",
                )
                for revision in ("v1\n", "v2\n"):
                    commit_sha = commit_files({path: revision for path in pure_tests}, f"pure tests {revision.strip()}")
                    with self.subTest(revision=revision.strip()):
                        self.assertEqual(reader.projection(commit_sha), base_proj)
                        self.assertEqual(reader.projection(commit_sha, release_authority=True), base_strict)
                        self.assertEqual(reader.backup_projection(commit_sha), base_backup)

                # Production files under server/src/maintenance/, server/scripts/,
                # and scripts/ci/recorded-migrations.manifest.json MUST still change
                # every projection.
                prev_proj, prev_strict, prev_backup = base_proj, base_strict, base_backup
                prod_edits = (
                    ("server/src/maintenance/MaintenanceBreak.ts", "export const v = 2;\n"),
                    ("server/src/maintenance/maintenanceSchedulePolicy.json", '{"frequency":"daily"}\n'),
                    ("server/scripts/engine-release-seal.py", "# seal v2\n"),
                    ("server/scripts/engine-release-transaction.sh", "#!/usr/bin/env bash\necho v2\n"),
                    ("server/scripts/test_dir/runtime.py", "# directory name test_ is still runtime\n"),
                    ("scripts/ci/recorded-migrations.manifest.json", '{"recordings":[{"name":"m1"}]}\n'),
                )
                for path, content in prod_edits:
                    changed = commit_files({path: content}, f"edit {path}")
                    with self.subTest(prod_file=path):
                        next_proj = reader.projection(changed)
                        next_strict = reader.projection(changed, release_authority=True)
                        next_backup = reader.backup_projection(changed)
                        self.assertNotEqual(next_proj, prev_proj)
                        self.assertNotEqual(next_strict, prev_strict)
                        self.assertNotEqual(next_backup, prev_backup)
                        prev_proj, prev_strict, prev_backup = next_proj, next_strict, next_backup

    def test_projection_filter_parses_only_tab_path_field_and_fails_closed(self):
        lines = [
            "100644 blob " + "a" * 40 + "\tserver/src/maintenance/MaintenanceBreak.ts",
            "100644 blob " + "b" * 40 + "\tserver/src/maintenance/frozenDiscoverySweeps.test.ts",
            "100644 blob " + "c" * 40 + "\tserver/src/maintenance/theFreezeIsTotal.law.test.ts",
            "100644 blob " + "d" * 40 + "\tserver/scripts/engine-release-seal.py",
            "100644 blob " + "e" * 40 + "\tserver/scripts/baz.test.py",
            "100644 blob " + "f" * 40 + "\tscripts/ci/recorded-migrations.manifest.json",
            "100644 blob " + "0" * 40 + "\tscripts/ci/not-excluded.test.py",
            "100644 blob .test.ts\tserver/scripts/engine-up.sh",
            "unparsed-line-without-tab server/src/maintenance/foo.test.ts",
        ]
        filtered = reader._filter_projection_tree("\n".join(lines)).splitlines()
        self.assertEqual(filtered, [
            lines[0],
            lines[3],
            lines[5],
            lines[6],
            lines[7],
            lines[8],
        ])

    def test_read_accepts_test_only_control_delta_and_refuses_production_delta(self):
        with tempfile.TemporaryDirectory() as folder:
            git_env = {
                "PATH": os.environ["PATH"],
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_AUTHOR_NAME": "fixture",
                "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
                "GIT_COMMITTER_NAME": "fixture",
                "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
            }
            def git(*args):
                if args[:2] == ("merge-base", "--is-ancestor"):
                    return ""
                return subprocess.check_output(["git", "-C", folder, *args], text=True, env=git_env).strip()
            git("init", "-q")
            def commit_files(files, msg):
                for path, text in files.items():
                    file = Path(folder) / path
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text(text)
                git("add", *files.keys())
                git("commit", "-qm", msg)
                return git("rev-parse", "HEAD")

            target = commit_files({
                "server/src/maintenance/MaintenanceBreak.ts": "export const v = 1;\n",
                "server/scripts/engine-release-seal.py": "# v1\n",
            }, "target")
            control_test_only = commit_files({
                "server/src/maintenance/frozenDiscoverySweeps.test.ts": "// test\n",
                "server/scripts/baz.test.py": "# test\n",
            }, "test only")
            control_prod = commit_files({
                "server/src/maintenance/MaintenanceBreak.ts": "export const v = 2;\n",
            }, "prod")

            repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
            tree = git("rev-parse", target + ":server")
            image = "sha256:" + "1" * 64
            rollback = "sha256:" + "2" * 64
            name = {"full_name": repo}
            run_row = dict(id=99, run_attempt=1, event="push", head_branch="main",
                           path=reader.PATH, head_sha=target, repository=name,
                           head_repository=name, status="completed", conclusion="success")
            names = [f"Qualify exact engine ({n}/8)" for n in range(1, 9)] + [
                "Retire superseded prequalification runs",
                "Stage immutable candidate and rollback images",
            ]
            jobs = [dict(name=n, run_id=99, run_attempt=1, head_sha=target,
                         status="completed", conclusion="success", steps=[],
                         completed_at=datetime.fromtimestamp(1700000000, timezone.utc).isoformat())
                    for n in names]
            jobs[-1]["steps"] = [dict(name=f"Prepared image {image} rollback {rollback} tree {tree}",
                                      conclusion="success")]

            with patch.object(reader, "git", side_effect=git):
                args_ok = SimpleNamespace(repo=repo, target=target, control=control_test_only,
                                          receiver_control=control_test_only, cutoff=1700000000)
                calls = [{"workflow_runs": [run_row]}, {"total_count": len(jobs), "jobs": jobs},
                         {"workflow_runs": [run_row]}]
                with patch.object(reader, "api", side_effect=calls):
                    result = reader.read(args_ok)
                self.assertEqual(result["targetSha"], target)
                self.assertEqual(result["controlSha"], control_test_only)

                args_bad = SimpleNamespace(repo=repo, target=target, control=control_prod,
                                           receiver_control=control_prod, cutoff=1700000000)
                with self.assertRaisesRegex(reader.Unqualified, "qualification inputs differ from selected control"):
                    reader.read(args_bad)

    def test_non_release_server_scripts_do_not_invalidate_projection_and_unknown_scripts_fail_closed(self):
        with tempfile.TemporaryDirectory() as folder:
            git_env = {
                "PATH": os.environ["PATH"],
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_AUTHOR_NAME": "fixture",
                "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
                "GIT_COMMITTER_NAME": "fixture",
                "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
            }
            def git(*args):
                return subprocess.check_output(["git", "-C", folder, *args], text=True, env=git_env).strip()
            git("init", "-q")
            def commit_files(files, msg):
                for path, text in files.items():
                    file = Path(folder) / path
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text(text)
                git("add", *files.keys())
                git("commit", "-qm", msg)
                return git("rev-parse", "HEAD")

            base = commit_files({
                reader.PATH: "workflow v1\n",
                "scripts/ci/recorded-migrations.manifest.json": '{"recordings":[]}\n',
                "server/src/maintenance/MaintenanceBreak.ts": "export const v = 1;\n",
                "server/scripts/engine-release-transaction.sh": "#!/usr/bin/env bash\n",
                "server/scripts/engine-release-seal.py": "# seal v1\n",
                "server/scripts/build-engine-image.sh": "#!/usr/bin/env bash\n",
                "server/scripts/install-engine-supervisor.sh": "#!/usr/bin/env bash\n",
                "server/scripts/launch-engine-release.sh": "#!/usr/bin/env bash\n",
                "server/scripts/observe-engine-release.sh": "#!/usr/bin/env bash\n",
                "server/scripts/retain-engine-images.sh": "#!/usr/bin/env bash\n",
                "server/scripts/collect-monitoring-health.sh": "#!/usr/bin/env bash\n",
                "server/scripts/legacy-engine-checkpoint.sh": "#!/usr/bin/env bash\n",
                "server/scripts/prewarm-engine-image.sh": "#!/usr/bin/env bash\n",
                "server/scripts/verify-recovery-stack.sh": "#!/usr/bin/env bash\n",
                "server/scripts/build-public-hist215-native.mjs": "// v1\n",
                "server/scripts/runtime-settings-publish.ts": "// v1\n",
                "server/scripts/switch-list-fresh-at-merge.ts": "// v1\n",
                "server/scripts/privateRecordGatewayCaddy.mts": "// v1\n",
            }, "base")

            with patch.object(reader, "git", side_effect=git):
                base_proj = reader.projection(base)
                base_strict = reader.projection(base, release_authority=True)
                base_backup = reader.backup_projection(base)

                non_release_scripts = (
                    "server/scripts/opponent-hud-asof.ts",
                    "server/scripts/opponent-hud-build.ts",
                    "server/scripts/opponent-hud-dump.ts",
                    "server/scripts/horse-strategy-probe.ts",
                    "server/scripts/holdem-live-measure.ts",
                    "server/scripts/audited-decision-replay.ts",
                    "server/scripts/hvh48-audit-nodes.py",
                    "server/scripts/benchmark-omaha-five-card.ts",
                    "server/scripts/gen-horse-option-switch-sql.ts",
                    "server/scripts/generate-hu-bb-defence-equity.ts",
                    "server/scripts/measure-realtime-envelope.ts",
                    "server/scripts/nash-push-fold/solve.py",
                    "server/scripts/fixtures/public215-serving-smoke.ts",
                    "server/scripts/style-shadow-rerun.mjs",
                    "server/scripts/river-one-pair-fixture.ts",
                )
                for revision in ("v1\n", "v2\n"):
                    commit_sha = commit_files(
                        {path: revision for path in non_release_scripts},
                        f"non-release scripts {revision.strip()}",
                    )
                    with self.subTest(revision=revision.strip()):
                        self.assertEqual(reader.projection(commit_sha), base_proj)
                        self.assertEqual(reader.projection(commit_sha, release_authority=True), base_strict)
                        self.assertEqual(reader.backup_projection(commit_sha), base_backup)

                # Release/runtime/unknown scripts and manifest MUST still change every projection (fail-closed).
                prev_proj, prev_strict, prev_backup = base_proj, base_strict, base_backup
                real_git_included_edits = (
                    ("server/scripts/engine-release-transaction.sh", "#!/usr/bin/env bash\necho v2\n"),
                    ("server/scripts/runtime-settings-publish.ts", "// v2\n"),
                    ("server/scripts/brand-new-unknown-script.ts", "// unknown prefix fails closed\n"),
                    ("scripts/ci/recorded-migrations.manifest.json", '{"recordings":[{"name":"m2"}]}\n'),
                )
                included_shas = {}
                for path, content in real_git_included_edits:
                    changed = commit_files({path: content}, f"edit {path}")
                    included_shas[path] = changed
                    with self.subTest(included_file=path):
                        next_proj = reader.projection(changed)
                        next_strict = reader.projection(changed, release_authority=True)
                        next_backup = reader.backup_projection(changed)
                        self.assertNotEqual(next_proj, prev_proj)
                        self.assertNotEqual(next_strict, prev_strict)
                        self.assertNotEqual(next_backup, prev_backup)
                        prev_proj, prev_strict, prev_backup = next_proj, next_strict, next_backup

                # Verify every must-keep release/runtime script family stays hashed in _filter_projection_tree.
                must_keep_paths = (
                    "server/scripts/engine-release-transaction.sh",
                    "server/scripts/engine-release-seal.py",
                    "server/scripts/build-engine-image.sh",
                    "server/scripts/install-engine-supervisor.sh",
                    "server/scripts/launch-engine-release.sh",
                    "server/scripts/observe-engine-release.sh",
                    "server/scripts/retain-engine-images.sh",
                    "server/scripts/collect-monitoring-health.sh",
                    "server/scripts/legacy-engine-checkpoint.sh",
                    "server/scripts/main-inspector-retirement.py",
                    "server/scripts/phase15-exact-replay.mjs",
                    "server/scripts/qualify-equity-memory.mjs",
                    "server/scripts/prewarm-engine-image.sh",
                    "server/scripts/quarantine-generated-control-cache.py",
                    "server/scripts/reconcile-legacy-sealed-release-v1.py",
                    "server/scripts/retained-original-checkpoint-guard.mjs",
                    "server/scripts/retire-owned-main-inspector.mjs",
                    "server/scripts/verify-recovery-stack.sh",
                    "server/scripts/build-public-hist215-native.mjs",
                    "server/scripts/runtime-settings-publish.ts",
                    "server/scripts/switch-list-fresh-at-merge.ts",
                    "server/scripts/privateRecordGatewayCaddy.mts",
                    "server/scripts/brand-new-unknown-script.ts",
                )
                for path in must_keep_paths:
                    with self.subTest(must_keep=path):
                        self.assertFalse(reader._is_non_release_server_script_path(path))
                        entry = f"100644 blob {'a' * 40}\t{path}"
                        self.assertEqual(reader._filter_projection_tree(entry), entry)

            # Reuse the same real git history to verify reader.read() accepts non-release
            # script deltas and refuses release/unknown script deltas (RC=3).
            def git_for_read(*args):
                if args[:2] == ("merge-base", "--is-ancestor"):
                    return ""
                return git(*args)

            repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
            tree = git("rev-parse", base + ":server")
            image = "sha256:" + "1" * 64
            rollback = "sha256:" + "2" * 64
            name = {"full_name": repo}
            run_row = dict(id=99, run_attempt=1, event="push", head_branch="main",
                           path=reader.PATH, head_sha=base, repository=name,
                           head_repository=name, status="completed", conclusion="success")
            names = [f"Qualify exact engine ({n}/8)" for n in range(1, 9)] + [
                "Retire superseded prequalification runs",
                "Stage immutable candidate and rollback images",
            ]
            jobs = [dict(name=n, run_id=99, run_attempt=1, head_sha=base,
                         status="completed", conclusion="success", steps=[],
                         completed_at=datetime.fromtimestamp(1700000000, timezone.utc).isoformat())
                    for n in names]
            jobs[-1]["steps"] = [dict(name=f"Prepared image {image} rollback {rollback} tree {tree}",
                                      conclusion="success")]

            with patch.object(reader, "git", side_effect=git_for_read):
                args_ok = SimpleNamespace(repo=repo, target=base, control=commit_sha,
                                          receiver_control=commit_sha, cutoff=1700000000)
                calls = [{"workflow_runs": [run_row]}, {"total_count": len(jobs), "jobs": jobs},
                         {"workflow_runs": [run_row]}]
                with patch.object(reader, "api", side_effect=calls):
                    result = reader.read(args_ok)
                self.assertEqual(result["targetSha"], base)
                self.assertEqual(result["controlSha"], commit_sha)

                for bad_path in (
                    "server/scripts/engine-release-transaction.sh",
                    "server/scripts/brand-new-unknown-script.ts",
                ):
                    with self.subTest(read_refuses=bad_path):
                        bad_control = included_shas[bad_path]
                        args_bad = SimpleNamespace(repo=repo, target=base, control=bad_control,
                                                   receiver_control=bad_control, cutoff=1700000000)
                        with self.assertRaisesRegex(reader.Unqualified, "qualification inputs differ from selected control"):
                            reader.read(args_bad)

    def test_projection_filter_non_release_scripts_fails_closed_on_malformed_or_outside_paths(self):
        lines = [
            "100644 blob " + "a" * 40 + "\tserver/scripts/opponent-hud-build.ts",
            "100644 blob " + "b" * 40 + "\tserver/scripts/style-shadow-rerun.mjs",
            "100644 blob " + "c" * 40 + "\tserver/scripts/river-one-pair-fixture.ts",
            "100644 blob " + "d" * 40 + "\tserver/scripts/engine-release-transaction.sh",
            "100644 blob " + "e" * 40 + "\tserver/scripts/opponent-hud-",
            "100644 blob " + "f" * 40 + "\tserver/scripts/unknown-new-helper.ts",
            "100644 blob " + "1" * 40 + "\tscripts/ci/horse-not-excluded.py",
            "unparsed-line-without-tab server/scripts/opponent-hud-build.ts",
        ]
        filtered = reader._filter_projection_tree("\n".join(lines)).splitlines()
        self.assertEqual(filtered, [
            lines[3],
            lines[4],
            lines[5],
            lines[6],
            lines[7],
        ])


class ArchiveTransport(unittest.TestCase):
    tag = "club-arena-prestage:42421366750-1"

    def setUp(self):
        spec = spec_from_file_location("transport", root / "server/scripts/engine-prestage-config-proof.py")
        self.transport = module_from_spec(spec)
        spec.loader.exec_module(self.transport)

    def graph(self, *, classic=False, wrong_config=False, extra_tag=False):
        config = json.dumps({"rootfs":{"type":"layers","diff_ids":["sha256:"+"3"*64]}}).encode()
        cid = self.transport.sha256(config)
        blob = "blobs/sha256/"
        path = cid[7:]+".json" if classic else blob+cid[7:]
        manifest = json.dumps({"schemaVersion":2, "config":{"digest":"sha256:"+"9"*64 if wrong_config else cid},
                               "layers":[{"digest":"sha256:"+"4"*64}]}).encode()
        mid = self.transport.sha256(manifest)
        records = [{"Config":path, "Layers":[blob+"4"*64], "RepoTags":[self.tag]+(["club-arena-engine:current"] if extra_tag else [])}]
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w") as bundle:
            bodies = [(path,config),("manifest.json",json.dumps(records).encode())]
            if not classic:
                bodies.append((blob+mid[7:],manifest))
            for name, data in bodies:
                member = tarfile.TarInfo(name)
                member.size = len(data)
                bundle.addfile(member, io.BytesIO(data))
        output.seek(0)
        return output, cid, mid

    def test_containerd_manifest_and_classic_image_bind_identical_config(self):
        classic, expected, _ = self.graph(classic=True)
        native, _, manifest = self.graph()
        self.assertNotEqual(manifest, expected)
        self.assertEqual(self.transport.config_identity(classic, self.tag, expected), expected)
        self.assertEqual(self.transport.config_identity(native, self.tag, manifest), expected)

    def test_wrong_native_config_or_mutable_release_tag_refuses(self):
        for change in ("wrong_config", "extra_tag"):
            native, _, manifest = self.graph(**{change:True})
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.transport.config_identity(native, self.tag, manifest)



class OperatorInstallationEvidence(unittest.TestCase):
    def test_original_operator_install_is_visible_and_replays_are_excluded(self):
        spec = spec_from_file_location("window_doors", root / "server/scripts/engine-release-window-doors.py")
        doors = module_from_spec(spec)
        spec.loader.exec_module(doors)
        original = dict(id=7, event="repository_dispatch", actor={"type": "User"},
                        run_attempt=1, head_branch="main", created_at="2026-11-09T09:35:00Z",
                        display_title="Original operator daily preparation")
        job = dict(name=doors.INSTALL_JOB, status="completed", conclusion="success", html_url="receipt")
        for actor, attempt, visible in (("User", 1, True), ("Bot", 1, False), ("User", 2, False)):
            row = dict(original, actor={"type": actor}, run_attempt=attempt)
            with self.subTest(actor=actor, attempt=attempt), patch.dict(os.environ, {}, clear=True), patch.object(
                doors, "github", side_effect=[{"total_count":1, "workflow_runs": [row]}, {"jobs": [job]}]
            ):
                result = doors.install_state(datetime(2026, 11, 9, 10, tzinfo=timezone.utc))
                self.assertEqual(result is not None, visible)

if __name__ == "__main__":
    unittest.main()
