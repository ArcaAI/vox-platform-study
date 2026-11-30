# TASK-1118 — voice the SYNTHETIC encounter transcripts with macOS system speech (`say`), one voice per speaker,
# into 16 kHz mono PCM16 WAVs for the ALaaS e2e harness (E2E_WAV). Not HOPE's TTS service.
# Usage: python3 -I 09-make-audio.py GEN,HEME,ORTH
import json, os, re, subprocess, sys, tempfile, wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'testdata', 'audio')
os.makedirs(OUT, exist_ok=True)
VOICES = {'Doctor': 'Rishi', 'Attendant': 'Aman'}
GAP_MS = 350


def turns(transcript):
    for line in transcript.splitlines():
        m = re.match(r'^\s*(Doctor|Patient|Attendant)\s*:\s*(.+)$', line)
        if m:
            yield m.group(1), m.group(2).strip()


def synth(text, voice, tmp):
    aiff = os.path.join(tmp, 'x.aiff')
    wav = os.path.join(tmp, 'x.wav')
    subprocess.run(['say', '-v', voice, '-o', aiff, text], check=True)
    subprocess.run(['afconvert', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav], check=True)
    with wave.open(wav) as w:
        return w.readframes(w.getnframes())


def render(transcript, patient_voice, path):
    silence = b'\x00\x00' * int(16000 * GAP_MS / 1000)
    frames = []
    with tempfile.TemporaryDirectory() as tmp:
        for spk, text in turns(transcript):
            voice = patient_voice if spk == 'Patient' else VOICES[spk]
            frames.append(synth(text, voice, tmp))
            frames.append(silence)
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes(b''.join(frames))
    with wave.open(path) as w:
        return round(w.getnframes() / 16000, 1)


manifest = []
for code in sys.argv[1].split(','):
    d = json.load(open(os.path.join(ROOT, 'testdata', f'{code}.json')))
    pv = 'Tara' if d['patient']['gender'].lower().startswith('f') else 'Aman'
    jobs = [('nv-e1', d['encounters_new_visit'][0]), ('rv-e1', d['encounters_revisit'][0]), ('rv-e2', d['encounters_revisit'][1])]
    for label, enc in jobs:
        path = os.path.join(OUT, f'{code}-{label}.wav')
        secs = render(enc['transcript'], pv, path)
        manifest.append({'dept': code, 'label': label, 'encounterId': enc['id'], 'file': os.path.relpath(path, ROOT), 'seconds': secs, 'words': len(enc['transcript'].split()), 'patientVoice': pv})
        print(code, label, secs, 's', flush=True)
json.dump(manifest, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=1)
