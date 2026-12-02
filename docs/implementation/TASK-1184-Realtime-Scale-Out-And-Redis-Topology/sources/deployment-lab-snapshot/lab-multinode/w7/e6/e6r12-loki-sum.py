"""E-6 r12: Loki 'Audio durability wait failed' / 'Audio ack lag is high' per run and pod (stream labels hold the fields;
the same record can arrive twice with a different observed_timestamp, so rows are de-duplicated on ts + pod + session + text)."""
import gzip,json,sys,collections
for r in sys.argv[1:]:
    T0=next(float(l.split()[0]) for l in open(f"e6r12-{r}/events.log") if " kill vmstop " in l)
    c=collections.Counter(); f={}; la={}; errs=collections.Counter(); pods={}; seen=set(); dup=0
    for l in gzip.open(f"loki-{r}.jsonl.gz","rt"):
        o=json.loads(l); st=o['stream']; t=o['ts']/1e9-T0; pod=st.get('k8s_pod_name','?')[-5:]
        u=(o['ts'],pod,st.get('sessionId'),o['line'])
        if u in seen: dup+=1; continue
        seen.add(u); pods[pod]=st.get('k8s_node_name','')
        k='durability-wait-failed' if o['line'].startswith('Audio durability wait failed') else 'ack-lag-high' if o['line'].startswith('Audio ack lag') else o['line'][:40]
        key=(k,pod); c[key]+=1; f.setdefault(key,t); la[key]=t
        if k=='durability-wait-failed': errs[f"{st.get('exception_type','?')}: {st.get('exception_message','?')}"]+=1
    print(f"== {r} (T0 {T0:.3f}); pods in Loki: {pods}; duplicate rows dropped {dup}")
    for k in sorted(c): print(f"  {k[0]:24} {k[1]} ({pods[k[1]]}) {c[k]:4}  first T{f[k]:+.1f}  last T{la[k]:+.1f}")
    print("  durability-wait-failed error text:", dict(errs))
