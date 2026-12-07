/**
 * A REHEARSAL WITNESS WHOSE SEAT LEFT IS NOT A FAILED BUILD (2026-12-07).
 *
 * Backup run 47763676598 refused a healthy build with
 * `swap_rehearsal_failed_from_1046797c8b32`, cause "unnamed". The forward swap
 * had passed. The one player the witness was signed in as no longer held the
 * seat (the most likely reading: the fleet closed that table about a minute
 * after the witness was picked), so the witness waited out its whole 50-minute
 * budget and said only "player snapshot deadline". The next build with the same
 * change certified both directions.
 *
 * These cases run the real shell functions of server/standby against command
 * doubles. The hosted Backup qualification proves the Docker and Postgres path.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const ENGINE = join(ROOT, 'server/standby/standby-engine.sh');
const TRIALS = join(ROOT, 'server/standby/standby-trials.sh');
const TABLE = '06be5fbf-71e0-41be-9db1-ca8de7cadf62';
const USER = '11111111-2222-3333-4444-555555555555';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const PASS_LINE =
  '{"trial":"swap","verdict":"pass","at":"2026-12-07T06:56:59Z","from":"' +
  SHA_B +
  '","to":"' +
  SHA_A +
  '","seats":48,"secondsToFreeze":121,"secondsBootToLive":5,"secondsFrozenTotal":300,"reasons":""}';

function shell(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'witness-seat-'));
  mkdirSync(join(dir, 'logs'));
  try {
    return spawnSync(
      'bash',
      [
        '-c',
        'source "$1"; source "$2"; STATE_DIR="$3"; LOG_DIR="$3/logs"; ' +
          'WITNESS_SEAT_POLL_SECONDS=0.05; ' +
          body,
        'witness-law',
        ENGINE,
        TRIALS,
        dir,
      ],
      { encoding: 'utf8', timeout: 20000 }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** psql_db double: answers the n-th seat read from a list; "x" is a failed read. */
const seatReads = (answers: string[]) => `
  echo 0 > "$STATE_DIR/reads"
  psql_db() {
    local n; n=$(( $(cat "$STATE_DIR/reads") + 1 )); echo "$n" > "$STATE_DIR/reads"
    printf '%s\\n' "$*" >> "$STATE_DIR/psql-args"; cat >> "$STATE_DIR/psql-sql"
    local answers=(${answers.join(' ')}) a
    a=\${answers[$(( n <= \${#answers[@]} ? n - 1 : \${#answers[@]} - 1 ))]}
    [ "$a" != x ] || return 1
    printf '%s\\n' "$a"
  }
`;

describe('the rehearsal reads the exact seat its witness sits in', () => {
  it('asks the copy for that table, that player and that seat, still held', () => {
    const r = shell(`${seatReads(['1'])}
      witness_seat_status ${TABLE} ${USER} 4
      cat "$STATE_DIR/psql-args"; cat "$STATE_DIR/psql-sql"`);
    expect(r.status, r.stderr).toBe(0);
    const [answer, args, ...sql] = r.stdout.trim().split('\n');
    expect(answer).toBe('held');
    expect(args).toContain(`witness_table=${TABLE}`);
    expect(args).toContain(`witness_user=${USER}`);
    expect(args).toContain('witness_seat=4');
    const query = sql.join(' ').replace(/\s+/g, ' ');
    expect(query).toContain('from public.table_seats');
    expect(query).toContain("table_id = :'witness_table'::uuid");
    expect(query).toContain("user_id = :'witness_user'::uuid");
    expect(query).toContain("seat_number = :'witness_seat'::int");
    expect(query).toContain('left_at is null');
  });

  it('has three answers, and an unreadable database is neither held nor left', () => {
    const answer = (reads: string[], args = `${TABLE} ${USER} 4`) =>
      shell(`${seatReads(reads)}\nwitness_seat_status ${args}`).stdout.trim();
    expect(answer(['0'])).toBe('left');
    expect(answer(['1'])).toBe('held');
    expect(answer(['x'])).toBe('unknown');
    expect(answer(['ERROR: canceling statement'])).toBe('unknown');
    expect(answer([''])).toBe('unknown');
    // A seat the rig cannot name is not asked about at all.
    expect(answer(['0'], `not-a-table ${USER} 4`)).toBe('unknown');
  });
});

