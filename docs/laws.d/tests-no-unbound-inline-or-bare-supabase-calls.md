# tests/no-unbound-inline-or-bare-supabase-calls.law.test.ts

No file under src/ discards PostgREST errors via inline `(await supabase.(rpc|from)(...)).data` or bare `await supabase.(rpc|from)(...);` statements.
