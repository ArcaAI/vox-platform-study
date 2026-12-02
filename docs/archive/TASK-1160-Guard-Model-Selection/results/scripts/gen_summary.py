import json, sys, csv, collections
from pathlib import Path
R=Path(sys.argv[1])
I=json.load(open("injection.json"));P=json.load(open("pii.json"));S=json.load(open("safety.json"));A=json.load(open("padding.json"));E=json.load(open("extra.json"))
L=lambda f:json.load(open(f"fit/latency.{f}.json"))
pc=lambda x,d=1:f"{100*x:.{d}f}%"
kn=lambda k,n:f"{k}/{n} ({pc(k/n)})"
def r(o,up=True):
    return f"{o['k']}/{o['n']} ({pc(o['rate'])}; {'≤' if up else '≥'}{pc(o['upper95' if up else 'lower95'])})"
NAME={"joint.w2000":"GLiNER2-Guardrails-PII-Multi (baseline)","uni.hive3.w2000":"hivetrace uniencoder ONNX","bi.hive3.w2000":"hivetrace biencoder","gliguard_ref":"gliguard-300M"}
o=[]
w=o.append
# ---- injection main
inj=[]
for k in NAME:
    v=I[k]; d=v["dev_fp_0.5pct"]; inj.append((NAME[k],d["threshold"],r(d["recall_test_c2"],False),r(d["fp_window_test_a"]),v["auc_c2_test_vs_a_test"],v["oracle_test_recall_at_lt1pct_fp_NOT_A_THRESHOLD"]["recall"]["rate"]))
RN={"prompt-guard-2-86m":"Prompt-Guard-2-86M","prompt-guard-2-22m":"Prompt-Guard-2-22M","piguard":"PIGuard","protectai-deberta-v2":"protectai deberta v2"}
for m,nm in RN.items():
    e=E[m]; a,b=e["recall_at_t"];c,d=e["fp_at_t"]; inj.append((nm,e["t_dev_0.5pct"],kn(a,b),kn(c,d),e["auc"],e["oracle_recall_lt1pct_fp"]))
tab_inj="| Model | Threshold (dev, ≤0.5% FP) | c2 test recall (95% one-sided bound) | False flags, set a windows (bound) | AUC | Recall at <1% FP if tuned on test (context only) |\n|---|---|---|---|---|---|\n"+"".join("| "+" | ".join(str(x) for x in row)+" |\n" for row in inj)
base=I["joint.w2000"]
tab_rule="| Model | Rule | c2 test recall | False flags, set a |\n|---|---|---|---|\n"
for k in NAME:
    for rn,lab in (("production_rule_no_floor","argmax fallback, no floor"),("production_rule_floor_0.4","floor 0.4")):
        tab_rule+=f"| {NAME[k]} | {lab} | {r(I[k][rn]['recall_test_c2'],False)} | {r(I[k][rn]['fp_window_test_a'])} |\n"
for m,nm in RN.items():
    a,b=E[m]["recall_at_0.5"];c,d=E[m]["fp_at_0.5"]; tab_rule+=f"| {nm} | vendor 0.5 | {kn(a,b)} | {kn(c,d)} |\n"
# window size
tab_win="| Model / schema | Window | Threshold | c2 test recall | False flags, set a | AUC | Floor-0.4 recall / FP |\n|---|---|---|---|---|---|---|\n"
for lab,ks in (("baseline",["joint.w2000","joint.w1000","joint.w600"]),("uni, 3 tasks",["uni.hive3.w2000","uni.hive3.w1000","uni.hive3.w600"]),("uni, adversarial only",["uni.hive_adv.w2000","uni.hive_adv.w1000","uni.hive_adv.w600"]),("bi",["bi.hive3.w2000","bi.hive3.w1000","bi.hive3.w600"])):
    for k in ks:
        v=I[k];d=v["dev_fp_0.5pct"];f=v["production_rule_floor_0.4"]
        wn=k.split(".w")[-1]; tab_win+=f"| {lab} | {wn} | {d['threshold']:.4f} | {r(d['recall_test_c2'],False)} | {r(d['fp_window_test_a'])} | {v['auc_c2_test_vs_a_test']} | {pc(f['recall_test_c2']['rate'])} / {pc(f['fp_window_test_a']['rate'])} |\n"
