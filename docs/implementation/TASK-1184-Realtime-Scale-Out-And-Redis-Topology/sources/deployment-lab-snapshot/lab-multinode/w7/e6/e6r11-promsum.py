import re,sys
for r in sys.argv[1:]:
    lines=open(f"{r}/prom.txt").read().splitlines()
    w=None; q=None; res={}
    for l in lines:
        m=re.match(r"== window (\w+):",l)
        if m: w=m.group(1); continue
        if l.startswith("# "): q=l[2:]; continue
        if l.startswith("  ") and w and q:
            lab=l.strip().rsplit(" ",1)
            res.setdefault((w,q),[]).append((lab[0],lab[1]))
    print("==",r)
    for w in ("pre","lag","post"):
        def hq(metric,qq,lab="{}"):
            for (ww,qs),v in res.items():
                if ww==w and qs.startswith(f"histogram_quantile({qq},") and metric in qs and ("outcome" in qs)==(lab!="{}"):
                    for k,x in v:
                        if k==lab: return "–" if x=="NaN" else f"{float(x):.2f}"
            return "–"
        def s(metric):
            for (ww,qs),v in res.items():
                if ww==w and metric in qs and qs.startswith("sum by"): return ", ".join(f"{k.split(chr(39))[3] if chr(39) in k else k}={float(x):.0f}" for k,x in v)
        print(f"  {w}: ack-lag p50/p95/p99 {hq('ack_lag_seconds',0.5)}/{hq('ack_lag_seconds',0.95)}/{hq('ack_lag_seconds',0.99)} s | unacked p50/p95/p99 {hq('unacked_frames',0.5)}/{hq('unacked_frames',0.95)}/{hq('unacked_frames',0.99)} | met-wait p99 {hq('durability_wait',0.99,chr(123)+chr(39)+'outcome'+chr(39)+': '+chr(39)+'met'+chr(39)+chr(125))} s")
        print(f"     unmet: {s('durability_unmet')} | acks: {s('ack_sent_total')} | waits: {s('wait_seconds_count')}")
    g=[re.match(r"  T0([+-]\d+) s: (.*)",l) for l in lines]; print("  gauge max/min:", " ".join(f"{m.group(1)}:{m.group(2).strip().replace(' ','/')}" for m in g if m))
