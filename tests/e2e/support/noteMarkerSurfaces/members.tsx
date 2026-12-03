/** Player Management: the real MemberRow card on the roster's real stylesheets. */
import '../../../../src/components/lobby/ArenaWorkspace.css';
import { MemberRow } from '../../../../src/pages/ClubMembersPage';
import type { RosterMember } from '../../../../src/services/ClubRosterService';
import { NAMES, Surface, idFor, type FamilyProps } from './shared';

const COLUMNS = new Set(['fees', 'activity']) as Parameters<typeof MemberRow>[0]['columns'];

export default function MembersFamily({ noted }: FamilyProps) {
  return (
    <div className="club-members-page arena-workspace members-simple">
      <Surface id="member-card">
        <div className="members-list" role="list">
          {NAMES.map((name, i) => (
            <MemberRow
              key={name}
              member={
                {
                  user_id: idFor(noted, i),
                  management_club_id: 'club',
                  home_club_id: 'club',
                  home_club_name: 'Kings Club',
                  player_number: '100234',
                  alias: name,
                  username: name.toLowerCase() + 'x',
                  display_name: name,
                  avatar_url: null,
                  role: 'player',
                  role_rank: 1,
                  is_online: true,
                  is_seated: false,
                  total_fees: 1234.5,
                  total_fees_text: '1234.50',
                  upline_user_id: 'up',
                  upline_name: 'Upline_Agent_Name_Here',
                  can_view_financials: true,
                  last_login: '2026-11-30T10:00:00Z',
                } as unknown as RosterMember
              }
              position={i + 1}
              total={2}
              query=""
              onOpen={() => {}}
              selectable={false}
              simpleMode
              showColumns
              selected={false}
              onSelect={() => {}}
              columns={COLUMNS}
              winLossUnavailable={false}
            />
          ))}
        </div>
      </Surface>
    </div>
  );
}
