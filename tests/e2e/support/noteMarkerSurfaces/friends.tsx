/** Friends: a friend row and a request row, as FriendsPage prints them. */
import '../../../../src/components/lobby/ArenaWorkspace.css';
import '../../../../src/components/ops/ArenaOps.css';
import '../../../../src/pages/FriendsPage.css';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

const Avatar = ({ name }: { name: string }) => (
  <span className="friend-avatar" aria-hidden="true">
    <span>{name.charAt(0)}</span>
  </span>
);

export default function FriendsFamily({ noted }: FamilyProps) {
  return (
    <main className="friends-page arena-workspace">
      <Surface id="friend-row">
        <section className="friend-group">
          <h3 className="arena-section-title">Online</h3>
          <div className="friend-group-list">
            {NAMES.map((name) => (
              <article className="friend-row arena-ledger-row" key={name}>
                <button className="friend-profile" type="button">
                  <Avatar name={name} />
                  <span className="friend-copy">
                    <strong>
                      {mark(noted)}
                      {name}
                    </strong>
                    <small>Online Now</small>
                  </span>
                </button>
                <div className="friend-actions arena-switch">
                  <button className="is-primary" type="button">
                    Message
                  </button>
                  <button type="button">Challenge</button>
                  <button className="is-danger" type="button">
                    Remove
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      </Surface>
      <Surface id="friend-request">
        <div className="friends-request-list">
          {NAMES.map((name) => (
            <article className="friends-request-row arena-ledger-row" key={name}>
              <button className="friends-request-profile" type="button">
                <Avatar name={name} />
                <span>
                  <strong>
                    {mark(noted)}
                    {name}
                  </strong>
                  <small>Wants To Connect</small>
                </span>
              </button>
              <div className="friends-request-actions arena-switch">
                <button className="is-accept" type="button">
                  Accept
                </button>
                <button type="button">Decline</button>
              </div>
            </article>
          ))}
        </div>
      </Surface>
    </main>
  );
}
