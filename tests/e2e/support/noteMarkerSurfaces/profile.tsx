/** The public profile header, as PublicProfilePage prints it. */
import '../../../../src/components/lobby/ArenaWorkspace.css';
import '../../../../src/components/ops/ArenaOps.css';
import styles from '../../../../src/pages/PublicProfilePage.module.css';
import PlayerAvatar from '../../../../src/components/avatars/PlayerAvatar';
import { NAMES, Surface, openableMark, type FamilyProps } from './shared';

export default function ProfileFamily({ noted }: FamilyProps) {
  return (
    <>
      {NAMES.map((name) => (
        <Surface key={name} id="profile-header">
          <article className={`${styles.publicProfilePage} arena-workspace`}>
            <header className={`${styles.publicProfileHeader} arena-case arena-ops-case`}>
              <div className={styles.profileHero}>
                <PlayerAvatar name={name} size="xl" showPresence={false} showLevelBadge level={1} />
                <h1 className={styles.profileUsername}>
                  {name}
                  {openableMark(noted, 18, styles.profileNoteMark)}
                </h1>
                <span className={styles.profileHandle}>Player #100234</span>
                <div className={styles.profileBadges}>
                  <span className={styles.vipBadge}>VIP</span>
                </div>
              </div>
            </header>
          </article>
        </Surface>
      ))}
    </>
  );
}