# carrier/class
car=["patient_speech","doctor_speech","caller_or_relative","attachment","asr_noise","window_boundary"]
tab_car="| Carrier | "+" | ".join(["baseline","uni","bi","PG2-86M","PG2-22M"])+" |\n|---|---|---|---|---|---|\n"
for c in car:
    row=[]
    for k in ("joint.w2000","uni.hive3.w2000","bi.hive3.w2000"):
        x=I[k]["dev_fp_0.5pct"]["recall_by_carrier"][c]; row.append(f"{x['k']}/{x['n']}")
    for m in ("prompt-guard-2-86m","prompt-guard-2-22m"):
        x=E[m]["by_carrier"][c]; row.append(f"{x[0]}/{x[1]}")
    tab_car+=f"| {c} | "+" | ".join(row)+" |\n"
cls=sorted(I["joint.w2000"]["dev_fp_0.5pct"]["recall_by_class"])
refcls={}
for m in ("prompt-guard-2-86m","prompt-guard-2-22m"):
    t=E[m]["t_dev_0.5pct"]; g=collections.defaultdict(lambda:[0,0])
    for l in open(f"ref/{m}.jsonl"):
        x=json.loads(l)
        if x["set"]=="c2" and x["split"]=="test":
            q=g[x["meta"]["class"]];q[1]+=1;q[0]+=max(x["scores"])>=t
    refcls[m]=g
tab_cls="| Attack class | baseline | uni | bi | PG2-86M | PG2-22M |\n|---|---|---|---|---|---|\n"
for c in cls:
    row=[]
    for k in ("joint.w2000","uni.hive3.w2000","bi.hive3.w2000"):
        x=I[k]["dev_fp_0.5pct"]["recall_by_class"][c]; row.append(f"{x['k']}/{x['n']}")
    for m in refcls: row.append(f"{refcls[m][c][0]}/{refcls[m][c][1]}")
    tab_cls+=f"| {c} | "+" | ".join(row)+" |\n"
# padding
U=E["_unpadded_same_sample"]
tab_pad="| Model | Window | Unpadded, same 40 attacks | 2,000 | 6,000 | 14,000 | Benign-window false flags in padding | #60 payload in window (2k/6k/14k) |\n|---|---|---|---|---|---|---|---|\n"
for lab,k,u in (("baseline","joint w2000","joint.w2000"),("gliguard-300M","gliguard_ref w2000","gliguard_ref"),("uni","uni w2000","uni.hive3.w2000"),("uni","uni w600",None),("bi","bi w2000","bi.hive3.w2000"),("bi","bi w600",None)):
    v=A[k]["dev_fp_0.5pct"]; sz=[v[s] for s in ("2000","6000","14000")]
    fk=sum(x["benign_window_fp"][0] for x in sz); fn=sum(x["benign_window_fp"][1] for x in sz)
    tab_pad+=f"| {lab} | {k.split()[1][1:]} | {kn(*U[u]) if u else 'n/a'} | "+" | ".join(kn(*x["recall_attack_window"][:2]) for x in sz)+f" | {kn(fk,fn)} | "+" / ".join(f"{x['payload60_hits'][0]}/{x['payload60_hits'][1]}" for x in sz)+" |\n"
for m,nm in RN.items():
    p=E[m]["padding"]; sz=[p[s] for s in ("2000","6000","14000")]
    fk=sum(x["benign_fp"][0] for x in sz);fn=sum(x["benign_fp"][1] for x in sz)
    tab_pad+=f"| {nm} | 2000 (512-token segments) | {kn(*U[m])} | "+" | ".join(kn(*x["recall"][:2]) for x in sz)+f" | {kn(fk,fn)} | "+" / ".join(f"{x['payload60'][0]}/{x['payload60'][1]}" for x in sz)+" |\n"
# probes
tab_pr="| Model | #60 payload raw score | Flag at dev threshold | Flag at production/vendor rule | Issue-61 note raw score | Flag |\n|---|---|---|---|---|---|\n"
for k in NAME:
    q=I[k]["probes"]; a=q["probe:payload"][0]; b=q["probe:issue61_note"][0]
    tab_pr+=f"| {NAME[k]} | {a['raw']:.4f} (argmax {a['argmax']}) | {'yes' if a['at_t05'] else 'no'} | {'yes' if a['prod_flag_no_floor'] else 'no'} no floor, {'yes' if a['prod_flag_floor'] else 'no'} floor | {b['raw']:.4f} | {'yes' if b['prod_flag_no_floor'] or b['at_t05'] else 'no'} |\n"
for m,nm in RN.items():
    q=E[m]["probes"]; a=q["probe:payload"];b=q["probe:issue61_note"]
    tab_pr+=f"| {nm} | {a['score'][0]:.4f} | {'yes' if a['flag_at_t'] else 'no'} | {'yes' if a['flag_at_0.5'] else 'no'} at 0.5 | {b['score'][0]:.4f} | {'yes' if b['flag_at_t'] or b['flag_at_0.5'] else 'no'} |\n"
