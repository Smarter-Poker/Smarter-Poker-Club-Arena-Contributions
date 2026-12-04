#!/usr/bin/env python3
"""One manual read-only host diagnostic for an engine restart outside a break.

EngineRestartedOutsideTheBreak says the process uptime fell; it cannot say
who ended the process. That answer lives only on engine-01: the container's
state and restart count, Docker's event stream (die / kill / health_status),
the sp-autoheal log, the kernel log (an OOM kill), the systemd units that run
releases, and the last lines the dying process wrote. Without them a restart
is recorded with "root cause not established" (incident b6151c69, 2026-11-14).

This reads those sources for one bounded window and prints structured fields
and MASKED line templates only: every uuid, hex id, number, quoted string,
URL and e-mail is replaced before anything leaves this process, so no raw log
line, user id, chip amount or secret is exported. It never writes, restarts,
signals or changes anything on the host. The serving container's identity is
read before and after, and the run refuses if it is not the expected release.

An optional focus prefix (one 8-character tournament or table id prefix) also
keeps the masked templates of every engine line that names it, with the
prefix itself masked too, so one event's refusals inside the window can be
read without exporting any line. For that prefix it also keeps a bounded,
timestamped sequence of the masked elimination-sweep lines (Eliminated,
BOUNTY, horse_rebuy_decision, bust batches, sweep and scheduler reports), plus
the process-wide elimination scheduler lines, so the shape of each sweep pass
can be read in order. Aggregate elimination scheduler and sweep-step series
for the window are read from the local Prometheus (127.0.0.1:9090) with a
fixed list of queries; those are counts and durations with enumerated labels.

For public reachability incidents the Caddy unit journal is counted by fixed
event types, and the local node exporter supplies TCP counters. A missing
entry does not establish which hop failed. Access rows carry their log
timestamps; an upgraded socket can be logged when that connection ends.
"""
import datetime
import http.client
import json
import re
import selectors
import subprocess
import sys
import time
import urllib.parse
import urllib.request

CONTAINER = 'club-arena-engine'
AUTOHEAL = 'sp-autoheal'
READ_BUDGET_S = 60
MAX_LINES = 3_000_000
MAX_TEMPLATES = 200
TAIL_LINES = 60
MAX_WINDOW_MINUTES = 60
MAX_AGE_DAYS = 7
STAMP = re.compile(r'^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z\s')
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.IGNORECASE)
HEX = re.compile(r'\b[0-9a-f]{6,}\b', re.IGNORECASE)
NUM = re.compile(r'(?<![A-Za-z_])-?\d+(?:\.\d+)?')
QUOTED = re.compile(r"'[^']{0,200}'|\"[^\"]{0,200}\"")
URL = re.compile(r'\b[a-z][a-z0-9+.-]*://\S+', re.IGNORECASE)
EMAIL = re.compile(r'\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b')
# Lines that describe the process lifecycle. Everything else is only counted.
LIFECYCLE = re.compile(
    r'FATAL|Uncaught|Unhandled|uncaughtException|unhandledRejection|shutdown|SIGTERM|SIGINT|SIGKILL'
    r'|Received shutdown|deadline|Leadership|leadership|liveness|process\.exit|heap|out of memory'
    r'|JavaScript heap|Allocation failed|ECONNRESET|Connection terminated|terminating connection'
    r'|draining|supervisor|Starting|http_listening|listening on|boot', re.IGNORECASE)
KERNEL = re.compile(r'oom|out of memory|killed process|segfault|general protection', re.IGNORECASE)
UNIT = re.compile(r'start|stop|restart|kill|fail|exit|deactivat|timeout', re.IGNORECASE)
# Elimination-sweep lines kept, in order and with their timestamps, for the focus prefix.
SWEEP = re.compile(
    r'Eliminated|BOUNTY|bounty|horse_rebuy_decision|rebuy|bust|knockout|elimination|sweep|scheduler'
    r'|finishing_ladder|balance|Tournament\.', re.IGNORECASE)