/** Runs await_player_witness beside a witness process that lives for `life` and exits `exit`. */
function awaitWitness(reads: string[], life: string, exit: number) {
  const r = shell(`${seatReads(reads)}
    docker() { printf 'docker:%s\\n' "$*" >> "$STATE_DIR/docker-ops"; }
    witness_table=${TABLE}; witness_user=${USER}; witness_seat=4; witness_name=standby-proof
    ( trap 'kill $s 2>/dev/null' TERM; sleep ${life} & s=$!; wait $s; exit ${exit} ) & witness_pid=$!
    rc=0; await_player_witness || rc=$?
    printf 'rc=%s reads=%s\\n' "$rc" "$(cat "$STATE_DIR/reads")"
    cat "$STATE_DIR/docker-ops" 2>/dev/null || true`);
  expect(r.status, r.stderr).toBe(0);
  const [first, ...ops] = r.stdout.trim().split('\n');
  const m = /^rc=(\d+) reads=(\d+)$/.exec(first);
  expect(m, r.stdout).not.toBeNull();
  return { rc: Number(m![1]), reads: Number(m![2]), ops };
}

describe('a seat that left ends the wait; nothing else does', () => {
  it('stops the witness after the seat reads left three times in a row', () => {
    const { rc, reads, ops } = awaitWitness(['0'], '15', 0);
    expect(rc).toBe(2);
    expect(reads).toBe(3);
    expect(ops).toEqual(['docker:rm -f standby-proof']);
  });

  it('a single left reading between held readings is not believed', () => {
    const { rc, ops } = awaitWitness(['0', '0', '1', '0', '1'], '0.6', 0);
    expect(rc).toBe(0);
    expect(ops).toEqual([]);
  });

  it('an unreadable database waits for the witness exactly as before, pass or fail', () => {
    const passed = awaitWitness(['x'], '0.5', 0);
    expect(passed.rc).toBe(0);
    expect(passed.reads).toBeGreaterThan(2);
    expect(passed.ops).toEqual([]);
    const failed = awaitWitness(['x'], '0.5', 1);
    expect(failed.rc).toBe(1);
    expect(failed.ops).toEqual([]);
    // Garbage is unreadable too, however often it repeats.
    expect(awaitWitness(['oops'], '0.5', 1).rc).toBe(1);
  });

  it('a witness that fails while its seat is held is a real failure, never "seat left"', () => {
    const { rc, ops } = awaitWitness(['1'], '0.3', 1);
    expect(rc).toBe(1);
    expect(ops).toEqual([]);
  });
});

/** certified_player_swap with a swap that passed and a witness the test controls. */
function certifiedSwap(reads: string[], witness: string) {
  const r = shell(`${seatReads(reads)}
    SWAP_DB_CONN_SAMPLE_SECONDS=60
    sample_db_connections() { echo '{"total":12,"active":2,"idleInTx":0,"waiting":0}'; }
    docker() { :; }
    trial_swap() {
      SWAP_ADOPTION_SECONDS=7
      witness_table=${TABLE}; witness_user=${USER}; witness_seat=4
      ( ${witness} ) > "$witness_dir/verdict" & witness_pid=$!
      trial_verdict swap pass '${PASS_LINE.slice(PASS_LINE.indexOf(',"from"'), -1)}'
    }
    rc=0; certified_player_swap ${SHA_B} ${SHA_A} > "$STATE_DIR/out" || rc=$?
    echo "rc=$rc adopt=$SWAP_ADOPTION_SECONDS"
    cat "$STATE_DIR/out"
    echo "detail=$(rehearsal_failure_detail forward "$(cat "$STATE_DIR/out")")"
    echo "journal=$(grep -c '"trial":"swap"' "$STATE_DIR/trials.jsonl")"`);
  expect(r.status, r.stderr).toBe(0);
  const lines = r.stdout.trim().split('\n');
  const swapLines = lines.filter((l) => l.startsWith('{"trial":"swap"')).map((l) => JSON.parse(l));
  const detail = JSON.parse(lines.find((l) => l.startsWith('detail='))!.slice('detail='.length));
  return { first: lines[0], swapLines, detail, stderr: r.stderr, lines };
}

