# tests/messenger-attachments-stay-private.law.test.ts

messenger_media stays a private bucket: only a participant of the conversation named by an object's first folder may upload or read it (fn_messenger_media_participant asks auth.uid()), the blanket upload allowlist does not name it, and no later migration makes it public again or drops those policies (security review F5.10, 2026-12-08).