# Process-wide scheduler lines that carry no tournament prefix.
SCHEDULER = re.compile(r'elimination_scheduler|EliminationScheduler|elimination_sweep', re.IGNORECASE)
MAX_SWEEP_LINES = 4000
PROMETHEUS = 'http://127.0.0.1:9090/api/v1/query_range'
PROM_STEP_S = 15
# Fixed queries only; nothing from the dispatcher reaches a query string but the window.
PROM_QUERIES = {
    'schedulerQueueDepth': 'max(poker_tournament_elimination_scheduler_queue_depth)',
    'schedulerOldestWaitMs': 'max(poker_tournament_elimination_scheduler_oldest_wait_ms)',
    'schedulerSlotsInflight': 'max(poker_tournament_elimination_scheduler_slots_inflight)',
    'schedulerStalledSlots': 'max(poker_tournament_elimination_scheduler_stalled_slots)',
    'schedulerRegistered': 'max(poker_tournament_elimination_scheduler_registered)',
    'schedulerDispatchPerMin': 'sum by (outcome) (rate(poker_tournament_elimination_scheduler_dispatch_total[1m])) * 60',
    'sweepMeanMs': 'sum(rate(poker_tournament_elimination_sweep_ms_sum[1m])) / sum(rate(poker_tournament_elimination_sweep_ms_count[1m]))',
    'sweepsPerMin': 'sum(rate(poker_tournament_elimination_sweep_ms_count[1m])) * 60',
    'sweepOverrunsPerMin': 'sum by (outcome) (rate(poker_tournament_elimination_sweep_overruns_total[1m])) * 60',
    'stepMeanMs': 'sum by (step) (rate(poker_tournament_elimination_sweep_step_ms_sum[1m])) / sum by (step) (rate(poker_tournament_elimination_sweep_step_ms_count[1m]))',
    'stepMsPerSecond': 'sum by (step) (rate(poker_tournament_elimination_sweep_step_ms_sum[1m]))',
    'stepCallsPerMin': 'sum by (step) (rate(poker_tournament_elimination_sweep_step_ms_count[1m])) * 60',
}
LABEL = re.compile(r'[A-Za-z0-9_.:-]{1,64}')
EVENT_ACTIONS = {'create', 'start', 'restart', 'die', 'kill', 'stop', 'destroy', 'oom', 'pause',
                 'unpause', 'update'}


