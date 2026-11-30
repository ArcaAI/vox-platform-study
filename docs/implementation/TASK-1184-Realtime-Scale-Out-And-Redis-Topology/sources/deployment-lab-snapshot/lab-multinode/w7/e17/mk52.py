import wave
r = wave.open('/root/e17/e17t-10min.wav'); p = r.getparams(); d = r.readframes(r.getnframes()); r.close()
w = wave.open('/root/e17/e17t-21min.wav', 'wb'); w.setparams(p)
for _ in range(2): w.writeframes(d)
w.close(); r = wave.open('/root/e17/e17t-21min.wav'); print(r.getnframes() / r.getframerate(), 's')
