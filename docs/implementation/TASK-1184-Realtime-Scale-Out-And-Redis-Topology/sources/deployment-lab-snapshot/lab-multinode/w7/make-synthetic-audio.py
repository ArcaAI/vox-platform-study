#!/usr/bin/env python3
"""TASK-1184 W7: synthetic 16 kHz mono PCM16 'speech-like' WAVs for the CPU-phase load driver.
The lab's synthetic ASR engine accepts any audio, so the lab never needs real voice recordings
(no PHI). 5 files x 60 s: 1.5-4 s modulated-tone bursts with noise, 0.5-1.2 s silences. Seeded.
usage: make-synthetic-audio.py <out-dir>"""
import sys, wave, struct, math, random
out = sys.argv[1]; sr = 16000
for k in range(5):
    rnd = random.Random(1184 + k); frames = bytearray(); t = 0
    while t < 60 * sr:
        burst = int(sr * rnd.uniform(1.5, 4.0)); f0 = rnd.uniform(110, 220)
        for i in range(burst):
            x = i / sr; env = math.sin(math.pi * i / burst)
            v = env * (0.35 * math.sin(2 * math.pi * f0 * x) * (1 + 0.5 * math.sin(2 * math.pi * 4 * x)) + 0.08 * rnd.uniform(-1, 1))
            frames += struct.pack('<h', int(max(-1, min(1, v)) * 32767 * 0.6))
        sil = int(sr * rnd.uniform(0.5, 1.2)); frames += b'\x00\x00' * sil; t += burst + sil
    w = wave.open(f"{out}/synthetic-{k}.wav", 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(bytes(frames)); w.close()