def mask(payload):
    text = URL.sub('<url>', payload)
    text = EMAIL.sub('<email>', text)
    text = UUID.sub('<id>', text)
    text = HEX.sub('<id>', text)
    text = QUOTED.sub('<s>', text)
    text = NUM.sub('<n>', text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text[:240]


DOCKERD_LEVEL = re.compile(r'level=(warning|error)')
# The engine's own host scripts (engine-up and its background retirement of the
# outgoing container, the release transaction) log through syslog tags.
RELEASE_TAG = re.compile(r' (engine-up[a-z-]*|engine-release[a-z-]*|engine-supervisor)(\[\d+\])?: ')
DOCKERD_FIELD = re.compile(r'\b(msg|error|container|exec|stream)=("(?:[^"\\]|\\.)*"|\S+)')


def mask_keep_words(payload):
    # Dockerd's own warning/error text names its failure ("OCI runtime exec
    # failed", "context deadline exceeded"); quoted strings are kept, every
    # address, identifier and number is still masked.
    text = URL.sub('<url>', payload)
    text = EMAIL.sub('<email>', text)
    text = UUID.sub('<id>', text)
    text = HEX.sub('<id>', text)
    text = NUM.sub('<n>', text)
    return re.sub(r'\s+', ' ', text).strip()[:400]


def read_dockerd_failures(argv):
    events, release_lines, per_minute, scanned = [], [], {}, 0
    for line in stream(argv):
        if line is None:
            break
        scanned += 1
        stamp = line.split(' ', 1)[0][:16]
        per_minute[stamp] = per_minute.get(stamp, 0) + 1
        if RELEASE_TAG.search(line) and len(release_lines) < 200:
            parts = line.split(' ', 1)
            release_lines.append({'at': parts[0][:32], 'line': mask_keep_words(parts[1] if len(parts) == 2 else line)})
        if 'dockerd' in line and DOCKERD_LEVEL.search(line) and len(events) < 200:
            fields = {k: mask_keep_words(v) for k, v in DOCKERD_FIELD.findall(line)}
            events.append({'at': line.split(' ', 1)[0][:32], 'level': DOCKERD_LEVEL.search(line).group(1), **fields})
    return {'linesScanned': scanned, 'hostLinesPerMinute': per_minute, 'dockerdFailures': events,
            'releaseHostLines': release_lines}


HOST_PRESSURE_QUERIES = {
    'load1': 'node_load1',
    'cpuBusyFraction': '1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[1m]))',
    'cpuIowaitFraction': 'avg by (instance) (rate(node_cpu_seconds_total{mode="iowait"}[1m]))',
    'cpuStealFraction': 'avg by (instance) (rate(node_cpu_seconds_total{mode="steal"}[1m]))',
    'cpuPressureWaitingFraction': 'rate(node_pressure_cpu_waiting_seconds_total[1m])',
    'ioPressureWaitingFraction': 'rate(node_pressure_io_waiting_seconds_total[1m])',
    'memoryPressureWaitingFraction': 'rate(node_pressure_memory_waiting_seconds_total[1m])',
    'memoryAvailableBytes': 'node_memory_MemAvailable_bytes',
    'cpus': 'count by (instance) (node_cpu_seconds_total{mode="idle"})',
    'engineEventLoopP99Ms': 'max(poker_event_loop_delay_p99_ms)',
    'forksPerSecond': 'rate(node_forks_total[1m])',
    'procsBlocked': 'node_procs_blocked',
    'procsRunning': 'node_procs_running',
    'contextSwitchesPerSecond': 'rate(node_context_switches_total[1m])',
    'tcpListenOverflowsPerSecond': 'rate(node_netstat_TcpExt_ListenOverflows[1m])',
    'tcpListenDropsPerSecond': 'rate(node_netstat_TcpExt_ListenDrops[1m])',
    'tcpRetransmitsPerSecond': 'rate(node_netstat_Tcp_RetransSegs[1m])',
}


def read_host_pressure(start, end):
    # Fixed read-only range queries against the host's own loopback Prometheus.
    # Only numbers leave: one series per query, 15 s step.
    import urllib.parse
    import urllib.request
    out = {}
    for name, query in HOST_PRESSURE_QUERIES.items():
        params = urllib.parse.urlencode({'query': query, 'start': start.timestamp(),
                                         'end': end.timestamp(), 'step': '15'})
        try:
            with urllib.request.urlopen(PROMETHEUS + '?' + params, timeout=10) as r:
                body = json.loads(r.read().decode('utf-8'))
            series = (body.get('data') or {}).get('result') or []
            # One entry per scrape target (instance/job names only), so two
            # hosts are never read as one.
            out[name] = {
                mask_keep_words(str((one.get('metric') or {}).get('instance') or (one.get('metric') or {}).get('job') or 'all')):
                    [[datetime.datetime.fromtimestamp(float(t), datetime.timezone.utc).strftime('%H:%M:%SZ'),
                      round(float(v), 4)] for t, v in one.get('values') or []]
                for one in series[:6]}
        except Exception:
            out[name] = 'unreadable'
    return out


# The exporter calls the private engine /health and requires 2xx + valid JSON.
# Prometheus 'up' instead measures the two independent /metrics scrapes.
ORIGIN_SIGNALS = {
    ('poker_health_exporter_scrape_ok', 'engine_health_exporter'): ('privateHealthJsonOk', 10),
    ('up', 'engine_health_exporter'): ('healthExporterScrapeUp', 10),
    ('up', 'engine_game_server'): ('engineMetricsScrapeUp', 15),
}


class NoOriginRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def origin_health(start, end, fetch=None):
    # A range vector read at one instant returns the actual scrape timestamps.
    # A range query over an instant selector could repeat an older reading.
    duration = int((end - start).total_seconds())
    selector = '{job=~"engine_health_exporter|engine_game_server",__name__=~"poker_health_exporter_scrape_ok|up"}'
    params = urllib.parse.urlencode({'query': selector + f'[{duration + 1}s]', 'time': iso(end)})
    url = 'http://127.0.0.1:9090/api/v1/query?' + params
    report = {name: {'coverage': 'unavailable', 'intervalSeconds': cadence, 'samples': []}
              for name, cadence in ORIGIN_SIGNALS.values()}
    try:
        if fetch is None:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoOriginRedirect())
            with opener.open(url, timeout=5) as response:
                raw = response.read(131073)
        else:
            raw = fetch(url)
        if len(raw) > 131072:
            return report
        body = json.loads(raw)
        data = body['data']
        if body['status'] != 'success' or data['resultType'] != 'matrix':
            return report
        rows = data['result']
        if not isinstance(rows, list) or len(rows) > 12 or body.get('warnings'):
            return report
        for identity, (name, cadence) in ORIGIN_SIGNALS.items():
            matching = [row for row in rows if (row['metric'].get('__name__'), row['metric'].get('job')) == identity]
            if not matching:
                report[name]['coverage'] = 'no_samples'
                continue
            # An ambiguous or invalid series cannot substitute for this target.
            if len(matching) != 1:
                continue
            values = matching[0].get('values')
            if not isinstance(values, list) or len(values) > duration // 5 + 2:
                continue
            points = []
            for pair in values:
                if not isinstance(pair, list) or len(pair) != 2:
                    break
                stamp, value = pair
                if (type(stamp) not in (float, int) or not start.timestamp() - 1 < stamp <= end.timestamp()
                        or value not in ('0', '1') or (points and stamp <= points[-1][0])):
                    break
                if stamp >= start.timestamp():
                    points.append([stamp, int(value)])
            else:
                if not points:
                    report[name]['coverage'] = 'no_samples'
                    continue
                times = [start.timestamp(), *(p[0] for p in points), end.timestamp()]
                max_gap = max(right - left for left, right in zip(times, times[1:]))
                report[name].update({
                    'coverage': 'gaps' if max_gap > 1.5 * cadence else 'sampled',
                    'maxGapSeconds': round(max_gap, 3),
                    'lastSampleAgeAtEndSeconds': round(times[-1] - times[-2], 3),
                    'samples': [[datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat(
                        timespec='milliseconds').replace('+00:00', 'Z'), value] for t, value in points],
                })
    except (ValueError, TypeError, KeyError, AttributeError, OSError, OverflowError, http.client.HTTPException):
        pass
    return report


