# A host outage is one incident (2026-12-08)

Lane: reliability-controller. Migration `20261208225116_a_host_outage_is_one_incident.sql`.

## What broke

On 2026-12-07 the Mac Studio's heartbeat was silent from 09:08 to 16:11 UTC. The
owner got separate critical alerts for one outage: the HostHeartbeatMissing
incident and, beside it, an incident per producer that noticed the same outage.
The Reliability Controller groups deliveries into incidents by a fingerprint of
class, source, alert name and scope (`smarter_private.reliability_apply_signal`).
Nothing in it knew that a producer runs on a host, so an alert that existed only
because its host was down opened and escalated an incident of its own.

## The fix

- `smarter_private.reliability_producer_hosts` (new, data): producer source to
  heartbeat host, with the reason it runs there. Seeded with the producers that
  stay on the Mac Studio, read from its LaunchAgents: `install-queue`,
  `mac-studio-git-maintenance`, `mac-studio.ssd-watch`, `local.series-runtime`,
  `local.tours-runtime`, `local.tournaments-runtime`. PokerAtlas is not mapped
  because it moves off the Mac the same day.
- `reliability_apply_signal`: while a host's heartbeat is missing and its
  HostHeartbeatMissing member is firing on an open incident, a new firing record
  from a mapped producer takes the host incident's fingerprint, before the
  incident lock, so it joins that incident and leaves a `host_outage_member`
  event. Known records keep their incident, resolves never move, and with the
  host up nothing changes. No recovery action, no new escalation path (the
  existing `reliability_escalate` to the owner's Messenger route), no periodic
  work.

The probe in the migration proves both cases on fixture rows inside the install
and unwinds them. The same probe was run on production before the PR against a
pg_temp copy of the new body: the producer joined the host incident while the
fixture host was silent and opened its own incident once the fixture heartbeat
was back; every fixture row was rolled back (verified by count afterwards).

## How it is pinned

`tests/a-host-outage-is-one-incident.law.test.ts`: the mapping is a declared
table (no producer source in the function), PokerAtlas and workers rows are not
mapped to the Mac, only a new firing member joins and only while the host is
silent with an open incident, the join is decided before the incident lock and
recorded, and the change adds no recovery, escalation path or periodic work.
`docs/reliability-controller/CLASS-CATALOG.md` section 8 documents the rule.
