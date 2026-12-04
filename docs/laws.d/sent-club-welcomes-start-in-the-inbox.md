# tests/sent-club-welcomes-start-in-the-inbox.law.test.ts

A sent club welcome starts a personal Messenger thread for both participants. An unanswered thread remains visible to its sender. Preserve account authorization, unread counts, ordering, deleted-account handling, certification exclusions and private accounting access. The PostgreSQL regression proves the change against existing unanswered threads without rewriting messages or resending notifications.
