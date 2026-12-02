"""E-6 r12: e6r11-acktl.sh output as a table. Each row = a 30 s window ENDING at T0+o (scrape 15 s, so +/- 15 s).
Columns: tick / resume acks sent, durability unmet by reason, waits met / unmet."""
import re,sys
for f in sys.argv[1:]:
    rows=[]; cur=None; sec=None
    for l in open(f):
        m=re.match(r'@@ (\S+) (-?\d+)',l)
        if m: cur={'o':int(m.group(2))}; rows.append(cur); run=m.group(1); continue
        if l.startswith('# '): sec=l; continue
        m=re.match(r"\s+\{'(\w+)': '(\w+)'\} ([\d.]+)",l)
        if m and cur is not None: cur[m.group(2)]=float(m.group(3))
    print(f"== {run}: window [T0+o-30, T0+o]")
    print("   o   tick  resume  ready | error  short  reconn | met  unmet")
    for r in rows:
        g=lambda k: int(round(r.get(k,0)))
        print(f"{r['o']:+5d} {g('tick'):6d} {g('resume'):6d} {g('ready'):6d} | {g('error'):5d} {g('short'):6d} {g('reconnected'):6d} | {g('met'):4d} {g('unmet'):5d}")
