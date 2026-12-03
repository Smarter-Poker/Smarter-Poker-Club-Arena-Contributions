/**
 * The operator's Seated Players list. TableOperationsPanel styles it inline,
 * so the same style objects are printed here.
 */
import { NAMES, Surface, openableMark, type FamilyProps } from './shared';

const styles = {
  playerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '8px 10px',
    background: 'rgba(255,255,255,0.03)',
    borderRadius: '8px',
    marginBottom: '6px',
  },
  playerInfo: { display: 'flex', alignItems: 'center', gap: '8px' },
  playerAvatar: {
    width: '28px',
    height: '28px',
    borderRadius: '50%',
    background: 'rgba(139,92,246,0.2)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '12px',
    color: '#8b5cf6',
  },
  playerName: { fontSize: '13px', color: '#fff' },
  playerStack: { fontSize: '12px', color: '#aaa' },
  kickBtn: {
    background: 'rgba(239,68,68,0.1)',
    color: '#ef4444',
    border: '1px solid rgba(239,68,68,0.2)',
    borderRadius: '6px',
    padding: '4px 10px',
    fontSize: '11px',
    cursor: 'pointer',
  },
} as const;

export default function OpsFamily({ noted }: FamilyProps) {
  return (
    <div style={{ padding: 16 }}>
      <Surface id="ops-seated">
        {NAMES.map((name, i) => (
          <div key={name} data-row style={styles.playerRow}>
            <div style={styles.playerInfo}>
              <div data-cell style={styles.playerAvatar}>
                {name.charAt(0).toUpperCase()}
              </div>
              <div>
                <div data-name style={styles.playerName}>
                  Seat {i + 3}: {openableMark(noted, 12)}
                  {name}
                </div>
                <div data-cell style={styles.playerStack}>
                  Stack: 1,250.50
                </div>
              </div>
            </div>
            <button data-cell style={styles.kickBtn}>
              Kick
            </button>
          </div>
        ))}
      </Surface>
    </div>
  );
}
