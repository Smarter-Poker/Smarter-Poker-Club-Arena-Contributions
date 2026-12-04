# tests/the-client-certificate-keeps-its-log.law.test.ts

Post-Deploy E2E's "Run the specs that need a deployed page" step is bounded below the client job deadline, so an overrun fails that step by name with its log kept and the cleanup and verdict steps after it still run, instead of a job-deadline cancellation that discards everything.
