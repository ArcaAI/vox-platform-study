#!/usr/bin/env python3
"""TASK-1184 W7 E-1: speech test audio for a REAL ASR engine, made by the lab's own TTS (no recordings, no PHI).
Whisper on tones or noise does unrepresentative decode work, so E-1 drives it with synthesized English speech.
Runs on lab-load: POST /api/v1/speech/synthesize (OpenAI-shaped, `x-api-key` = the loadgen tenant key), WAV out,
resampled to 16 kHz mono PCM16, sentences joined with pauses (real end-of-utterance points). The text is invented,
generic clinical-style dialogue.
usage: make-speech-audio.py <out-dir> [files=8]     env: HOPE_API_URL, and HOPE_API_KEY (tenant key with TTS scope)
       or HOPE_BEARER + HOPE_TENANT (a platform admin acting in the tenant; the loadgen key has no TTS scope)"""
import audioop, io, json, os, random, struct, sys, urllib.request, wave

OUT = sys.argv[1]; NFILES = int(sys.argv[2]) if len(sys.argv) > 2 else 8
URL = os.environ['HOPE_API_URL'].rstrip('/') + '/api/v1/speech/synthesize'
AUTH = ({'Authorization': 'Bearer ' + os.environ['HOPE_BEARER'], 'x-tenant-id': os.environ['HOPE_TENANT']} if os.environ.get('HOPE_BEARER') else {'x-api-key': os.environ['HOPE_API_KEY']})
SENT = [
    "Good morning, please have a seat and tell me what brings you in today.",
    "I have had a dry cough for about two weeks and it gets worse at night.",
    "Have you noticed any fever, chills, or shortness of breath with it?",
    "No fever, but I feel tired in the afternoons and I sleep poorly.",
    "Are you taking any medicines at the moment, including anything over the counter?",
    "Only a vitamin supplement and the inhaler I was given last winter.",
    "How often have you needed the inhaler over the last few days?",
    "Maybe twice a day, mostly after climbing the stairs at work.",
    "I would like to listen to your chest and check your oxygen level.",
    "Take a slow deep breath in through your mouth, and now breathe out.",
    "Your lungs sound mostly clear, with a little wheeze on the left side.",
    "Your oxygen saturation is ninety seven percent, which is reassuring.",
    "I think this is most likely a post viral cough with some airway irritation.",
    "We will increase the inhaler for two weeks and review you after that.",
    "If you develop a high temperature or chest pain, please come back sooner.",
    "Do you have any questions about the plan or the medicines?",
    "Should I stay away from work, or is it fine to keep going?",
    "You can keep working, but rest when you can and drink plenty of water.",
    "I will send a summary of today's visit to your usual doctor.",
    "Thank you, that makes sense, and I will book the follow up on my way out.",
]

def tts(text):
    body = json.dumps({'input': text, 'response_format': 'wav'}).encode()
    req = urllib.request.Request(URL, data=body, headers={'Content-Type': 'application/json', **AUTH}, method='POST')
    data = urllib.request.urlopen(req, timeout=120).read()
    w = wave.open(io.BytesIO(data)); sr, ch, sw = w.getframerate(), w.getnchannels(), w.getsampwidth(); pcm = w.readframes(w.getnframes())
    if ch > 1: pcm = audioop.tomono(pcm, sw, 0.5, 0.5)
    if sw != 2: pcm = audioop.lin2lin(pcm, sw, 2)
    if sr != 16000: pcm, _ = audioop.ratecv(pcm, 2, 1, sr, 16000, None)
    return pcm, sr

os.makedirs(OUT, exist_ok=True)
cache = {}
for i, s in enumerate(SENT):
    cache[i], src_sr = tts(s)
    print(f'sentence {i}: {len(cache[i]) / 32000:.1f} s (TTS {src_sr} Hz)', flush=True)
rng = random.Random(1184)
for f in range(NFILES):
    order = list(range(len(SENT))); rng.shuffle(order); pcm = b''
    while len(pcm) < 32000 * 75:  # about 75 s of audio per file
        for i in order:
            pcm += cache[i] + b'\x00\x00' * int(16000 * rng.uniform(0.6, 1.4))  # 0.6-1.4 s pause: an end of utterance
            if len(pcm) >= 32000 * 75: break
    path = os.path.join(OUT, f'speech-{f}.wav')
    with wave.open(path, 'wb') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(pcm)
    print(f'{path}: {len(pcm) / 32000:.1f} s')
