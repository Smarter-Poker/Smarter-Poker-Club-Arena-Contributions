/** The table-side tournament information panel's ranking table, in the real painted console. */
import '../../../../src/components/tournament/TournamentInfoPanel.css';
import { SpadeConsole } from '../../../../src/components/console/SpadeConsole';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function InfoPanelFamily({ noted }: FamilyProps) {
  return (
    <div className="tip__scrim" role="presentation">
      <section className="tip" role="dialog" aria-label="Tournament Information">
        <SpadeConsole
          onClose={() => {}}
          as="div"
          className="tip__console"
          eyebrow="Friday Fight Night"
          title="Tournament"
          pill="Lv 7"
          pillInk="blue"
          foot="foot"
        >
          <Surface id="info-panel-ranking">
            <table className="tip__table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Player</th>
                  <th className="tip__num">Chips</th>
                  <th className="tip__num">KO</th>
                </tr>
              </thead>
              <tbody>
                {NAMES.map((name, i) => (
                  <tr key={name}>
                    <td>{i + 1}</td>
                    <td className="tip__name">
                      {mark(noted, 12)}
                      {name}
                    </td>
                    <td className="tip__num">1.23M</td>
                    <td className="tip__num">3</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Surface>
        </SpadeConsole>
      </section>
    </div>
  );
}
