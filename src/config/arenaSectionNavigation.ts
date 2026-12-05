export interface ArenaSectionItem {
  label: string;
  path: string;
}

export interface ArenaSectionNavigation {
  id: 'account' | 'community' | 'play' | 'rewards' | 'support' | 'union';
  label: string;
  items: ArenaSectionItem[];
}

const PLAY_ITEMS: ArenaSectionItem[] = [
  { label: 'Overview', path: '/play' },
  { label: 'Tournaments', path: '/tournaments' },
  { label: 'Results', path: '/tournament-results' },
  { label: 'Hands', path: '/hand-history' },
  { label: 'Sessions', path: '/session-history' },
  { label: 'Leaderboards', path: '/leaderboard' },
];

/* Unions is appended by getArenaSectionNavigation, not listed here, because
   the entry depends on the account: Dan 2026-09-05, "(AND THIS PAGE SHOULD BE
   HIDDEN TO EVERYONE EXECPT ME: .../unions)". The rail is a pure function of
   the path plus what the caller knows, so the caller passes the answer. */
const COMMUNITY_ITEMS: ArenaSectionItem[] = [
  { label: 'Overview', path: '/community' },
  { label: 'Discover', path: '/search' },
  { label: 'Friends', path: '/friends' },
  { label: 'Messages', path: '/messages' },
];

const REWARD_ITEMS: ArenaSectionItem[] = [
  { label: 'Overview', path: '/rewards' },
  { label: 'Wallet', path: '/wallet' },
  { label: 'Transactions', path: '/transactions' },
  { label: 'VIP', path: '/vip' },
  { label: 'Rakeback', path: '/rakeback' },
  { label: 'Promotions', path: '/promotions' },
  { label: 'Bonuses', path: '/bonuses' },
  { label: 'Achievements', path: '/achievements' },
  { label: 'Challenges', path: '/challenges' },
  { label: 'Marketplace', path: '/marketplace' },
];

const ACCOUNT_ITEMS: ArenaSectionItem[] = [
  { label: 'Profile', path: '/profile' },
  { label: 'Settings', path: '/settings' },
  { label: 'Notifications', path: '/notifications' },
];

const SUPPORT_ITEMS: ArenaSectionItem[] = [
  { label: 'Help Center', path: '/help' },
  { label: 'Legal Center', path: '/legal' },
  { label: 'Fair Gaming', path: '/legal/fair-gaming' },
  { label: 'Terms', path: '/legal/tos' },
  { label: 'Privacy', path: '/legal/privacy' },
  { label: 'Promotion Rules', path: '/legal/promotions' },
];