describe('the trial says one thing, and names it', () => {
  it('a swap that passed with a witness whose seat left is one fail line: witness_seat_left', () => {
    const { first, swapLines, detail } = certifiedSwap(['0'], 'exec sleep 15');
    expect(first).toBe('rc=1 adopt=7');
    expect(swapLines).toHaveLength(1);
    expect(swapLines[0]).toMatchObject({
      verdict: 'fail',
      reason: 'witness_seat_left',
      swapItself: 'pass',
      witnessSeat: 4,
      seats: 48,
      secondsFrozenTotal: 300,
    });
    // The cause the certificate carries is no longer "unnamed".
    expect(detail).toMatchObject({
      direction: 'forward',
      cause: 'witness_seat_left',
      swapItself: 'pass',
      seats: 48,
    });
    // Evidence of who sat where stays out of the verdict: a seat number only.
    expect(JSON.stringify(swapLines[0])).not.toContain(TABLE);
    expect(JSON.stringify(swapLines[0])).not.toContain(USER);
  });

  it('a witness that fails with its seat held is named too, in its own words', () => {
    const said =
      'player snapshot deadline: seat recovered, the table dealt no further hand (3 of 3 snapshots), the table sent no update';
    const { first, swapLines, detail } = certifiedSwap(
      ['1'],
      `sleep 0.3; echo '{"witnessFailed":"${said}"}'; exit 1`
    );
    expect(first).toBe('rc=1 adopt=7');
    expect(swapLines).toHaveLength(1);
    expect(swapLines[0]).toMatchObject({ verdict: 'fail', reason: 'player_witness_failed' });
    expect(detail).toMatchObject({ cause: 'player_witness_failed', witness: said });
  });

  it('a witness that passes leaves the swap verdict exactly as the trial wrote it', () => {
    const { first, swapLines } = certifiedSwap(
      ['1'],
      `sleep 0.2; echo '{"seatRecovered":true,"nextHandObserved":true}'`
    );
    expect(first).toBe('rc=0 adopt=7');
    expect(swapLines).toHaveLength(1);
    expect(swapLines[0]).toMatchObject({ verdict: 'pass', seats: 48 });
    expect(swapLines[0].reason).toBeUndefined();
  });
});

/**
 * The certification gate of cmd_certify, run with a certified_player_swap
 * double that plays a script: one word per call, in order.
 *   pass | left (witness_seat_left) | deal (a real failure) | leak (left, with a connection breach)
 */
function gate(script: string[], adopt: number[] = []) {
  const engine = readFileSync(ENGINE, 'utf8');
  const block = engine.slice(
    engine.indexOf('  # The 4 AM cutover rehearsed:'),
    engine.indexOf('  # An unexpected PID1 exit')
  );
  expect(block.length).toBeGreaterThan(500);
  const r = shell(`
    admission() {
      sha='${SHA_A}'; verdict=pass
      record() { echo "record:$1"; verdict=fail; }
      log() { echo "log:$*"; }
      mark_copy_spent() { echo "spent:$2"; }
      rehearsal_engine_log() { :; }
      curl() { echo '{"releaseSha":"${SHA_B}"}'; }
      docker() { echo "docker:$*" >> "$STATE_DIR/docker-ops"; }
      ensure_serving_image_available() { :; }
      echo 0 > "$STATE_DIR/calls"
      certified_player_swap() {
        local script=(${script.join(' ')}) adopt=(${adopt.join(' ')}) n step
        n=$(cat "$STATE_DIR/calls"); echo $((n + 1)) > "$STATE_DIR/calls"
        step=\${script[$n]:-unscripted}
        echo "swap:\${1:0:1}->\${2:0:1}:$step" >&2
        SWAP_ADOPTION_SECONDS=\${adopt[$n]:-5}
        SWAP_PEAK_DB_CONNECTIONS='{"status":"pass","peakTotal":20,"peakActive":3}'
        case "$step" in
          pass) echo '{"trial":"swap","verdict":"pass","reasons":""}'; return 0 ;;
          left) echo '{"trial":"swap","verdict":"fail","reason":"witness_seat_left","swapItself":"pass","reasons":""}' ;;
          leak) SWAP_PEAK_DB_CONNECTIONS='{"status":"fail","peakTotal":140,"peakActive":9}'
                echo '{"trial":"swap","verdict":"fail","reason":"witness_seat_left","swapItself":"pass","reasons":""}' ;;
          *)    echo '{"trial":"swap","verdict":"fail","reasons":"to_did_not_deal_after_thaw"}' ;;
        esac
        return 1
      }
      ${block}
      cat "$STATE_DIR/docker-ops" 2>/dev/null || true
      echo "verdict=$verdict reconnect=$player_reconnect rollback=$rollback_seconds forward=$forward_seconds"
    }
    admission`);
  expect(r.status, r.stderr).toBe(0);
  const out = r.stdout.trim().split('\n');
  return {
    swaps: r.stderr
      .trim()
      .split('\n')
      .filter((l) => l.startsWith('swap:')),
    last: out[out.length - 1],
    records: out.filter((l) => l.startsWith('record:')).map((l) => l.slice(7)),
    spent: out.filter((l) => l.startsWith('spent:')),
    stops: out.filter((l) => l.startsWith('docker:stop')),
    again: out.filter((l) => l.includes('once more with a new witness')),
  };
}

