import { Link } from 'react-router-dom';
import './DailyRewardsNav.css';

export function DailyRewardsNav({ current }: { current: 'challenges' | 'bonuses' }) {
  return (
    <nav className="arena-switch daily-rewards-nav" aria-label="Daily Rewards">
      <Link to="/challenges" aria-current={current === 'challenges' ? 'page' : undefined}>
        Challenges
      </Link>
      <Link to="/bonuses" aria-current={current === 'bonuses' ? 'page' : undefined}>
        Daily Bonus
      </Link>
    </nav>
  );
}
