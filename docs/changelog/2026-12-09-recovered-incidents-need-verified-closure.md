# Closing a recovered reliability incident

The controller automatically closed Alertmanager, OpenClaw, engine crash alarm and local scraper incidents after 24 hours of quiet. An original alert could correctly report that the cause still needed investigation while its incident had already closed.

These producers now stay in the existing recovered state until an operator supplies repair evidence to the privileged incident transition. Recovery clears paging. A fresh firing uses the same open incident and increments its recurrence count. The timed close filters candidates before its batch limit so waiting investigations cannot displace unrelated incidents.

For a source fix, submit the existing `operator_verified_source_fix` detail with its matching `closure_basis`, `fixing_pr`, `installed_revision` and `verification`. For an explicit reconciliation, submit `kind: reconciled`, the verifier in `by`, the evidence in `basis` and the boolean `verified_fixed: true`. This supports measured operational corrections as well as source releases. The privileged transition still enforces its legal status changes and records the close evidence on the incident.

The migration changes no existing incident rows. Historical closure reasons remain available in the audit trail.
