# tests/unit/postgrestFilterSanitization.law.test.ts

No PostgREST `.or(...)` filter in `src/` interpolates unsanitized dynamic values or raw string concatenation, and every client `.select(...)` query on large growing tables bounds its result set with `.limit()`, `.range()`, `.single()`, `.maybeSingle()`, or `head: true`.
