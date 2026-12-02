#!/usr/bin/env python3
"""TASK-1184 E-19 (OD-W7-42) client-side transcript integrity. usage: e19_an.py <fault probe.json> <baseline probe.json> [fault epoch s]
Per session, from the probe's wire view (every transcript message: seq, ms, final, utteranceIndex, resultType, start, end):
  W1 seq contiguous from 1 with no gap (a re-send of an already-seen seq is counted separately, as a duplicate);
  W2 no duplicate FINAL per utteranceIndex (segments; a 'gloss' reuses an index and is excluded);
  W3 every utteranceIndex that had a partial has a final;
  W4 final count and the set of final utteranceIndex values equal the baseline session with the same idx (same audio offset);
  W5 nothing inbound after finalize ended (inboundAfterFinalizeEnd) and no final after the session's last final... (= W1/W2);
plus acked-audio from verify.py separately. Any W1-W5 violation fails the run. No content/WER comparison (OD-W7-42)."""
import json, sys, collections
F = json.load(open(sys.argv[1]))['sessions']; B = {s.get('idx'): s for s in json.load(open(sys.argv[2]))['sessions']}
TK = float(sys.argv[3]) * 1000 if len(sys.argv) > 3 else None
def view(s):
    w = s.get('wire') or []
    seqs = [x[0] for x in w]; seen = set(); dupseq = 0
    for q in seqs:
        if q in seen: dupseq += 1
        seen.add(q)
    u = sorted(seen); gaps = [x for x in range(1, (u[-1] if u else 0) + 1) if x not in seen]
    fin = [x for x in w if x[2] == 1 and (x[4] in (None, 'segment'))]
    part_idx = {x[3] for x in w if x[2] == 0 and x[3] is not None}
    fin_by = collections.Counter(x[3] for x in fin if x[3] is not None)
    # a re-sent final (same seq) is a wire duplicate, not a second final: count finals by unique seq
    fin_seq_by = collections.defaultdict(set)
    for x in fin:
        if x[3] is not None: fin_seq_by[x[3]].add(x[0])
    dupfin = {k: len(v) for k, v in fin_seq_by.items() if len(v) > 1}
    missing_final = sorted(i for i in part_idx if i not in fin_seq_by)
    return dict(n=len(w), first=u[0] if u else None, gaps=gaps, dupseq=dupseq, finals=len({x[0] for x in fin}), fin_idx=set(fin_seq_by),
                dupfin=dupfin, missing_final=missing_final, no_idx=sum(1 for x in fin if x[3] is None), after=s.get('inboundAfterFinalizeEnd') or 0)
fails = collections.Counter(); rows = []
for s in sorted(F, key=lambda s: s.get('idx', 0)):
    v = view(s); b = B.get(s.get('idx')); bv = view(b) if b else None
    hit = TK is not None and (any(c.get('code') in (4504, 4408, 1006, 1001, 1011, 4000) and c['t'] >= TK for c in (s.get('closes') or []) + (s.get('localCloses') or [])) or bool(s.get('kills')))
    f = []
    if v['first'] != 1: f.append('W1-first')
    if v['gaps']: f.append('W1-gap')
    if v['dupfin']: f.append('W2-dupfinal')
    if v['missing_final']: f.append('W3-nofinal')
    if bv is None: f.append('W4-nobaseline')
    elif v['finals'] != bv['finals'] or v['fin_idx'] != bv['fin_idx']: f.append('W4-mismatch')
    if v['after']: f.append('W5-after-finalize')
    if v['no_idx']: f.append('no-utteranceIndex')
    for x in f: fails[x] += 1
    rows.append((s.get('idx'), s['sessionId'][:13], 'hit' if hit else '-', v['n'], v['finals'], bv['finals'] if bv else None, len(v['gaps']), v['dupseq'], len(v['dupfin']), len(v['missing_final']),
                 sorted(v['fin_idx'] ^ bv['fin_idx'])[:6] if bv else None, v['after'], s.get('resumes') and len(s['resumes']), ','.join(f) or 'ok'))
print('sessions', len(F), ' baseline sessions', len(B), ' failures by check', dict(fails) or '{}')
print('sessions hit by the fault:', sum(1 for r in rows if r[2] == 'hit'), ' failing sessions:', sum(1 for r in rows if r[-1] != 'ok'))
print('\nidx | session | hit | wire msgs | finals | baseline finals | seq gaps | re-sent seqs | dup finals | partial w/o final | idx diff vs baseline | inbound after finalize | resumes | verdict')
for r in rows: print(' | '.join(str(x) for x in r))
