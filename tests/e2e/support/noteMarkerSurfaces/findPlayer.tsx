/**
 * Find A Player: the suggestion list and the result rows, as FindPlayerModal
 * prints them inside the real painted console on its real module stylesheet.
 */
import styles from '../../../../src/components/modals/FindPlayerModal.module.css';
import { SpadeConsole } from '../../../../src/components/console/SpadeConsole';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function FindPlayerFamily({ noted }: FamilyProps) {
  return (
    <div className={styles.overlay}>
      <div className={styles.modalContainer} role="dialog" aria-modal="true">
        <div className={styles.scrollBody}>
          <SpadeConsole
            onClose={() => {}}
            as="div"
            className={styles.console}
            title="Find A Player"
            pill="2 Found"
            pillInk="blue"
            plates={{
              secondary: { label: 'Access Rules', onClick: () => {} },
              primary: { label: 'Search', ink: 'white', onClick: () => {} },
            }}
          >
            <Surface id="find-suggestion">
              <div className={styles.suggestList} role="listbox" aria-label="Suggested Players">
                {NAMES.map((name, index) => (
                  <button
                    key={name}
                    type="button"
                    role="option"
                    aria-selected={index === 0}
                    className={styles.suggestRow}
                  >
                    <span
                      className={`${styles.rowName} ${index === 0 ? 'sc-ink--white' : 'sc-ink--silver'}`}
                    >
                      {mark(noted)}
                      {name}
                    </span>
                    <span className={`sc-label sc-ink--muted ${styles.rowAside}`}>
                      @{name.toLowerCase()}
                    </span>
                  </button>
                ))}
              </div>
            </Surface>
            <Surface id="find-result">
              <div className={styles.results}>
                <div className={styles.resultList}>
                  {NAMES.map((name) => (
                    <article key={name} className={styles.player}>
                      <button className={styles.playerHeader}>
                        <span className={`${styles.rowName} sc-ink--silver`}>
                          {mark(noted)}
                          {name}
                        </span>
                        <span className={`sc-label sc-ink--muted ${styles.rowAside}`}>
                          @{name.toLowerCase()}
                        </span>
                        <span className={`sc-label ${styles.rowAside} sc-ink--green`}>
                          Playing Now
                        </span>
                      </button>
                    </article>
                  ))}
                </div>
              </div>
            </Surface>
          </SpadeConsole>
        </div>
      </div>
    </div>
  );
}