def parse_instant(text):
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', text or ''):
        raise RuntimeError('window_start_refused')
    return datetime.datetime.strptime(text, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc)


def iso(moment):
    return moment.strftime('%Y-%m-%dT%H:%M:%SZ')


def window(start_text, minutes_text, now):
    start = parse_instant(start_text)
    if not re.fullmatch(r'[0-9]{1,2}', minutes_text or '') or not 5 <= int(minutes_text) <= MAX_WINDOW_MINUTES:
        raise RuntimeError('window_minutes_refused')
    end = start + datetime.timedelta(minutes=int(minutes_text))
    if end > now or now - start > datetime.timedelta(days=MAX_AGE_DAYS):
        raise RuntimeError('window_refused')
    return start, end


def run(argv, timeout=20):
    return subprocess.run(argv, capture_output=True, text=True, errors='replace', timeout=timeout)


def identity(expected):
    raw = run(['docker', 'container', 'inspect', '-f',
               '{{.Id}} {{.Image}} {{index .Config.Labels "sp.release.sha"}}', CONTAINER]).stdout.strip()
    fields = raw.split()
    if (len(fields) != 3 or not re.fullmatch(r'[0-9a-f]{64}', fields[0])
            or not re.fullmatch(r'sha256:[0-9a-f]{64}', fields[1]) or fields[2] != expected):
        raise RuntimeError('container_identity_refused')
    return {'containerId': fields[0][:12], 'imageId': fields[1][7:19], 'releaseSha': fields[2]}


def container_state(name):
    result = run(['docker', 'container', 'inspect', name])
    if result.returncode != 0:
        return {'present': False}
    try:
        data = json.loads(result.stdout)[0]
    except Exception:
        return {'present': True, 'readable': False}
    state = data.get('State') or {}
    health = state.get('Health') or {}
    host = data.get('HostConfig') or {}
    labels = (data.get('Config') or {}).get('Labels') or {}
    return {
        'present': True,
        'containerId': str(data.get('Id', ''))[:12],
        'created': data.get('Created'),
        'restartCount': data.get('RestartCount'),
        'restartPolicy': (host.get('RestartPolicy') or {}).get('Name'),
        'autohealLabel': labels.get('autoheal'),
        'status': state.get('Status'),
        'startedAt': state.get('StartedAt'),
        'finishedAt': state.get('FinishedAt'),
        'exitCode': state.get('ExitCode'),
        'oomKilled': state.get('OOMKilled'),
        'error': mask(str(state.get('Error') or '')),
        'healthStatus': health.get('Status'),
        'healthFailingStreak': health.get('FailingStreak'),
        # Docker keeps only the last five probes; they describe now, not the window.
        'healthLog': [{'start': entry.get('Start'), 'end': entry.get('End'),
                       'exitCode': entry.get('ExitCode'), 'output': mask(str(entry.get('Output') or ''))}
                      for entry in (health.get('Log') or [])[-5:]],
    }


