/**
 * AGENT SELF-SERVE (Dan 2026-12-03): agents look up their own balance and
 * weekly statements any time, without asking a club owner.
 *
 * Agents are prepaid with no credit line, so this shows the agent wallet
 * balance, what each week earned (commission, rakeback received, what was
 * passed on, what was kept) and the statement history. It never shows a
 * credit line. Every figure is the weekly agent statement already delivered
 * to the agent in Messenger, read back for the signed-in agent only.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MonthlyStatementsService,
  type AgentSelfServe as AgentSelfServeData,
} from '../../services/MonthlyStatementsService';
import { exactChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';

const chips = (n: number) => exactChips(n);
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric',
  });
/** The week's last accounting day: the day before its Monday close. */
const lastDay = (periodEnd: string) => day(new Date(Date.parse(periodEnd) - 1).toISOString());

const box = {
  padding: 14,
  borderRadius: 10,
  border: '1px solid #1e2a31',
  background: 'rgba(255,255,255,0.03)',
} as const;
const caption = {
  color: '#7d919b',
  fontSize: '0.75rem',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
} as const;

export default function AgentSelfServe({ clubId }: { clubId?: string }) {
  const request = useRef(0);
  const [data, setData] = useState<AgentSelfServeData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const op = ++request.current;
    setError(null);
    setData(null);
    try {
      const result = await MonthlyStatementsService.getMyAgentStatements(clubId, 26);
      if (op === request.current) setData(result);
    } catch (e) {
      if (op !== request.current) return;
      reportError(e, 'AgentSelfServe.load');
      setError('Your Statements Could Not Be Loaded');
    }
  }, [clubId]);

  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [load]);

  if (error) {
    return (
      <div style={{ ...box, color: '#ff9c9c', display: 'flex', gap: 12, alignItems: 'center' }}>
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void load()}
          style={{
            padding: '6px 12px',
            borderRadius: 8,
            border: '1px solid #5a2020',
            background: 'transparent',
            color: '#ff9c9c',
            cursor: 'pointer',
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!data) return <div style={{ padding: 16, color: '#8aa' }}>Loading Your Statements…</div>;

  const latest = data.statements[0];
  // Summed in cents so a long history never shows a floating-point tail.
  const earnedTotal =
    data.statements.reduce((s, r) => s + Math.round(r.commission_earned * 100), 0) / 100;

  return (
    <section aria-label="My Balance And Statements" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={box}>
        <div style={caption}>My Agent Balance</div>
        {data.balances.length === 0 ? (
          <div style={{ color: '#8aa', marginTop: 6 }}>No Agent Wallet In This Club.</div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))',
              gap: 10,
              marginTop: 8,
            }}
          >
            {data.balances.map((b) => (
              <div key={b.club_id} data-testid="agent-balance">
                <div style={{ color: '#7d919b', fontSize: '0.72rem' }}>{b.club_name}</div>
                <div style={{ color: '#e6f1f5', fontWeight: 700, fontSize: '1.2rem' }}>
                  {chips(b.agent_wallet_balance)}
                </div>
              </div>
            ))}
          </div>
        )}
        <div style={{ color: '#8fa3ad', fontSize: '0.78rem', marginTop: 6 }}>
          Prepaid Agent Wallet. Chips On Hand, No Credit Line.
        </div>
      </div>

      {latest && (
        <div style={box}>
          <div style={caption}>
            Last Statement: {day(latest.period_start)} To {lastDay(latest.period_end)}
            {data.balances.length > 1 ? ` · ${latest.club_name}` : ''}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))',
              gap: 10,
              marginTop: 10,
            }}
          >
            <Figure label="Commission Earned" value={chips(latest.commission_earned)} />
            <Figure label="Rakeback Received" value={chips(latest.rakeback_earned)} />
            <Figure label="Sent To Players" value={chips(latest.sent_to_players)} />
            <Figure label="Sent To Sub-Agents" value={chips(latest.sent_to_agents)} />
            <Figure label="Kept" value={chips(latest.kept)} />
          </div>
        </div>
      )}

      <div style={box}>
        <div style={caption}>
          Statement History{data.statements.length > 0 ? ` · ${chips(earnedTotal)} Commission Earned` : ''}
        </div>
        {data.statements.length === 0 ? (
          <p style={{ color: '#8aa', margin: '8px 0 0' }}>
            No Weekly Statements Yet. Your First One Arrives After Your First Monday Close.
          </p>
        ) : (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr style={{ color: '#7d919b', textAlign: 'left' }}>
                  <th style={{ padding: 8 }}>Week</th>
                  {data.balances.length > 1 && <th style={{ padding: 8 }}>Club</th>}
                  <th style={{ padding: 8, textAlign: 'right' }}>Commission Earned</th>
                  <th style={{ padding: 8, textAlign: 'right' }}>Rakeback Received</th>
                  <th style={{ padding: 8, textAlign: 'right' }}>Sent On</th>
                  <th style={{ padding: 8, textAlign: 'right' }}>Kept</th>
                  <th style={{ padding: 8 }} />
                </tr>
              </thead>
              <tbody>
                {data.statements.map((s) => (
                  <tr key={`${s.club_id}:${s.period_end}`} style={{ borderTop: '1px solid #1e2a31' }}>
                    <td style={{ padding: 8, color: '#e6f1f5' }}>
                      {day(s.period_start)} To {lastDay(s.period_end)}
                    </td>
                    {data.balances.length > 1 && (
                      <td style={{ padding: 8, color: '#8fa3ad' }}>{s.club_name}</td>
                    )}
                    <td style={{ padding: 8, textAlign: 'right', color: '#37e7c7' }}>
                      {chips(s.commission_earned)}
                    </td>
                    <td style={{ padding: 8, textAlign: 'right' }}>{chips(s.rakeback_earned)}</td>
                    <td style={{ padding: 8, textAlign: 'right' }}>
                      {chips((Math.round(s.sent_to_players * 100) + Math.round(s.sent_to_agents * 100)) / 100)}
                    </td>
                    <td style={{ padding: 8, textAlign: 'right', fontWeight: 600 }}>{chips(s.kept)}</td>
                    <td style={{ padding: 8 }}>
                      {s.conversation_id && (
                        <a
                          href={`/hub/messenger?conversation=${encodeURIComponent(s.conversation_id)}`}
                          style={{ color: '#37a5e7' }}
                        >
                          Open
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ color: '#7d919b', fontSize: '0.72rem' }}>{label}</div>
      <div style={{ color: '#e6f1f5', fontWeight: 600 }}>{value}</div>
    </div>
  );
}