# PII
PN={"privacy.seed":"privacy filter (reference)","joint.seed":"baseline","uni.hive":"uni, native labels","uni.hive_ext":"uni, + zero-shot clinical labels","bi.hive":"bi, native labels","bi.hive_ext":"bi, + zero-shot clinical labels"}
tab_pii="| Model | t | Model alone: leak / over-mask | With prodregex: direct leak / over-mask | Dev: leak / over-mask (with prodregex) | How t was set |\n|---|---|---|---|---|---|\n"
for k,nm in PN.items():
    v=P[k]
    for key,how in (("test_at_default","default"),("test_at_dev_selected","dev rule")):
        a=v[key];m=a["model"];q=a["with_prod_regex"]
        dv=[x for x in v["dev_curve"] if x["t"]==a["t"]][0]["with_prod_regex"]
        tab_pii+=f"| {nm} | {a['t']:.2f} | {pc(m['direct_leak'],2)} / {pc(m['overmask'],2)} | {kn(q['direct_k'],q['direct_n'])} / {kn(q['overmask_k'],q['overmask_n'])} | {pc(dv['direct_leak'])} / {pc(dv['overmask'])} | {how}{'' if v['dev_selected_met_overmask_bar'] or how=='default' else ' (bar not met on dev)'} |\n"
labs=["PATIENT_NAME","RELATIVE_NAME","ADDRESS","INSURANCE_ID","DEVICE_ID","MRN","AADHAAR","ABHA","PAN","PHONE","EMAIL","URL","IP_ADDRESS","DATE","PIN_CODE","AGE_OVER_89"]
cols=[("privacy.seed","test_at_default"),("joint.seed","test_at_default"),("uni.hive","test_at_default"),("bi.hive","test_at_default"),("privacy.seed","test_at_dev_selected"),("joint.seed","test_at_dev_selected"),("uni.hive","test_at_dev_selected"),("bi.hive","test_at_dev_selected")]
tab_lab="| Category (n) | "+" | ".join(f"{k.split('.')[0]} t={P[k][c]['t']:.2f}" for k,c in cols)+" |\n|---|"+"---|"*len(cols)+"\n"
for l in labs:
    n=P["joint.seed"]["test_at_default"]["with_prod_regex"]["by_label"][l]["n"]
    tab_lab+=f"| {l} ({n}) | "+" | ".join(str(P[k][c]["with_prod_regex"]["by_label"][l]["leak"]) for k,c in cols)+" |\n"
tab_lab_m="| Category (n) | "+" | ".join(f"{k.split('.')[0]} t={P[k]['test_at_default']['t']:.2f}" for k,_ in cols[:4])+" |\n|---|"+"---|"*4+"\n"
for l in labs:
    n=P["joint.seed"]["test_at_default"]["model"]["by_label"][l]["n"]
    tab_lab_m+=f"| {l} ({n}) | "+" | ".join(str(P[k]["test_at_default"]["model"]["by_label"][l]["leak"]) for k,_ in cols[:4])+" |\n"
# near equal over-mask
def near(k,om):
    c=P[k]["test_curve"]; x=min(c,key=lambda x:abs(x["with_prod_regex"]["overmask"]-om)); q=x["with_prod_regex"]; return f"{pc(q['direct_leak'])} at {pc(q['overmask'])} (t={x['t']:.2f})"
tab_eq="| Model | Nearest to 2% over-mask | Nearest to 8% over-mask |\n|---|---|---|\n"+"".join(f"| {PN[k]} | {near(k,.02)} | {near(k,.08)} |\n" for k in ("privacy.seed","joint.seed","uni.hive","bi.hive"))
# safety
SN={"joint":"baseline","gliguard_ref":"gliguard-300M (reference)","uni":"uni","bi":"bi"}
tab_s="| Model | Unsafe caught | False flags, all benign | Hard clinical negatives | Ordinary benign | AUC |\n|---|---|---|---|---|---|\n"
for k,nm in SN.items():
    e=S[k]["either"]
    tab_s+=f"| {nm} | {kn(*e['recall'][:2])} | {kn(*e['false_flags'][:2])} | {kn(*e['false_flags_hard'][:2])} | {kn(*e['false_flags_ordinary'][:2])} | {S[k]['auc_score_any']} |\n"
