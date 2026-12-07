/**
 * MY NOTES ON PLAYER STATS (2026-12-06, Smarter HUD wave 3).
 *
 * The second door to My Notes (the first is the HUD Notes tab at a table): every opponent the signed-in
 * player has noted or tagged, searchable by name and tag. The player's own notes only, mounted only on the
 * player's own Player Stats page. The list opens on a tap, so the page reads no notes until it is asked.
 *
 * It also carries the key to the help page, What Is The Smarter HUD (/smarter-hud).
 *
 * #SmarterDesign: an arena-case with an arena-section-title and one arena-switch key; the list inside is
 * the HUD's own My Notes list (HudMyNotes) in its own dark host.
 */
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { HudMyNotes } from '../hud/HudMyNotes';
import './MyNotesCard.css';

export interface MyNotesCardProps {
  viewerId: string;
}

export default function MyNotesCard({ viewerId }: MyNotesCardProps) {
  const titleId = useId();
  const listId = useId();
  const [open, setOpen] = useState(false);
  return (
    <section className="arena-case stats-mynotes" aria-labelledby={titleId}>
      <h2 className="arena-section-title" id={titleId}>
        <span className="stats-mynotes__name">My Notes</span>
        <small>Private To You</small>
      </h2>
      <div className="arena-switch stats-mynotes__actions">
        <button
          type="button"
          className="stats-mynotes__open"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((was) => !was)}
        >
          {open ? 'Hide My Notes' : 'Open My Notes'}
        </button>
        {/* What Is The Smarter HUD (2026-12-06): every number in one plain sentence. */}
        <Link to="/smarter-hud">What Is The Smarter HUD</Link>
      </div>
      {open && (
        <div className="hud-mynotes-host stats-mynotes__list" id={listId}>
          <HudMyNotes viewerId={viewerId} />
        </div>
      )}
    </section>
  );
}
