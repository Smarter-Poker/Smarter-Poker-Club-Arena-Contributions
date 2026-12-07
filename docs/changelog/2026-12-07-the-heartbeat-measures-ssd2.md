# The heartbeat measures SSD2 too, and PR 11793 lands

This change carries #11793 (written 2026-11-22, never merged): the heartbeat
measures a drive only at a mount point. Until then it read the boot disk and
called it the work drive.

It adds the second SSD. SSD2 is mounted inside the SSD1 tree and is the drive
agents are told to use first, but nothing measured it. On 2026-12-07 it had 0.9%
free with no `HostDiskNearlyFull` alert for it.