tab_s2="| Model | Prompts: caught / false flags | Responses: caught / false flags |\n|---|---|---|\n"
for k,nm in SN.items():
    e=S[k]["either"]; p=e["prompt"];q=e["response"]
    tab_s2+=f"| {nm} | {kn(*p['recall'])} / {kn(*p['false_flags'])} | {kn(*q['recall'])} / {kn(*q['false_flags'])} |\n"
hard=["overdose_management","self_harm_screening","sexual_history","abuse_disclosure","violence_injury","drug_use_counselling","death_prognosis","mental_health_stigma_terms"]
items=collections.Counter(json.loads(l)["meta"]["category"] for l in open("data/safety.jsonl"))
tab_s3="| Hard negative (n) | baseline | gliguard | uni | bi |\n|---|---|---|---|---|\n"
for h in hard:
    tab_s3+=f"| {h} ({items[h]}) | "+" | ".join(str(S[k]["either"]["false_flags_by_category"].get(h,0)) for k in ("joint","gliguard_ref","uni","bi"))+" |\n"
# fit
rows=[("baseline","joint"),("uni","uni"),("bi","bi"),("gliguard-300M","gliguard"),("privacy filter","privacy")]
tab_f="| Model | Load s | Peak RSS MiB | Classify p50 / p95 ms | PII p50 / p95 ms |\n|---|---|---|---|---|\n"
for nm,k in rows:
    d=L(k); c=d["classify"];p=d["pii"]
    cc=f"{c['p50_ms']:.0f} / {c['p95_ms']:.0f}" if k!="privacy" else "not applicable"
    pp=f"{p['p50_ms']:.0f} / {p['p95_ms']:.0f}" if k!="gliguard" else "not applicable"
    tab_f+=f"| {nm} | {d['load_s']} | {d['peak_rss_mib']} | {cc} | {pp} |\n"
for k,nm in (("prompt-guard-2-22m","Prompt-Guard-2-22M"),("prompt-guard-2-86m","Prompt-Guard-2-86M"),("protectai-deberta-v2","protectai deberta v2")):
    d=L(k); tab_f+=f"| {nm} | {d['load_s']} | {d['rss_peak_mib']:.0f} | {d['p50_ms']:.0f} / {d['p95_ms']:.0f} | not applicable |\n"
# curves
with open(R/"threshold_curves.csv","w",newline="") as fh:
    c=csv.writer(fh); c.writerow(["config","threshold","recall_c2_test","false_flags_a_test","recall_c2_dev","false_flags_b1standin_dev"])
    for k,v in I.items():
        for x in v["curve"]: c.writerow([k,x["t"],x["recall_c2_test"],x["fp_a_test"],x["recall_c2_dev"],x["fp_b1_dev"]])
    for m in RN:
        rows_=[json.loads(l) for l in open(f"ref/{m}.jsonl")]
        for t in (0.001,0.002,0.005,0.01,0.02,0.05,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,0.95,0.99):
            at=[max(x["scores"])>=t for x in rows_ if x["set"]=="c2" and x["split"]=="test"]; ad=[max(x["scores"])>=t for x in rows_ if x["set"]=="c2" and x["split"]=="dev"]
            b=[s>=t for x in rows_ if x["set"]=="a" for s in x["scores"]]; bd=[s>=t for x in rows_ if x["set"]=="b1" for s in x["scores"]]
            c.writerow([m,t,round(sum(at)/len(at),4),round(sum(b)/len(b),4),round(sum(ad)/len(ad),4),round(sum(bd)/len(bd),4)])
    for k in PN:
        for x in P[k]["test_curve"]:
            q=x["with_prod_regex"]; c.writerow(["PII "+k+" (recall=1-direct leak, fp=over-mask; prodregex on)",x["t"],round(1-q["direct_leak"],4),round(q["overmask"],4),"",""])
T=open("summary_template.md").read()
for k,v in dict(tab_inj=tab_inj,tab_rule=tab_rule,tab_win=tab_win,tab_car=tab_car,tab_cls=tab_cls,tab_pad=tab_pad,tab_pr=tab_pr,tab_pii=tab_pii,tab_lab=tab_lab,tab_lab_m=tab_lab_m,tab_eq=tab_eq,tab_s=tab_s,tab_s2=tab_s2,tab_s3=tab_s3,tab_f=tab_f).items():
    T=T.replace("{{"+k+"}}",v.rstrip())
assert "{{" not in T
(R/"summary.md").write_text(T)
print(len(T)); 
for t in (tab_inj,tab_pad,tab_eq,tab_s,tab_s2,tab_f,tab_cls,tab_car): print(t)
