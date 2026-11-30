# R2 - ASR and NER best practice (researched 2026-11-02)

Evidence caveat: official docs for faster-whisper, WhisperX, NeMo, pyannote, HF, John Snow Labs and GLiNER pages were only partly retrievable; the fetched faster-whisper README does not document most decoding options. Several items below are engineering inference, marked (inference). Items marked [search] were seen in search results, not opened in full.

## 1. Language forcing / wrong script
- Always pass an explicit language (whisper.cpp `-l en`; `auto` is opt-in). Detection otherwise uses the first ~30 s and is fragile on noise or code-switching. Accept: no per-request `auto`. Sources: https://github.com/ggml-org/whisper.cpp/blob/master/examples/cli/README.md (fetched 2026-11-02, undated); [search] https://discuss.huggingface.co/t/whisper-for-arabic-english-speech-with-indian-accent/173020 (forum, undated).
- Script check per segment (inference): reject or re-decode any segment whose letters are mostly outside Latin script (Unicode block test). Re-decode once with `--suppress-regex` for Malayalam code points, or a prompt-free retry, then flag `script_mismatch`. Accept: rate of non-Latin segments reported per release; target < 1% on the Indian-English test set. whisper.cpp exposes `--suppress-regex`, but I found no study on it fixing wrong-script output. Evidence for this practice is weak.
- Script-aware training loss exists for code-switch pairs with distinct scripts: [search] https://arxiv.org/pdf/2601.00935 (2026, TTS augmentation) and https://www.arxiv.org/pdf/2312.08856 (2023). Relevant only if the team fine-tunes; the Malayalam GGUF build is probably the root cause, so compare against a stock English-capable large-v3 on the same audio.

## 2. Hallucination mitigation
- Enable VAD before decoding (whisper.cpp `--vad` + model; faster-whisper `vad_filter=True`, Silero, default removes silences > 2 s). Sources: whisper.cpp README above; https://github.com/SYSTRAN/faster-whisper (fetched). Accept: no decode on non-speech spans.
- Set `condition_on_previous_text=False` (whisper.cpp: `--max-context 0`) for streaming. Context carry-over amplifies errors: https://arxiv.org/abs/2603.06193 (2026-03-06, rev. 2026-06-22). Forum corroboration only: https://github.com/openai/whisper/discussions/679. Accept: A/B on the 11-21% wrong-script rate.
- Keep thresholds explicit and logged: whisper.cpp defaults no-speech 0.60, entropy 2.40, logprob -1.00 (README above). Compression-ratio ~2.4 is the upstream Whisper default (not verified here). Drop or flag segments failing them.
- Post-filter with a "bag of hallucinations" list: https://arxiv.org/abs/2501.11378 (2025-01-20, ICASSP 2025); ~1% of transcripts hallucinate, 38% of those harmful: https://arxiv.org/abs/2402.08021 (2024-02-12).
- Initial prompts: no evidence found that they are safe; vendor docs and forums hint prompts seed invented content (inference). Name invention: keep patient/doctor names out of the prompt, and mark proper names without a lexicon match as low confidence. Evidence weak.

## 3. Numbers, doses, laterality
- Add a number guard (inference, no study found): extract numbers and units from each segment and flag `numeric_low_confidence` when token logprob is low, a unit is missing, or magnitude is implausible (e.g. weight 366 kg, "D6 000 IU"). Show flagged values in the UI and exclude them from auto-filled structured fields.
- Laterality: treat "left/right" as a critical-term class; flag when low-probability or contradicting other mentions. No Whisper laterality study exists (searched, none).
- Measure with term-restricted WER, not overall WER: MedWER (term-restricted WER, 19,373-entry list, bootstrap CIs) https://arxiv.org/abs/2609.05728 (2026-09-04). Also report numeric-token error rate and laterality error count on a hand-labelled set; psychiatric-consultation study argues plain WER hides clinical errors: [search] https://aclanthology.org/2025.icnlsp-1.36.pdf (2025). A dropped decimal (50.4 to 504 Gy) example is a README only: [search] https://awesome.ecosyste.ms/projects/github.com%2Fsjswerdloff%2Ftranscriber-radrx.
- Hotwords/prompt biasing and ITN for medical numbers: I found no validated evidence. Evaluate in-house.
- Non-native accent raises error rates; GPT-4o post-correction helped in a pilot: [search] https://www.medrxiv.org/content/10.1101/2025.08.29.25333548v1.full.txt. LLM post-correction can itself invent values, so require it never to alter flagged numbers (inference).

## 4. Diarization
- Streaming options: Streaming Sortformer (NVIDIA, arrival-time ordering) https://arxiv.org/abs/2507.18446 (2025-07-24); abstract gives no DER or latency numbers, so benchmark on your audio. pyannote/diart not verified here.
- Role assignment (doctor/patient) is separate from diarization: text-based BERT role classifier on ~27.5k utterances [search] https://www.medrxiv.org/content/10.1101/2025.08.14.25332837.full.pdf (2025); training-free LLM refinement [search] https://arxiv.org/pdf/2509.15082 (2025). Accept: 2-speaker clinical test set, report DER and role accuracy.
- Evidence that labels improve note quality is weak: Corti says its note models do not use diarization labels [search] https://docs.corti.ai/stt/diarization.md (undated). Ticket should include an A/B of notes with and without labels, not assume gain. Role labels are clearly needed for assertion logic (patient-reported vs clinician-stated) (inference).

## 5. Assertion status
- Use a separate assertion stage with at least: present, absent, possible/hypothetical, conditional, family/someone-else, historical. Fixing "everything PRESENT" is the first acceptance test: seeded negation sentences must yield absent.
- Rule baseline: ConText/medspaCy handles negation and uncertainty per its README https://github.com/medspacy/medspacy (fetched, undated, beta); it does not claim family/historical there.
- Transformer/LLM: LoRA-tuned Llama 3.1-8B weighted 0.962 vs BioBERT 0.957 on i2b2 2010 test per search summary [search] https://arxiv.org/pdf/2503.17425 (2025-03-21; the abstract itself reports 0.962 accuracy vs GPT-4o 0.901 and no i2b2 numbers, so confirm in the PDF). Family-category numbers (LLaMA2 ~0.92 vs ConText 0.72) are unverified [search] https://arxiv.org/pdf/2401.17602 (2024). Evidence comparable across labels is weak; build an in-house gold set and report per-label F1.
- Clinical-conversation text differs from i2b2 notes; expect lower scores (inference).

## 6. False LAB_VALUE labels
- Post-validate: LAB_VALUE span must contain a digit or a recognised qualitative result (positive/negative/raised) and, where possible, a lab test or unit (inference; no source found). Rejects "Not", "good", and pain scores (route pain 0-10 to a separate label).
- Per-label confidence thresholds, tuned on a validation set; GLiNER is zero-shot with a score threshold https://arxiv.org/abs/2311.08526 (2023-11-14; abstract does not discuss thresholds, so the threshold advice is inference).
- Gazetteers of test names and units to cross-check; report precision/recall per entity type, not micro-average. Acceptance: LAB_VALUE precision >= target on a labelled sample of the 1,705 entities (current 43%).
- Evidence for these practices is engineering convention, not a cited study.
