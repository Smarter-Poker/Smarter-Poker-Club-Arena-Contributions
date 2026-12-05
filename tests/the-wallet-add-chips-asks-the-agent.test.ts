/**
 * Owner, 2026-12-05, on the wallet:
 *  - "all of these clickable words at the top should not be there, remove them."
 *  - "the add chips button should open up to a message to the users upline
 *    agent ... with 'I would like to add some more chips please' in ghost
 *    writing, that they can touch to add or type there own message."
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getArenaSectionNavigation } from '../src/config/arenaSectionNavigation';
import { addChipsMessagePath, ADD_CHIPS_SUGGESTION } from '../src/services/AddChipsRequest';

const PAGE = readFileSync('src/pages/PlayerWalletPage.tsx', 'utf8');

describe('the wallet', () => {
  it('prints no Rewards Circuit rail above the wallet; its siblings keep it', () => {
    expect(getArenaSectionNavigation('/wallet')).toBeNull();
    expect(getArenaSectionNavigation('/wallet/')).toBeNull();
    expect(getArenaSectionNavigation('/rakeback')?.items.map((i) => i.path)).toContain('/wallet');
  });

  it('Add Chips opens the upline agent thread with the request as ghost text', () => {
    expect(ADD_CHIPS_SUGGESTION).toBe('I Would Like To Add Some More Chips Please');
    const path = addChipsMessagePath('agent-1');
    const params = new URLSearchParams(path.split('?')[1]);
    expect(path.startsWith('/messages?')).toBe(true);
    expect(params.get('recipientId')).toBe('agent-1');
    expect(params.get('suggest')).toBe(ADD_CHIPS_SUGGESTION);
    expect(PAGE).toContain('await readUplineAgentId(user.id, currentClubId)');
    expect(PAGE).toContain('if (agentId) navigate(addChipsMessagePath(agentId));');
    // A member with no agent still reaches the club cashier.
    expect(PAGE).toContain('else navigate(`/clubs/${currentClubId}/cashier`);');
  });
});
