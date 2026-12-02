"""E-17 T: per job id in the argv file, print status, timings, transcript length + sha256 + segment count (no text)."""
import sys, json, hashlib; F = sys.argv[1]; sys.argv = [sys.argv[0], 'x']; exec(open('/root/e17/e17t-submit.py').read().split("if sys.argv[1] == 'submit'")[0])
def walk(o, p=''):
    if isinstance(o, dict):
        for k, v in o.items(): yield from walk(v, p + '.' + k)
    elif isinstance(o, list): yield p, ('list', len(o))
    else: yield p, ('str', len(o)) if isinstance(o, str) else ('v', o)
for i in open(F).read().split():
    st, j = req('GET', f'/audio/transcription-jobs/{i}', h=A)
    keys = {p: v for p, v in walk(j) if not p.startswith('.resolvedSpec')}
    txt = j.get('resultText'); rm = j.get('resultMetadata') or {}; segs = rm.get('segments')
    print(json.dumps({'id': i, 'http': st, 'status': j.get('status'), 'error': j.get('errorMessage') or j.get('errorCode'),
        'created': j.get('createdAt'), 'started': j.get('startedAt'), 'completed': j.get('completedAt'),
        'chars': len(txt) if isinstance(txt, str) else None, 'sha': hashlib.sha256(txt.encode()).hexdigest()[:16] if isinstance(txt, str) else None,
        'segs': len(segs) if isinstance(segs, list) else None, 'audio_s': rm.get('duration_seconds'), 'proc_s': rm.get('processing_time_seconds')}))
    if '--keys' in open('/proc/self/cmdline').read(): print(json.dumps(keys)[:2500])