describe('a witness whose seat left earns one more rehearsal, and only that', () => {
  it('the forward direction is rehearsed again with a new witness and the build certifies', () => {
    const g = gate(['pass', 'left', 'pass']);
    expect(g.swaps).toEqual(['swap:a->b:pass', 'swap:b->a:left', 'swap:b->a:pass']);
    expect(g.last).toBe('verdict=pass reconnect=true rollback=5 forward=5');
    expect(g.records).toEqual([]);
    expect(g.spent).toEqual([]);
    expect(g.again).toHaveLength(1);
    expect(g.again[0]).toContain('not evidence about the build');
    // The engine left serving is stopped gracefully before the direction is rebuilt.
    expect(g.stops).toHaveLength(1);
    expect(g.stops[0]).toContain('docker:stop -t 60');
  });

  it('the rollback direction gets the same single extra attempt', () => {
    const g = gate(['left', 'pass', 'pass']);
    expect(g.swaps).toEqual(['swap:a->b:left', 'swap:a->b:pass', 'swap:b->a:pass']);
    expect(g.last).toBe('verdict=pass reconnect=true rollback=5 forward=5');
    expect(g.spent).toEqual([]);
  });

  it('there is no third attempt: a second lost witness refuses the build, named, and spends the copy', () => {
    const g = gate(['pass', 'left', 'left', 'pass']);
    expect(g.swaps).toEqual(['swap:a->b:pass', 'swap:b->a:left', 'swap:b->a:left']);
    expect(g.last).toContain('verdict=fail reconnect=false');
    expect(g.records).toEqual([`swap_rehearsal_failed_from_${SHA_B.slice(0, 12)}`]);
    expect(g.spent).toHaveLength(1);
    expect(g.spent[0]).toContain('"cause": "witness_seat_left"');
    expect(g.spent[0]).toContain('"direction": "forward"');

    const rollback = gate(['left', 'left', 'pass', 'pass']);
    expect(rollback.swaps).toEqual(['swap:a->b:left', 'swap:a->b:left']);
    expect(rollback.records).toEqual([`rollback_rehearsal_failed_to_${SHA_B.slice(0, 12)}`]);
    expect(rollback.spent[0]).toContain('"cause": "witness_seat_left"');
  });

  it('a real failure on the second attempt refuses the build with that cause', () => {
    const g = gate(['pass', 'left', 'deal', 'pass']);
    expect(g.swaps).toHaveLength(3);
    expect(g.last).toContain('verdict=fail');
    expect(g.spent[0]).toContain('"cause": "to_did_not_deal_after_thaw"');
  });

  it('a real failure is never rehearsed again', () => {
    const forward = gate(['pass', 'deal', 'pass']);
    expect(forward.swaps).toEqual(['swap:a->b:pass', 'swap:b->a:deal']);
    expect(forward.again).toEqual([]);
    expect(forward.stops).toEqual([]);
    expect(forward.spent[0]).toContain('"cause": "to_did_not_deal_after_thaw"');
    const rollback = gate(['deal', 'pass', 'pass']);
    expect(rollback.swaps).toEqual(['swap:a->b:deal']);
    expect(rollback.again).toEqual([]);
  });

  it('a lost witness beside a database connection breach is a real failure and keeps that evidence', () => {
    const g = gate(['pass', 'leak', 'pass']);
    expect(g.swaps).toEqual(['swap:a->b:pass', 'swap:b->a:leak']);
    expect(g.again).toEqual([]);
    expect(g.records).toEqual([
      `swap_rehearsal_failed_from_${SHA_B.slice(0, 12)}`,
      'swap_db_connections_exceeded',
    ]);
    expect(g.spent[0]).toContain('"cause": "witness_seat_left"');
  });

  it('the reserve is judged on the attempt that passed', () => {
    // First rollback attempt adopted slowly and lost its witness; the one that passed was quick.
    const quick = gate(['left', 'pass', 'pass'], [200, 5, 5]);
    expect(quick.last).toBe('verdict=pass reconnect=true rollback=5 forward=5');
    expect(quick.records).toEqual([]);
    // And the other way round: the attempt that passed was the slow one.
    const slow = gate(['left', 'pass', 'pass'], [5, 136, 5]);
    expect(slow.records).toEqual(['rollback_rehearsal_exceeded_reserve']);
    expect(slow.last).toContain('rollback=136');
  });
});

