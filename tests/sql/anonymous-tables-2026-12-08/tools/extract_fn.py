import re, sys
dump, names = sys.argv[1], sys.argv[2:]
want = set(names)
out = []
with open(dump, encoding='utf8', errors='replace') as f:
    cur = None; tag = None
    for line in f:
        if cur is None:
            m = re.match(r'CREATE (?:OR REPLACE )?FUNCTION (public|smarter_private)\.([a-z0-9_]+)\(', line)
            if m and (m.group(2) in want or f"{m.group(1)}.{m.group(2)}" in want):
                cur = [line.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION', 1)]; tag = None
                continue
        else:
            cur.append(line)
            if tag is None:
                m = re.search(r'AS (\$[A-Za-z_]*\$)', line)
                if m:
                    tag = m.group(1)
                    if line.rstrip().endswith(tag + ';') and line.count(tag) >= 2:
                        out.append(''.join(cur)); cur = None
                    continue
            elif line.rstrip().endswith(tag + ';'):
                out.append(''.join(cur)); cur = None
sys.stdout.write('\n'.join(out))
