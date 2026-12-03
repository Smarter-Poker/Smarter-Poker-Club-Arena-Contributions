import './LobbyGameSections.css';
import { GAME_SECTION_LABELS } from './gameTypeTabs';
import { useFitText } from './game-cards/useFitText';

export type LobbyGameSection = 'cash' | 'tournaments';

function SectionButton({
  section,
  label,
  expanded,
  onToggle,
}: {
  section: LobbyGameSection;
  label: string;
  expanded: boolean;
  onToggle: (section: LobbyGameSection) => void;
}) {
  const textRef = useFitText<HTMLSpanElement>(label);
  return (
    <button
      type="button"
      className="lobby-game-sections__button"
      aria-expanded={expanded}
      aria-controls="lobby-game-section-controls"
      onClick={() => {
        if (!expanded) onToggle(section);
      }}
    >
      <span className="lobby-game-sections__well">
        <span ref={textRef}>{label}</span>
      </span>
    </button>
  );
}

export default function LobbyGameSections({
  selected,
  onToggle,
}: {
  selected: LobbyGameSection | null;
  onToggle: (section: LobbyGameSection) => void;
}) {
  return (
    <div className="lobby-game-sections" aria-label="Choose Your Games">
      <SectionButton
        section="cash"
        label={GAME_SECTION_LABELS.cash}
        expanded={selected === 'cash'}
        onToggle={onToggle}
      />
      <SectionButton
        section="tournaments"
        label={GAME_SECTION_LABELS.tournaments}
        expanded={selected === 'tournaments'}
        onToggle={onToggle}
      />
    </div>
  );
}
