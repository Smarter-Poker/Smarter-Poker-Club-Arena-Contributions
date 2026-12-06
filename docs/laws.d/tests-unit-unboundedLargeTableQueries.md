# tests/unit/unboundedLargeTableQueries.law.test.ts

Client queries against high-cardinality tables must declare an explicit row bound (.limit, .range, .single, .maybeSingle, or head: true), ratcheting legacy sites down-only.