describe('the witness is picked where play is steadiest, and never at a closed table', () => {
  it('start_player_witness takes the pick, and hands the seat to the rehearsal', () => {
    const r = shell(`
      psql_db() { cat > "$STATE_DIR/pick-sql"; echo '${TABLE}|${USER}|4'; }
      docker() { :; }
      id() { echo 1000; }
      CONTAINER=c; NETWORK=n; IMAGE_REPO=r; witness_name=w
      witness_dir="$STATE_DIR/proof"; mkdir -p "$witness_dir"; : > "$witness_dir/connected"
      start_player_witness ${SHA_B} ${SHA_A} </dev/null
      echo "seat=$witness_table|$witness_user|$witness_seat"
      kill "$witness_pid" 2>/dev/null || true
      tr -s ' \\n' ' ' < "$STATE_DIR/pick-sql"`);
    expect(r.status, r.stderr).toBe(0);
    const [seat, sql] = r.stdout.trim().split('\n');
    expect(seat).toBe(`seat=${TABLE}|${USER}|4`);
    // Closed, breaking and deleted tables are left out by what the database says.
    expect(sql).toContain("t.status is distinct from 'closed'");
    expect(sql).toContain('t.is_deleted is not true');
    expect(sql).toContain("coalesce(t.lifecycle, 'live') not in ('breaking', 'closed')");
    // Most hands in the window first, then the freshest hand, then a stable tie-break.
    expect(sql).toContain(
      'order by dealt.hands desc, dealt.last_hand desc, s.table_id, s.seat_number limit 1'
    );
    expect(sql).toContain("h.created_at > now() - interval '5 minutes'");
    expect(sql).toContain('s.left_at is null');
  });

  it('an unreadable or empty pick starts no witness', () => {
    for (const pick of ['return 1', 'echo ""', 'echo "ERROR"']) {
      const r = shell(`
        psql_db() { cat >/dev/null; ${pick}; }
        rc=0; start_player_witness ${SHA_B} ${SHA_A} </dev/null || rc=$?
        echo "rc=$rc pid=\${witness_pid:-none}"`);
      expect(r.stdout.trim(), r.stderr).toBe('rc=1 pid=none');
    }
  });
});

describe('the witness names what it saw and shows nothing it was sent', () => {
  it('its own cases are proved by the standby node test', () => {
    const r = spawnSync(
      process.execPath,
      [
        '--test',
        '--test-name-pattern=deadline|named failure',
        join(ROOT, 'server/standby/player-reconnect.test.mjs'),
      ],
      { encoding: 'utf8', timeout: 60000 }
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/# pass 3\b/);
  });

  it('every deadline keeps the prefix other readers match and carries counts only', async () => {
    const probe = await import(join(ROOT, 'server/standby/player-reconnect.mjs'));
    const seen = new Set<string>();
    for (const predecessor of [true, false])
      for (const proved of [true, false])
        for (const lastSeated of [true, false])
          for (const tableSnapshots of [0, 7])
            for (const deltas of [0, 3]) {
              const message: string = probe.deadlineCase({
                predecessor,
                proved,
                lastSeated,
                tableSnapshots,
                seatedSnapshots: tableSnapshots ? 2 : 0,
                deltas,
              });
              expect(message).toMatch(
                /^player snapshot deadline: [a-z ,]+(\(\d of \d snapshots\))?[a-z ,]*$/
              );
              seen.add(message);
            }
    // Five distinct cases, plus the two update wordings of the last.
    expect(seen.size).toBeGreaterThanOrEqual(6);
    expect(probe.namedFailure(new SyntaxError('Unexpected token in {"hole_cards":["As"]}'))).toBe(
      'unexpected SyntaxError'
    );
  });
});