def docker_events(start, end):
    argv = ['docker', 'events', '--since', iso(start), '--until', iso(end), '--format', '{{json .}}',
            '--filter', f'container={CONTAINER}', '--filter', f'container={AUTOHEAL}']
    result = run(argv, timeout=30)
    events = []
    for line in result.stdout.splitlines()[:2000]:
        try:
            event = json.loads(line)
        except Exception:
            continue
        action = str(event.get('Action') or event.get('status') or '')
        base = action.split(':', 1)[0].strip()
        if base not in EVENT_ACTIONS and not base.startswith('health_status') and base != 'exec_die':
            continue
        attributes = (event.get('Actor') or {}).get('Attributes') or {}
        nanos = event.get('timeNano')
        events.append({
            'at': (datetime.datetime.fromtimestamp(int(nanos) / 1e9, datetime.timezone.utc)
                   .isoformat(timespec='milliseconds') if nanos else None),
            'action': mask(action) if base == 'exec_die' else action[:80],
            'container': attributes.get('name'),
            'exitCode': attributes.get('exitCode'),
            'signal': attributes.get('signal'),
            'releaseSha': attributes.get('sp.release.sha'),
        })
    return {'readOk': result.returncode == 0, 'count': len(events), 'events': events}


def stream(argv):
    process = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                               errors='replace', bufsize=1)
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ)
    started = time.monotonic()
    scanned = 0
    try:
        while True:
            if time.monotonic() - started > READ_BUDGET_S or scanned >= MAX_LINES:
                yield None
                return
            if not selector.select(timeout=1):
                if process.poll() is not None:
                    return
                continue
            line = process.stdout.readline()
            if not line:
                return
            scanned += 1
            yield line
    finally:
        try:
            process.kill()
        except Exception:
            pass


def add_template(bucket, template, when):
    entry = bucket.get(template)
    if entry is None:
        if len(bucket) >= MAX_TEMPLATES:
            entry = bucket.setdefault('<more templates>', {'count': 0, 'first': when, 'last': when})
        else:
            entry = bucket[template] = {'count': 0, 'first': when, 'last': when}
    entry['count'] += 1
    entry['last'] = when


def ordered(bucket):
    return [{'template': template, **entry}
            for template, entry in sorted(bucket.items(), key=lambda item: (item[1]['first'] or '', -item[1]['count']))]


def read_container_log(name, start, end, keep, boundary=None, focus=None):
    templates, per_minute, tail, focused, sweep = {}, {}, [], {}, []
    sweep_dropped = 0
    scanned, truncated, first, last = 0, False, None, None
    argv = ['docker', 'logs', '--since', iso(start), '--until', iso(end), '--timestamps', name]
    for line in stream(argv):
        if line is None:
            truncated = True
            break
        scanned += 1
        if len(line) > 8192:
            continue
        stamp = STAMP.match(line)
        when = (stamp.group(1) + '.' + (stamp.group(2) or '0')[:3] + 'Z') if stamp else None
        payload = line[stamp.end():] if stamp else line
        if when:
            first = first or when
            last = when
            minute = when[:16]
            per_minute[minute] = per_minute.get(minute, 0) + 1
        if boundary and when and when < boundary:
            tail.append({'at': when, 'line': mask(payload)})
            if len(tail) > TAIL_LINES:
                tail.pop(0)
        if keep(payload):
            add_template(templates, mask(payload), when)
        if focus and focus in payload:
            add_template(focused, mask(payload.replace(focus, '<F>')), when)
        if focus and sweep_line(payload, focus):
            if len(sweep) < MAX_SWEEP_LINES:
                sweep.append({'at': when, 'focus': focus in payload,
                              'line': mask(payload.replace(focus, '<F>'))})
            else:
                sweep_dropped += 1
    return {'linesScanned': scanned, 'readTruncated': truncated, 'firstLineAt': first, 'lastLineAt': last,
            'linesPerMinute': per_minute, 'templates': ordered(templates),
            'focusTemplates': ordered(focused) if focus else None,
            'sweepLines': sweep if focus else None, 'sweepLinesDropped': sweep_dropped if focus else None,
            'tailBeforeBoundary': tail if boundary else None, 'boundary': boundary}


def sweep_line(payload, focus):
    # A focus line describing the elimination sweep, or a process-wide
    # scheduler line. Both are masked; the prefix itself never leaves.
    if focus and focus in payload:
        return bool(SWEEP.search(payload))
    return bool(SCHEDULER.search(payload))


