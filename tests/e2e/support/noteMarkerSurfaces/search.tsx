/** Search: a player result card, as SearchPage prints it. */
import '../../../../src/components/lobby/ArenaWorkspace.css';
import '../../../../src/components/ops/ArenaOps.css';
import styles from '../../../../src/pages/SearchPage.module.css';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function SearchFamily({ noted }: FamilyProps) {
  return (
    <main className={`${styles.page} arena-workspace`}>
      <Surface id="search-player">
        <div className={styles.results}>
          <section className={styles.group}>
            {NAMES.map((name, i) => (
              <article key={name} className={`${styles.card} arena-ledger-row`} data-kind="player">
                <button className={styles.cardPrimary} type="button">
                  <span className={styles.avatar}>
                    <img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
                    <i className={styles.presence} data-status="online" aria-hidden="true" />
                  </span>
                  <span className={styles.copy}>
                    <span className={styles.titleRow}>
                      <strong>
                        {mark(noted)}
                        {name}
                      </strong>
                      {i === 0 && (
                        <span className={styles.kindPill} data-kind="friend">
                          friend
                        </span>
                      )}
                    </span>
                    <span className={styles.subRow}>
                      @{name.toLowerCase()}
                      {' · '}Playing Now · Midway 1/2
                    </span>
                  </span>
                </button>
                <div className={`${styles.actions} arena-switch`}>
                  <button type="button">Add Friend</button>
                  <button className={styles.primaryAction} type="button">
                    Message
                  </button>
                </div>
              </article>
            ))}
          </section>
        </div>
      </Surface>
    </main>
  );
}
