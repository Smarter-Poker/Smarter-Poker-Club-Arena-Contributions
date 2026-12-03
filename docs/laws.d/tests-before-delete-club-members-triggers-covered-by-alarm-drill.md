# tests/before-delete-club-members-triggers-covered-by-alarm-drill.law.test.ts

Every `BEFORE DELETE` trigger defined on `public.club_members` must either be classified as infrastructure/burn-path safe or be explicitly excluded in the latest `public.fn_ca_alarm_drill()` subject selection so Arm 7 (`delete_journals_burn`) cannot silently disarm when a new row-level delete guard is added.
