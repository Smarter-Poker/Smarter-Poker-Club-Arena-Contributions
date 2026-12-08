import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LegacyRewardArchive } from './LegacyRewardArchive';
import { StudyTool } from './StudyTool';
import { publicOrigin } from '../../lib/appBase';
import { readClubContextParam, withClubContext } from '../../utils/clubScopedPath';
import {
  assetRoot,
  titleCopy,
  type Action,
  type Award,
  type Catalog,
  type Pilot,
} from './memberRewards';

interface Props {
  state: Pilot;
  catalog: Catalog;
  wallet?: boolean;
  modal?: boolean;
  onClose?: () => void;
  busy: boolean;
  error: string;
  act: (
    action: Action,
    args: { p_item?: string; p_objective?: number; p_answer?: string }
  ) => Promise<void>;
  refresh: () => void;
}
function Art({ item, large = false }: { item: Award; large?: boolean }) {
  return (
    <img
      className={large ? 'mr-art' : 'mr-icon'}
      src={assetRoot + item.art + '.webp'}
      alt={item.label}
      decoding="async"
    />
  );
}
function weekMilestone(n: number) {
  return n < 30 ? 30 : n < 60 ? 60 : n < 100 ? 100 : 365 * (Math.floor(n / 365) + 1);
}
export function MemberRewardCard({
  state,
  catalog,
  wallet,
  modal,
  onClose,
  busy,
  error,
  act,
  refresh,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<'today' | 'calendar' | 'history'>('today');
  const location = useLocation();
  const clubParam = readClubContextParam(location.search);
  const [choice, setChoice] = useState('');
  const [objective, setObjective] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [details, setDetails] = useState<Award | null>(null);
  const [engraving, setEngraving] = useState(state.day);
  const dialogArt = useRef<HTMLDialogElement>(null);
  const owner = catalog.index;
  const award = (id: string) => owner.find((row) => row.id === id);
  const items = (ids: string[] | undefined) =>
    (ids || []).map(award).filter((x): x is Award => Boolean(x));
  useEffect(() => {
    const el = dialog.current;
    if (modal && el && !el.open) el.showModal();
    return () => {
      if (el?.open) el.close();
    };
  }, [modal]);
  useEffect(() => {
    const el = dialogArt.current;
    if (details && el && !el.open) el.showModal();
    return () => {
      if (el?.open) el.close();
    };
  }, [details]);
  const receipt = state.receipt;
  const available = items(state.choices),
    recorded = items(receipt?.items);
  const chosen = available.find((i) => i.id === choice) ?? available[0];
  const mission = state.lane === 'missions';
  const badge = award('mission-seal');
  const earned = recorded.find((i) => i.kind === 'Lifetime Milestone') || recorded[0];
  const hero = (state.claimed ? earned : undefined) || (mission ? badge : chosen);
  const dayNumber = state.day.toLocaleString('en-US');
  const tasks = state.tasks || [];
  const credited = (state.diamonds || receipt?.diamonds || 0) > 0;
  const reason = receipt?.date === state.date ? receipt.fundingReason : null;
  const pending = mission && !credited && reason === 'issuer_unavailable';
  let receiptStatus = '';
  if (pending) receiptStatus = 'Mission Progress Saved · Diamond Payout Pending';
  else if (reason === 'rolling_cap')
    receiptStatus = 'Mission Progress Saved · Rolling Diamond Limit Reached';
  else if (reason && reason !== 'funded')
    receiptStatus = 'Mission Progress Saved · Diamond Funding Unavailable';
  const fundingStatus = credited
    ? 'Daily Mission Payout Recorded · 4 Diamonds'
    : receiptStatus ||
      (state.funded
        ? 'Eligible Mission Payout · 4 Diamonds'
        : 'Diamond Funding Is Unavailable For This Reward Date');
  const sealOnly = tasks.some((t) => t.completed && t.source && t.source !== 'daily_v1');
  const active = tasks.find((t) => t.index === objective && !t.completed);
  const closeArt = () => setDetails(null);
  const openTitle = wallet ? 'Wallet Earnings' : mission ? 'Daily Missions' : 'Club Arena Check-In';
  const objectButton = (item: Award, earnedOn?: number) => (
    <button
      key={item.id}
      type="button"
      className="mr-object"
      onClick={() => {
        setEngraving(earnedOn ?? state.day);
        setDetails(item);
      }}
    >
      <Art item={item} />
      <span>{item.label}</span>
    </button>
  );
  function goBack() {
    if (active) {
      setObjective(null);
      setNote('');
    } else if (view !== 'today') setView('today');
    else onClose?.();
  }
  async function submitAnswer(answer: string) {
    if (!active || !answer.trim()) return;
    await act('answer', { p_objective: active.index, p_answer: answer.trim() });
  }
  const funding = (
    <div className="mr-meters" aria-label="Mission Funding Limits">
      <div>
        <small>Rolling 7 Days</small>
        <b>{state.remaining7 ?? 0} Of 12 Left</b>
      </div>
      <div>
        <small>Rolling 30 Days</small>
        <b>{state.remaining30 ?? 0} Of 48 Left</b>
      </div>
    </div>
  );
  const content = (
    <section className="mr-panel" aria-label={openTitle}>
      <header className="mr-bar">
        <img
          className="mr-wordmark"
          src={assetRoot + 'interface/wordmark.webp'}
          alt="Smarter.Poker"
          width={125}
          height={32}
        />
        {modal && (
          <button aria-label="Close Reward" onClick={onClose}>
            ×
          </button>
        )}
      </header>
      <p className="mr-eyebrow">
        {wallet ? 'Wallet · Earn' : 'Chapter ' + state.chapter + ' · Day ' + dayNumber}
      </p>
      <h2>{openTitle}</h2>
      {error && (
        <div className="mr-error" role="alert">
          <p>{error}</p>
          <button type="button" disabled={busy} onClick={refresh}>
            Refresh Status
          </button>
        </div>
      )}
      {wallet ? (
        <>
          <div className="mr-hero">
            <div>
              <strong>Daily Mission Allowance</strong>
              <p>
                {credited
                  ? 'Your 4 Daily Mission Diamonds Have Been Recorded.'
                  : receiptStatus ||
                    (state.funded
                      ? 'A Qualifying Mission Completion Can Earn 4 Diamonds Today.'
                      : 'Your Seal And Collection Progress Are Available On Eligible Activities.')}
              </p>
            </div>
            {award('mission-diamonds') && <Art item={award('mission-diamonds')!} large />}
          </div>
          {funding}
          <Link className="mr-cta" to="/challenges">
            Open Daily Missions
          </Link>
          <Link className="mr-link" to="/bonuses">
            Club Arena Check-In
          </Link>
          <a className="mr-link" href={publicOrigin() + '/hub/daily-rewards?from=wallet'}>
            View World Hub Passport
          </a>
        </>
      ) : (
        <>
          <nav className="mr-tabs" aria-label="Reward Views">
            {(['today', 'calendar', 'history'] as const).map((x) => (
              <button
                key={x}
                type="button"
                aria-pressed={view === x}
                onClick={() => {
                  setView(x);
                  setObjective(null);
                }}
              >
                {x === 'today' ? 'Today' : x === 'calendar' ? 'Calendar' : 'Receipts'}
              </button>
            ))}
          </nav>
          {view === 'today' && (
            <>
              <div className="mr-hero">
                <div>
                  <small>
                    {state.claimed
                      ? 'Receipt Recorded'
                      : mission
                        ? 'Complete Two Objectives'
                        : 'Today’s Arena Reward'}
                  </small>
                  <strong>
                    {hero?.label || (mission ? 'Mission Seal' : 'Club Arena Rewards')}
                  </strong>
                  <p>
                    {state.claimed
                      ? 'Your Receipt Is Saved For This Reward Date.'
                      : mission
                        ? 'Choose Two Distinct Activities For Your Daily Seal.'
                        : state.eligible === false
                          ? 'Join A Club To Collect Arena Check-Ins.'
                          : chosen?.desc || 'Your Reward Is Being Prepared.'}
                  </p>
                </div>
                {hero && (
                  <button
                    className="mr-inspect"
                    aria-label={'Inspect ' + hero.label}
                    onClick={() => {
                      setEngraving(state.day);
                      setDetails(hero);
                    }}
                  >
                    <Art item={hero} large />
                  </button>
                )}
              </div>
              {!mission && !state.claimed && state.eligible !== false && (
                <>
                  {available.length > 1 && (
                    <fieldset className="mr-choice">
                      <legend>Choose One Reward</legend>
                      {available.map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          aria-pressed={chosen?.id === item.id}
                          onClick={() => setChoice(item.id)}
                        >
                          <Art item={item} />
                          {item.label}
                        </button>
                      ))}
                    </fieldset>
                  )}
                  <button
                    type="button"
                    className="mr-cta"
                    disabled={!chosen || busy}
                    onClick={() => chosen && act('claim', { p_item: chosen.id })}
                  >
                    {busy ? 'Checking…' : 'Claim ' + (chosen?.label || 'Reward')}
                  </button>
                </>
              )}
              {mission && (
                <>
                  {funding}
                  <p className="mr-caption">{fundingStatus}</p>
                  {pending && (
                    <button
                      className="mr-cta"
                      type="button"
                      disabled={busy}
                      onClick={() => act('claim', {})}
                    >
                      Retry Diamond Payout
                    </button>
                  )}
                  {sealOnly && !credited && !receiptStatus && state.funded && (
                    <p>
                      Your Outside Activity Counts Toward The Seal. Two Daily Mission Answers Can
                      Earn The Diamond Payout.
                    </p>
                  )}
                  <h3>Today’s Activities</h3>
                  {tasks.map((t) => (
                    <button
                      key={t.index}
                      className="mr-row"
                      type="button"
                      disabled={busy || t.completed}
                      onClick={() => {
                        setObjective(t.index);
                        setNote('');
                      }}
                    >
                      <span>{titleCopy(t.title)}</span>
                      <b>
                        {t.completed
                          ? t.source && t.source !== 'daily_v1'
                            ? 'Verified In ' + titleCopy(t.source) + ' · Seal Only'
                            : 'Verified'
                          : 'Open'}
                      </b>
                    </button>
                  ))}
                  {active && (
                    <section className="mr-task" aria-label="Mission Activity">
                      <h3>{titleCopy(active.prompt)}</h3>
                      {active.kind === 'note' ? (
                        <>
                          <label>
                            Hand Observation
                            <textarea
                              value={note}
                              maxLength={1200}
                              onChange={(e) => setNote(e.target.value)}
                            />
                          </label>
                          <button
                            className="mr-cta"
                            disabled={
                              busy || note.trim().length < 12 || !/\S\s+\S/.test(note.trim())
                            }
                            onClick={() => void submitAnswer(note)}
                          >
                            Submit Observation
                          </button>
                        </>
                      ) : (
                        active.options.map((option, i) => (
                          <button
                            className="mr-link"
                            type="button"
                            disabled={busy}
                            key={i}
                            onClick={() => void submitAnswer(option)}
                          >
                            {titleCopy(option)}
                          </button>
                        ))
                      )}
                      <button type="button" className="mr-link" onClick={goBack}>
                        Back To Activities
                      </button>
                    </section>
                  )}
                  <div className="mr-links">
                    <Link to={withClubContext('/challenges/weekly', clubParam)}>
                      Weekly Challenges
                    </Link>
                    <Link to={withClubContext('/challenges/monthly', clubParam)}>
                      Monthly Challenges
                    </Link>
                  </div>
                </>
              )}
              {state.claimed && receipt && (
                <section className="mr-ledger">
                  <h3>Confirmed Receipt</h3>
                  <p>
                    {receipt.date} · Day {receipt.day} · {receipt.diamonds || 0} Diamonds
                  </p>
                  {recorded.map((item) => objectButton(item, receipt?.day))}
                </section>
              )}
              {items(state.recognition).length > 0 && (
                <section className="mr-ledger">
                  <h3>Day {dayNumber} Recognition</h3>
                  {items(state.recognition).map((item) => objectButton(item, state.day))}
                </section>
              )}
              <p className="mr-caption">
                Next Recognition · Day {weekMilestone(state.day).toLocaleString('en-US')}
              </p>
            </>
          )}
          {view === 'calendar' && (
            <section>
              <h3>
                {mission ? 'Mission Rewards' : 'Club Arena Rewards'} · Chapter {state.chapter}
              </h3>
              <div className="mr-calendar">
                {catalog.arena.map((row, i) => {
                  const day = (state.chapter - 1) * 28 + i + 1;
                  const gallery = mission
                    ? [
                        owner.find(
                          (x) =>
                            x.group === 'missions' &&
                            x.kind === 'Lifetime Milestone' &&
                            x.firstDay === day
                        ) || badge,
                      ].filter((x): x is Award => Boolean(x))
                    : items(row.ids.map((id) => 'arena-' + id));
                  return (
                    <div key={day} className={state.slot === i + 1 ? 'mr-now' : ''}>
                      <small>Day {day}</small>
                      {gallery.map((item) => objectButton(item, day))}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {view === 'history' && (
            <section className="mr-ledger">
              <h3>Your Collection</h3>
              <div className="mr-calendar">{items(state.owned).map((i) => objectButton(i))}</div>
              <h3>Your Receipts</h3>
              {!mission && <LegacyRewardArchive />}
              {(state.history || []).length === 0 && (
                <p>Your Confirmed Rewards Will Appear Here.</p>
              )}
              {(state.history || []).map((row) => (
                <article key={row.date}>
                  <strong>
                    {row.date} · Day {row.day}
                  </strong>
                  <p>{row.diamonds || 0} Diamonds</p>
                  {mission && !row.diamonds && row.fundingReason === 'issuer_unavailable' && (
                    <p>Mission Progress Saved · Diamond Payout Pending</p>
                  )}
                  {items(row.items).map((item) => objectButton(item, row.day))}
                </article>
              ))}
            </section>
          )}
          <footer className="mr-links">
            <Link to={withClubContext(mission ? '/bonuses' : '/challenges', clubParam)}>
              {mission ? 'Club Arena Check-In' : 'Daily Missions'}
            </Link>
            <a href={publicOrigin() + '/hub/daily-rewards/collection'}>Reward Collection</a>
          </footer>
        </>
      )}
      <span role="status" aria-live="polite">
        {busy ? 'Checking Reward Status…' : ''}
      </span>
      <dialog ref={dialogArt} className="mr-pop mr-art-pop" onCancel={closeArt} onClose={closeArt}>
        {details && (
          <>
            <Art item={details} large />
            <h3>{details.label}</h3>
            <p>{details.desc}</p>
            <StudyTool
              key={details.id}
              item={details}
              state={state}
              busy={busy}
              save={(text) => void act('save_note', { p_item: details.id, p_answer: text })}
              equip={() => void act('equip', { p_item: details.id })}
            />
            {error && <p role="alert">{error}</p>}
            {details.kind === 'Engraved Recognition' && (
              <p>
                {openTitle} · Day {engraving.toLocaleString('en-US')}
              </p>
            )}
            <button type="button" onClick={closeArt}>
              Close
            </button>
          </>
        )}
      </dialog>
    </section>
  );
  return modal ? (
    <dialog className="mr-pop" aria-label={openTitle} ref={dialog} onCancel={onClose}>
      {content}
    </dialog>
  ) : (
    content
  );
}
