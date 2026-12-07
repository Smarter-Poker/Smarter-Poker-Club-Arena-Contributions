# The migration hygiene law starts after three merged migrations (2026-12-07)

#12867 added a law requiring a declared live proof and a lock timeout in every
migration from 20261207164125. #12874, #12877 and #12879 were reviewed without it
and merged around the same time, so `main` failed the law and full test runs went red.

Each of the three files is exempted by exact name from only the line it lacks. The
functions they create are what proves them live. Every other migration still
carries both lines.

A migration declared for the daily maintenance window no longer has to set its own
lock timeout: its installer already sets one second on every such file.

The index rule no longer mistakes a definition a migration compares as text for an
index build. Text handed to `EXECUTE` or `format()` is still read.
