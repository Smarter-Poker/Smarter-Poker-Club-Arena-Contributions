/**
 * The player record's hooks name every value they read (2026-12-01).
 *
 * Client ESLint runs only at commit, where a react-hooks/exhaustive-deps
 * warning passes, so these files had collected stale-closure warnings: the
 * kind of defect behind Player Management's refresh bugs. They were cleared
 * without changing behaviour (pure helpers moved to module scope, a stable
 * callback read through a ref, a redundant dependency dropped, cleanup
 * counters held in locals). This keeps them at zero in every CI build.
 */
import { ESLint } from 'eslint';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const FILES = [
  'src/pages/MemberManagementPage.tsx',
  'src/pages/PlayerStatisticsPage.tsx',
  'src/components/club/MemberAssignAgent.tsx',
  'src/components/club/MemberCreditEditor.tsx',
  'src/hooks/useProfileAccountSync.ts',
];

it('has no react-hooks dependency warnings', { timeout: 120_000 }, async () => {
  const eslint = new ESLint({ cwd: join(__dirname, '..', '..') });
  const results = await eslint.lintFiles(FILES);
  const hookFindings = results.flatMap((result) =>
    result.messages
      .filter((message) => message.ruleId === 'react-hooks/exhaustive-deps')
      .map((message) => `${result.filePath.split('/src/')[1]}:${message.line} ${message.message}`)
  );
  expect(hookFindings).toEqual([]);
});
