# tests/a-native-proof-socket-fits-the-runner.law.test.ts

Every native Postgres proof that puts its throwaway database under the checkout's work/ folder keeps its Unix socket path within 107 characters at the hosted runner's checkout path, so a proof that passes locally can start PostgreSQL in CI (found 2026-11-29: hc-weekend- came to 108).
