import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it } from 'vitest';
import { DailyRewardsNav } from '../../src/components/daily-bonus/DailyRewardsNav';

it('opens Daily Bonus from a monthly ledger and returns to Challenges under the Arena base', () => {
  render(
    <MemoryRouter
      basename="/hub/club-arena"
      initialEntries={['/hub/club-arena/challenges/monthly']}
    >
      <Routes>
        <Route path="challenges/:cycle?" element={<DailyRewardsNav current="challenges" />} />
        <Route path="bonuses" element={<DailyRewardsNav current="bonuses" />} />
      </Routes>
    </MemoryRouter>
  );
  const bonus = screen.getByRole('link', { name: 'Daily Bonus' });
  expect(bonus.getAttribute('href')).toBe('/hub/club-arena/bonuses');
  fireEvent.click(bonus);
  expect(screen.getByRole('link', { current: 'page' }).textContent).toBe('Daily Bonus');
  fireEvent.click(screen.getByRole('link', { name: 'Challenges' }));
  expect(screen.getByRole('link', { current: 'page' }).textContent).toBe('Challenges');
});