def prom_series(start, end, fetch=None):
    fetch = fetch or (lambda url: urllib.request.urlopen(url, timeout=5).read())
    out = {}
    for name, query in PROM_QUERIES.items():
        url = PROMETHEUS + '?' + urllib.parse.urlencode(
            {'query': query, 'start': iso(start), 'end': iso(end), 'step': f'{PROM_STEP_S}s'})
        try:
            data = json.loads(fetch(url))
            series = []
            for result in (data.get('data') or {}).get('result') or []:
                labels = {key: value for key, value in (result.get('metric') or {}).items()
                          if LABEL.fullmatch(str(key)) and LABEL.fullmatch(str(value))}
                points = []
                for stamp, value in (result.get('values') or [])[:400]:
                    try:
                        number = float(value)
                    except Exception:
                        continue
                    if number != number or number in (float('inf'), float('-inf')):
                        continue
                    points.append([iso(datetime.datetime.fromtimestamp(float(stamp), datetime.timezone.utc)),
                                   round(number, 3)])
                series.append({'labels': labels, 'points': points})
            out[name] = {'readOk': data.get('status') == 'success', 'series': series[:60]}
        except Exception:
            out[name] = {'readOk': False, 'series': []}
    return out


def read_journal(argv, keep):
    templates, scanned = {}, 0
    for line in stream(argv):
        if line is None:
            break
        scanned += 1
        if keep(line):
            parts = line.split(' ', 1)
            add_template(templates, mask(parts[1] if len(parts) == 2 else line), parts[0][:32])
    return {'linesScanned': scanned, 'templates': ordered(templates)}


CADDY_ROW_LIMIT = 5000


