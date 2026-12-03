/** The profile page's friend list panel rows, as FriendListPanel prints them. */
import styles from '../../../../src/components/social/FriendListPanel.module.css';
import PlayerAvatar from '../../../../src/components/avatars/PlayerAvatar';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function FriendPanelFamily({ noted }: FamilyProps) {
  return (
    <div style={{ padding: 12 }}>
      <Surface id="friend-panel">
        <div className={styles.panel}>
          <div className={styles.list}>
            {NAMES.map((name) => (
              <div key={name} className={styles.friendRow}>
                <PlayerAvatar
                  name={name}
                  size="md"
                  presenceStatus="playing"
                  isPlaying
                  showPresence
                />
                <div className={styles.info}>
                  <span className={styles.name}>
                    {mark(noted)}
                    {name}
                  </span>
                  <span className={styles.playing}>Midway 1/2 No Limit Hold'em</span>
                </div>
                <div className={styles.actions}>
                  <button className={styles.iconBtn} title="Message" aria-label="Message"></button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label="Invite To Table"
                  ></button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Surface>
    </div>
  );
}
