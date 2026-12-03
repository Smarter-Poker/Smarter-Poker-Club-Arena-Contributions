/** The table's friend invite picker rows, as OnlineFriendInvitePicker prints them. */
import '../../../../src/components/table/OnlineFriendInvitePicker.css';
import PlayerAvatar from '../../../../src/components/avatars/PlayerAvatar';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function InvitePickerFamily({ noted }: FamilyProps) {
  return (
    <div style={{ padding: 12 }}>
      <Surface id="invite-picker">
        <div className="friend-invite-picker">
          <div className="friend-invite-picker__list" role="list">
            {NAMES.map((name) => (
              <div key={name} className="friend-invite-picker__row" role="listitem">
                <div className="friend-invite-picker__avatar-wrap">
                  <PlayerAvatar name={name} size="sm" presenceStatus="online" showPresence />
                </div>
                <div className="friend-invite-picker__meta">
                  <span className="friend-invite-picker__name">
                    {mark(noted)}
                    {name}
                  </span>
                  <span className="friend-invite-picker__sub">
                    <span
                      className="friend-invite-picker__dot friend-invite-picker__dot--online"
                      aria-hidden="true"
                    />
                    <span>Online</span>
                    <span className="friend-invite-picker__sep" aria-hidden="true">
                      /
                    </span>
                    <span>Friend</span>
                  </span>
                </div>
                <button type="button" className="friend-invite-picker__invite-btn">
                  Invite
                </button>
              </div>
            ))}
          </div>
        </div>
      </Surface>
    </div>
  );
}