function cleanPath(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

function isWithin(pathname: string, roots: readonly string[]): boolean {
  const current = cleanPath(pathname);
  return roots.some((root) => current === root || current.startsWith(`${root}/`));
}

/**
 * Secondary navigation belongs to a route family, not to every page.
 * Club routes already own a fixed, club-aware rail; immersive table routes
 * bypass AppLayout; Notifications deliberately remains flush to the header.
 */
/** What the caller knows that a path alone cannot say. */
export interface ArenaSectionOptions {
  /** fn_can_create_union said yes for this account (see useCanCreateUnion). */
  canCreateUnion?: boolean;
  /**
   * fn_can_i_operate_the_union_network said yes (see useCanOperateUnionNetwork).
   * Absent an explicit yes the union destinations are not offered - the same
   * fail-closed rule canCreateUnion follows.
   */
  canOperateUnionNetwork?: boolean;
  /**
   * ca_can_oversee_union explicitly admitted this player to the operational
   * and financial workspace for the union named by the current route.
   */
  canOverseeCurrentUnion?: boolean;
  /**
   * fn_is_union_operator explicitly admitted this player to Table Management
   * for the union named by the current route.
   */
  canManageCurrentUnionGames?: boolean;
}

export function getArenaSectionNavigation(
  pathname: string,
  opts?: ArenaSectionOptions
): ArenaSectionNavigation | null {
  const current = cleanPath(pathname);

  // A tournament lobby owns its own tabs; Play Records belongs to history.
  if (current.startsWith('/tournaments/')) return null;

  // THE WALLET OPENS ON THE WALLET (owner, 2026-12-05): "all of these
  // clickable words at the top should not be there, remove them." The wallet
  // is reached from the header's wallet button and carries its own tabs and
  // doors (Rakeback, Challenges, Bonuses, Promotions on Earn; History on the
  // dock), so the Rewards Circuit rail is not printed above it. Its sibling
  // pages keep the rail, and it still lists Wallet.
  if (isWithin(current, ['/wallet'])) return null;

  if (
    isWithin(current, [
      '/play',
      '/tournaments',
      '/tournament-results',
      '/hand-history',
      '/session-history',
      '/leaderboard',
    ])
  ) {
    return { id: 'play', label: 'Play Records', items: PLAY_ITEMS };
  }

  if (isWithin(current, ['/community', '/search', '/friends', '/messages'])) {
    return {
      id: 'community',
      label: 'Community',
      items: opts?.canOperateUnionNetwork
        ? [...COMMUNITY_ITEMS, { label: 'Unions', path: '/unions' }]
        : COMMUNITY_ITEMS,
    };
  }

  if (
    isWithin(current, [
      '/wallet',
      '/rewards',
      '/transactions',
      '/vip',
      '/rakeback',
      '/promotions',
      '/bonuses',
      '/achievements',
      '/challenges',
      '/marketplace',
    ])
  ) {
    return { id: 'rewards', label: 'Rewards Circuit', items: REWARD_ITEMS };
  }

  // A public player's `/profile/:userId` is a community destination, not an
  // account-control surface. Showing the Player Identity rail there selected
  // "Profile" even though that link opens the viewer's own profile.
  if (current === '/profile' || isWithin(current, ['/settings'])) {
    return { id: 'account', label: 'Player Identity', items: ACCOUNT_ITEMS };
  }

  if (isWithin(current, ['/help', '/legal'])) {
    return { id: 'support', label: 'Support & Rules', items: SUPPORT_ITEMS };
  }

  const unionMatch = current.match(/^\/unions\/([^/]+)/);
  if (current === '/unions' || current === '/unions/create') {
    return {
      id: 'union',
      label: 'Union Network',
      items: [
        /* Directory and Create Union are both allowlisted doors (Dan
           2026-09-04, 2026-09-05). The rail is a pure function of the path, so
           the caller passes what it knows; absent an explicit yes, neither
           entry is offered - a link to a page that redirects is worse than no
           link. */
        ...(opts?.canOperateUnionNetwork ? [{ label: 'Directory', path: '/unions' }] : []),
        ...(opts?.canCreateUnion ? [{ label: 'Create Union', path: '/unions/create' }] : []),
      ],
    };
  }
  if (unionMatch) {
    const unionId = unionMatch[1];
    const gamesPath = `/unions/${unionId}/games`;
    const items: ArenaSectionItem[] = [
      /* A club member can reach /unions/:id/games without being allowed into
         the directory, so this entry follows the same allowlist rather than
         offering a link that would redirect them straight back out. */
      ...(opts?.canOperateUnionNetwork ? [{ label: 'Directory', path: '/unions' }] : []),
      { label: 'Overview', path: `/unions/${unionId}` },
      { label: 'Games', path: gamesPath },
    ];
    // A route shape is not authorization. Only explicit, per-union answers may
    // expose the guarded workspaces, and the two database predicates remain
    // separate because Table Management deliberately has the narrower gate.
    if (opts?.canOverseeCurrentUnion) {
      items.push({ label: 'Operations', path: `/unions/${unionId}/operations` });
      if (opts?.canManageCurrentUnionGames) {
        items.push({
          label: 'Table Management',
          path: `/unions/${unionId}/table-management`,
        });
      }
      items.push(
        { label: 'Union Data', path: `/unions/${unionId}/data` },
        { label: 'Statements', path: `/unions/${unionId}/statements` },
        { label: 'Settlement', path: `/unions/${unionId}/settlement` },
        /* CLUB AND UNION DIAMOND COSTS (2026-09-22): the union's back office
           trial, paid access, sponsorship of its clubs and receipts. Behind
           the same oversight gate as statements and settlement. */
        { label: 'Diamond Costs', path: `/unions/${unionId}/diamond-costs` }
      );
    } else if (opts?.canManageCurrentUnionGames) {
      items.push({
        label: 'Table Management',
        path: `/unions/${unionId}/table-management`,
      });
    }
    return {
      id: 'union',
      label: 'Union Network',
      items,
    };
  }

  return null;
}

/** Pick one current item even when parent and child paths both match. */
export function getActiveArenaSectionPath(
  pathname: string,
  items: readonly ArenaSectionItem[]
): string | null {
  const current = cleanPath(pathname);
  return (
    items
      .filter(({ path }) => current === path || current.startsWith(`${path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0]?.path || null
  );
}