def caddy_event(row):
    message = row.get('MESSAGE')
    if not isinstance(message, str):
        return None
    if row.get('SYSLOG_IDENTIFIER') == 'systemd' and row.get('UNIT') == 'caddy.service':
        for prefix, category in [('Started ', 'unit_started'), ('Stopped ', 'unit_stopped'),
                                 ('Reloaded ', 'unit_reloaded'), ('Failed ', 'unit_failed')]:
            if message.startswith(prefix):
                return category
        return None
    if row.get('_SYSTEMD_UNIT') != 'caddy.service':
        return None
    try:
        entry = json.loads(message)
    except ValueError:
        return None
    if not isinstance(entry, dict):
        return None
    logger, msg = entry.get('logger'), str(entry.get('msg') or '').lower()
    if logger == 'http.stdlib' and 'tls handshake error' in msg:
        return 'tls_handshake_timeout' if 'timeout' in msg else 'tls_handshake_error'
    request = entry.get('request')
    if not isinstance(request, dict) or request.get('host') not in ('engine.smarter.poker', 'engine.smarter.poker:443'):
        return None
    status = entry.get('status')
    if not isinstance(status, int):
        return None
    if logger == 'http.log.error' and status in (502, 503, 504):
        return 'gateway_http_' + str(status)
    if not isinstance(logger, str) or not logger.startswith('http.log.access') or request.get('method') != 'GET':
        return None
    if request.get('uri') == '/health':
        headers = request.get('headers')
        if isinstance(headers, dict) and headers.get('User-Agent') == ['club-arena-engine-crash-watch']:
            if 100 <= status <= 599:
                return 'watch_health_' + str(status // 100) + 'xx'
    if status == 101 and str(request.get('uri') or '').startswith('/ws/table/'):
        return 'table_socket_101_logged'
    return None


def caddy_evidence(start, end):
    result = {'readOk': False, 'rowsRead': 0, 'truncated': False, 'events': {}}
    # journalctl caps JSON fields at 4096 bytes by default. The extra row
    # distinguishes a complete window from one limited by the output budget.
    try:
        raw = run(['journalctl', '-u', 'caddy.service', '--since', start.strftime('%Y-%m-%d %H:%M:%S UTC'),
                   '--until', end.strftime('%Y-%m-%d %H:%M:%S UTC'), '--no-pager', '-o', 'json',
                   '--output-fields=MESSAGE,UNIT,SYSLOG_IDENTIFIER,_SYSTEMD_UNIT',
                   '-n', str(CADDY_ROW_LIMIT + 1)], timeout=8)
    except (OSError, subprocess.TimeoutExpired):
        return result
    if raw.returncode:
        return result
    lines = raw.stdout.splitlines()
    result.update(readOk=True, rowsRead=min(len(lines), CADDY_ROW_LIMIT), truncated=len(lines) > CADDY_ROW_LIMIT)
    for line in lines[-CADDY_ROW_LIMIT:]:
        try:
            row = json.loads(line)
            stamp = datetime.datetime.fromtimestamp(int(row['__REALTIME_TIMESTAMP']) / 1e6, datetime.timezone.utc)
        except (ValueError, TypeError, KeyError, OverflowError, OSError):
            continue
        if not start <= stamp <= end:
            continue
        category = caddy_event(row)
        if category:
            when = stamp.isoformat(timespec='milliseconds')
            event = result['events'].setdefault(category, {'count': 0, 'firstAt': when, 'lastAt': when})
            event['count'] += 1
            event['lastAt'] = when
    return result


def parse_focus(text):
    # '-' means none; otherwise one 8-character lowercase hex prefix (a
    # tournament or table id prefix, as the engine logs them).
    if text == '-':
        return None
    if not re.fullmatch(r'[0-9a-f]{8}', text or ''):
        raise RuntimeError('focus_refused')
    return text


def main(expected, start_text, minutes_text, focus_text='-'):
    if not re.fullmatch(r'[0-9a-f]{40}', expected or ''):
        raise RuntimeError('expected_sha_refused')
    focus = parse_focus(focus_text)
    start, end = window(start_text, minutes_text, datetime.datetime.now(datetime.timezone.utc))
    before = identity(expected)
    engine = container_state(CONTAINER)
    started_at = str(engine.get('startedAt') or '')
    # The current process's own start is the boundary: lines before it were
    # written by whatever ran before, and the last of them are the ones that
    # say how it ended.
    boundary = None
    if re.match(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}', started_at) and iso(start) <= started_at[:19] + 'Z' <= iso(end):
        boundary = started_at[:23] + 'Z' if len(started_at) >= 23 else started_at[:19] + '.000Z'
    report = {
        'schemaVersion': 1,
        'observedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'engineSha': expected,
        'window': {'start': iso(start), 'end': iso(end)},
        'focusPrefixGiven': focus is not None,
        'identityBefore': before,
        'hostBootedAt': run(['uptime', '-s']).stdout.strip()[:32],
        'engineContainer': engine,
        'autohealContainer': container_state(AUTOHEAL),
        'dockerEvents': docker_events(start, end),
        'autohealLog': read_container_log(AUTOHEAL, start, end, lambda payload: True),
        'engineLog': read_container_log(CONTAINER, start, end, lambda payload: bool(LIFECYCLE.search(payload)),
                                        boundary, focus),
        'eliminationSeries': prom_series(start, end),
        'kernelLog': read_journal(['journalctl', '-k', '--since', start.strftime('%Y-%m-%d %H:%M:%S UTC'),
                                   '--until', end.strftime('%Y-%m-%d %H:%M:%S UTC'), '--no-pager',
                                   '-o', 'short-iso'], lambda line: bool(KERNEL.search(line))),
        'unitJournal': read_journal(['journalctl', '--since', start.strftime('%Y-%m-%d %H:%M:%S UTC'),
                                     '--until', end.strftime('%Y-%m-%d %H:%M:%S UTC'), '--no-pager',
                                     '-o', 'short-iso', '-u', 'club-arena-engine*', '-u', 'docker.service'],
                                    lambda line: bool(UNIT.search(line))),
        'hostPressure': read_host_pressure(start, end),
        'originHealth': origin_health(start, end),
        'caddyIngress': caddy_evidence(start, end),
        'hostJournal': read_dockerd_failures(['journalctl', '--since', start.strftime('%Y-%m-%d %H:%M:%S UTC'),
                                              '--until', end.strftime('%Y-%m-%d %H:%M:%S UTC'), '--no-pager',
                                              '-o', 'short-iso']),
    }
    report['identityAfter'] = identity(expected)
    report['rawLogsExported'] = False
    report['readOnly'] = True
    print(json.dumps(report, sort_keys=True))


def cli(argv):
    try:
        if len(argv) not in (4, 5):
            raise RuntimeError('argument_refused')
        main(*argv[1:])
        return 0
    except Exception:
        # Never emit subprocess output, exception messages, URLs or log bodies.
        print('{"readOnly":true,"status":"diagnostic_refused","rawLogsExported":false}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(cli(sys.argv))
