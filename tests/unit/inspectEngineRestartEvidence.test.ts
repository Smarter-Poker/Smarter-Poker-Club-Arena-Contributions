import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const script = resolve(__dirname, '../../scripts/ci/inspect-engine-restart-evidence.py');
const source = readFileSync(script, 'utf8');
const workflowText = readFileSync(
  resolve(__dirname, '../../.github/workflows/inspect-engine-restart-evidence.yml'),
  'utf8'
);

function py(code: string, ...args: string[]) {
  return spawnSync(
    'python3',
    ['-B', '-c', `import json,runpy,sys; m=runpy.run_path(sys.argv[1]); ${code}`, script, ...args],
    { encoding: 'utf8', timeout: 5000 }
  );
}

describe('engine restart evidence inspector', () => {
  it('masks every identifier, number, string, url and address before anything leaves', () => {
    const line =
      "[Tournament:b6d94533] FATAL (GameServer.Uncaught_exception) user 12345678-abcd-4321-abcd-123456789abc lost 2500.50 chips 'secret' at https://db.example.co/x?k=1 owner a@b.co deadbeefcafe";
    const result = py('print(m["mask"](sys.argv[2]))', line);
    expect(result.status, result.stderr).toBe(0);
    const out = result.stdout.trim();
    expect(out).toContain('FATAL (GameServer.Uncaught_exception)');
    for (const leaked of [
      'b6d94533',
      '12345678-abcd',
      '2500',
      'secret',
      'example.co',
      'a@b.co',
      'deadbeef',
    ]) {
      expect(out).not.toContain(leaked);
    }
  });

  it('keeps the words of a dockerd health failure and masks its identifiers', () => {
    const line =
      'club-arena-engine dockerd[812]: level=error msg="Error running exec 3fa9c2d1e4 in container: OCI runtime exec failed: context deadline exceeded" container=03f7547c876b error="dial https://x.example.co/a 10.0.0.5"';
    const result = py(
      'print(json.dumps({k:m["mask_keep_words"](v) for k,v in m["DOCKERD_FIELD"].findall(sys.argv[2])}))',
      line
    );
    expect(result.status, result.stderr).toBe(0);
    const out = JSON.parse(result.stdout);
    expect(out.msg).toContain('OCI runtime exec failed: context deadline exceeded');
    for (const leaked of ['3fa9c2d1e4', '03f7547c876b', 'example.co', '10.0.0.5']) {
      expect(result.stdout).not.toContain(leaked);
    }
  });

  it('refuses malformed, future, oversized or stale windows before any host read', () => {
    const now =
      'datetime=__import__("datetime"); now=datetime.datetime(2026,11,14,15,0,0,tzinfo=datetime.timezone.utc)';
    const ok = py(
      `${now}; s,e=m["window"](sys.argv[2],sys.argv[3],now); print(m["iso"](s), m["iso"](e))`,
      '2026-11-14T06:10:00Z',
      '30'
    );
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout.trim()).toBe('2026-11-14T06:10:00Z 2026-11-14T06:40:00Z');
    for (const [start, minutes] of [
      ['2026-11-14 06:10:00', '30'],
      ['2026-11-14T06:10:00Z', '4'],
      ['2026-11-14T06:10:00Z', '61'],
      ['2026-11-14T14:50:00Z', '30'],
      ['2026-11-01T06:10:00Z', '30'],
      ['2026-11-14T06:10:00Z', '3; rm -rf /'],
    ]) {
      const bad = py(`${now}; m["window"](sys.argv[2],sys.argv[3],now)`, start, minutes);
      expect(bad.status, `${start} ${minutes}`).not.toBe(0);
    }
  });

  it('admits only one 8-character hex focus prefix, or none', () => {
    expect(py('print(m["parse_focus"](sys.argv[2]))', '-').stdout.trim()).toBe('None');
    expect(py('print(m["parse_focus"](sys.argv[2]))', 'b6d94533').stdout.trim()).toBe('b6d94533');
    for (const bad of ['B6D94533', 'b6d9453', 'b6d945333', 'b6d9453z', "'; ls", '']) {
      expect(py('m["parse_focus"](sys.argv[2])', bad).status, bad).not.toBe(0);
    }
  });

  it('keeps the focus elimination sweep in order with timestamps, masked, and bounded', () => {
    const code = [
      'lines = [',
      '  "2026-11-14T07:33:01.123456789Z [Tournament:b6d94533] Eliminated: 1a2b3c4d at position 412 (prize: 0)\\n",',
      '  "2026-11-14T07:33:01.200Z [Tournament:b6d94533] dealt hand 12 at table 3\\n",',
      '  "2026-11-14T07:33:02.000Z [Tournament:b6d94533] bust preparation spent the whole 5000ms budget\\n",',
      '  "2026-11-14T07:33:03.000Z [Tournament.horse_rebuy_decision] {\\"tournamentId\\":\\"b6d94533-26fe-4c9b-98d2-352489b9596e\\",\\"phase\\":\\"declined\\"}\\n",',
      '  "2026-11-14T07:33:04.000Z Tournament.elimination_scheduler_all_slots_stalled after 61000ms\\n",',
      '  "2026-11-14T07:33:05.000Z [Tournament:a1b2c3d4] Eliminated: 99999999 at position 3 (prize: 10)\\n",',
      ']',
      'm["stream"].__globals__["stream"] = lambda argv: iter(lines)',
      'import datetime',
      's=datetime.datetime(2026,11,14,7,28,tzinfo=datetime.timezone.utc); e=s+datetime.timedelta(minutes=30)',
      'r=m["read_container_log"]("x", s, e, lambda p: False, None, "b6d94533")',
      'print(json.dumps(r["sweepLines"])); print(r["sweepLinesDropped"])',
    ].join("\n");
    const result = spawnSync('python3', ['-B', '-c', `import json,runpy,sys; m=runpy.run_path(sys.argv[1])\n${code}`, script], {
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status, result.stderr).toBe(0);
    const [jsonLine, dropped] = result.stdout.trim().split('\n');
    const sweep = JSON.parse(jsonLine) as Array<{ at: string; focus: boolean; line: string }>;
    expect(dropped).toBe('0');
    expect(sweep.map((entry) => entry.at)).toEqual([
      '2026-11-14T07:33:01.123Z',
      '2026-11-14T07:33:02.000Z',
      '2026-11-14T07:33:03.000Z',
      '2026-11-14T07:33:04.000Z',
    ]);
    expect(sweep[0].line).toBe('[Tournament:<F>] Eliminated: <id> at position <n> (prize: <n>)');
    expect(sweep[3].focus).toBe(false);
    for (const leaked of ['b6d94533', '1a2b3c4d', '412', 'declined', 'a1b2c3d4', '26fe']) {
      expect(jsonLine).not.toContain(leaked);
    }
    expect(source).toMatch(/MAX_SWEEP_LINES = \d{3,4}\n/);
  });

  it('reads aggregate elimination series from the local Prometheus with fixed queries only', () => {
    const code = [
      'seen=[]',
      'def fetch(url):',
      '  seen.append(url)',
      '  return json.dumps({"status":"success","data":{"result":[{"metric":{"step":"db:tournament_players","bad label":"x y"},"values":[[1794641280,"812.5"],[1794641295,"NaN"]]}]}})',
      'import datetime',
      's=datetime.datetime(2026,11,14,7,28,tzinfo=datetime.timezone.utc); e=s+datetime.timedelta(minutes=30)',
      'out=m["prom_series"](s, e, fetch)',
      'print(json.dumps(out["stepMeanMs"])); print(json.dumps(seen))',
    ].join("\n");
    const result = spawnSync('python3', ['-B', '-c', `import json,runpy,sys; m=runpy.run_path(sys.argv[1])\n${code}`, script], {
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status, result.stderr).toBe(0);
    const [seriesLine, urlsLine] = result.stdout.trim().split('\n');
    expect(JSON.parse(seriesLine)).toEqual({
      readOk: true,
      series: [{ labels: { step: 'db:tournament_players' }, points: [['2026-11-14T07:28:00Z', 812.5]] }],
    });
    const urls = JSON.parse(urlsLine) as string[];
    expect(urls.length).toBeGreaterThan(5);
    for (const url of urls) {
      expect(url.startsWith('http://127.0.0.1:9090/api/v1/query_range?')).toBe(true);
      expect(url).toContain('start=2026-11-14T07%3A28%3A00Z');
    }
    expect(source).not.toMatch(/urlopen\([^)]*data=/);
  });

  it('answers a refused argument with one fixed line and no exception text', () => {
    const result = spawnSync('python3', [script, 'not-a-sha', '2026-11-14T06:10:00Z', '30'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(
      '{"readOnly":true,"status":"diagnostic_refused","rawLogsExported":false}'
    );
  });

  it('keeps bounded ingress evidence and never exports client-supplied fields', () => {
    const code = `
import datetime, subprocess
start = datetime.datetime(2026, 12, 4, 14, 10, tzinfo=datetime.timezone.utc)
end = start + datetime.timedelta(minutes=5)
stamp = int(start.timestamp() * 1e6)
def record(message, **fields):
    return json.dumps({'__REALTIME_TIMESTAMP': str(stamp), '_SYSTEMD_UNIT': 'caddy.service',
                       'MESSAGE': json.dumps(message) if isinstance(message, dict) else message, **fields})
req = {'host':'engine.smarter.poker', 'method':'GET', 'uri':'/health',
       'headers':{'User-Agent':['club-arena-engine-crash-watch'], 'Authorization':['private-secret']}}
def access(status, **values):
    return record({'logger':'http.log.access.log0', 'status':status, 'request':{**req, **values}})
lines = [
    record({'logger':'http.stdlib','msg':'http: TLS handshake error from 192.0.2.7: i/o timeout'}),
    record({'logger':'http.stdlib','msg':'http: TLS handshake error from private-address: EOF'}),
    record('Reloaded caddy.service - Caddy.', SYSLOG_IDENTIFIER='systemd', UNIT='caddy.service'),
    record({'logger':'http.log.error','msg':'dial failed: private-secret','status':502,'request':req}),
    access(200), access(200), access(503),
    access(101, uri='/ws/table/private-id?opaque=private-secret'),
    access(200, uri='/ignored?secret=private-secret'), access(200,host='another-host'),
    record({'logger':'http.stdlib','msg':'unrelated'}, _SYSTEMD_UNIT='unrelated.service'),
    record('private-unstructured-log'),
]
raw = type('Response', (), {'returncode':0,'stdout':'\\n'.join(lines)})()
g = m['caddy_evidence'].__globals__
def read(argv, timeout):
    assert argv[:3] == ['journalctl','-u','caddy.service'] and '--since' in argv and '--until' in argv
    assert timeout == 8
    return raw
g['run'] = read
recorded = m['caddy_evidence'](start,end)
g['CADDY_ROW_LIMIT'] = 2
limited = m['caddy_evidence'](start,end)
raw.returncode = 1
failed = m['caddy_evidence'](start,end)
print(json.dumps([recorded,limited,failed]))
`;
    const result = spawnSync('python3', ['-B', '-c', `import json,runpy,sys; m=runpy.run_path(sys.argv[1])\n${code}`, script], { encoding: 'utf8', timeout: 5000 });
    expect(result.status, result.stderr).toBe(0);
    const [recorded, limited, failed] = JSON.parse(result.stdout);
    expect(recorded.readOk).toBe(true);
    expect(recorded.rowsRead).toBe(12);
    expect(Object.keys(recorded.events).sort()).toEqual([
      'gateway_http_502', 'table_socket_101_logged', 'tls_handshake_error', 'tls_handshake_timeout',
      'unit_reloaded', 'watch_health_2xx', 'watch_health_5xx',
    ]);
    expect(recorded.events.watch_health_2xx).toEqual({
      count: 2, firstAt: '2026-12-04T14:10:00.000+00:00', lastAt: '2026-12-04T14:10:00.000+00:00',
    });
    expect(limited).toEqual({ readOk: true, rowsRead: 2, truncated: true, events: {} });
    expect(failed).toEqual({ readOk: false, rowsRead: 0, truncated: false, events: {} });
    for (const value of ['192.0.2.7', 'private-', '/ws/', '/health', 'User-Agent', 'Authorization']) {
      expect(result.stdout).not.toContain(value);
    }
  });

  it('reports actual private health and scrape-target samples separately, including gaps', () => {
    const result = py(`start=m['parse_instant']('2026-12-04T14:08:00Z'); end=m['parse_instant']('2026-12-04T14:13:00Z'); t=start.timestamp()
def row(name,job,points):
  return {'metric':{'__name__':name,'job':job,'instance':'private-target'},'values':points}
rows=[row('poker_health_exporter_scrape_ok','engine_health_exporter',[[t-0.5,'1'],[t+10.125,'0'],[t+261.5,'1']]),
      row('up','engine_health_exporter',[[t+i,'1'] for i in range(0,301,10)]),
      row('up','engine_game_server',[[t+295,'0']])]
urls=[]
def fetch(url):
  urls.append(url)
  return json.dumps({'status':'success','data':{'resultType':'matrix','result':rows}})
print(json.dumps([m['origin_health'](start,end,fetch),urls]))`);
    expect(result.status, result.stderr).toBe(0);
    const [report, urls] = JSON.parse(result.stdout);
    expect(report.privateHealthJsonOk).toEqual({
      coverage: 'gaps', intervalSeconds: 10, maxGapSeconds: 251.375, lastSampleAgeAtEndSeconds: 38.5,
      samples: [['2026-12-04T14:08:10.125Z', 0], ['2026-12-04T14:12:21.500Z', 1]],
    });
    expect(report.healthExporterScrapeUp.coverage).toBe('sampled');
    expect(report.healthExporterScrapeUp.samples).toHaveLength(31);
    expect(report.engineMetricsScrapeUp.samples).toEqual([['2026-12-04T14:12:55.000Z', 0]]);
    expect(result.stdout).not.toContain('private-target');
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]);
    expect(url.origin + url.pathname).toBe('http://127.0.0.1:9090/api/v1/query');
    expect(url.searchParams.get('query')).toBe('{job=~"engine_health_exporter|engine_game_server",__name__=~"poker_health_exporter_scrape_ok|up"}[301s]');
    expect(url.searchParams.get('time')).toBe('2026-12-04T14:13:00Z');
    expect(source).toContain("'originHealth': origin_health(start, end)");
  });

  it('keeps missing series, ambiguous targets, malformed samples and failed reads unknown', () => {
    const result = py(`start=m['parse_instant']('2026-12-04T14:08:00Z'); end=m['parse_instant']('2026-12-04T14:13:00Z'); t=start.timestamp()
def row(name,job,points):
  return {'metric':{'__name__':name,'job':job},'values':points}
health=row('poker_health_exporter_scrape_ok','engine_health_exporter',[[t,'1']])
def get(rows):
  return m['origin_health'](start,end,lambda _: json.dumps({'status':'success','data':{'resultType':'matrix','result':rows}}))
outputs=[get([]),get([health,health]),get([row('up','engine_game_server',[[t,'1'],[t+10,'NaN']])]),
         get([row('up','engine_health_exporter',[[t-0.5,'1']])]),get([row('up','engine_health_exporter',[[t+301,'1']])]),
         m['origin_health'](start,end,lambda _: b'X'*131073)]
def failed(_):
  raise OSError('private failure details')
outputs.append(m['origin_health'](start,end,failed))
print(json.dumps(outputs))`);
    expect(result.status, result.stderr).toBe(0);
    const [empty, duplicate, invalid, outside, future, large, failure] = JSON.parse(result.stdout);
    expect(empty.privateHealthJsonOk.coverage).toBe('no_samples');
    expect(duplicate.privateHealthJsonOk.coverage).toBe('unavailable');
    expect(invalid.engineMetricsScrapeUp).toMatchObject({ coverage: 'unavailable', samples: [] });
    expect(outside.healthExporterScrapeUp.coverage).toBe('no_samples');
    expect(future.healthExporterScrapeUp.coverage).toBe('unavailable');
    for (const report of [large, failure]) {
      for (const series of Object.values(report)) {
        expect(series).toMatchObject({ coverage: 'unavailable', samples: [] });
      }
    }
    expect(result.stdout).not.toContain('private failure details');
  });

  it('reads metrics only through the fixed loopback Prometheus query APIs', () => {
    const source = readFileSync(script, 'utf8');
    const urls = source.match(/http:\/\/[^'"\s]+/g) ?? [];
    expect(urls).toEqual(['http://127.0.0.1:9090/api/v1/query_range', 'http://127.0.0.1:9090/api/v1/query?']);
    expect(source).not.toMatch(/method=|data=|urlopen\([^)]*data/);
  });

  it('only ever reads: no command in it can change the host', () => {
    expect(source).not.toMatch(
      /['"]docker['"],\s*['"](?:restart|stop|kill|rm|start|update|exec|run|pause|cp)['"]/
    );
    expect(source).not.toMatch(/systemctl|reboot|open\([^)]*['"][wa]/);
  });

  it('runs only from main, by a person, with pinned SSH and read-only repository access', () => {
    const workflow = parse(workflowText);
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    const job = workflow.jobs.inspect;
    expect(job.environment).toBe('ci-main');
    expect(job.if).toContain("github.triggering_actor != 'github-actions[bot]'");
    expect(job.if).toContain('refs/heads/{0}');
    expect(workflowText).toContain('-o StrictHostKeyChecking=yes');
    expect(workflowText).toContain('-o GlobalKnownHostsFile=/dev/null');
    expect(workflowText).toContain('< scripts/ci/inspect-engine-restart-evidence.py');
    expect(workflowText).toContain('^(-|[0-9a-f]{8})$');
  });
});
