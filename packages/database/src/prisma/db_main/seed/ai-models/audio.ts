import { SYSTEM_TENANT_ID } from '../00-constants';
import {
  AiDeploymentKind,
  AiModelAvailability,
  AiModelFormat,
  AiModelSource,
  AiTaskKind,
  ModelCategory,
  ModelTaskType,
  ModelType,
  type AiModelSeed,
} from './shared';

/**
 * Audio catalogue (TASK-860 — the owner's catalogue, exactly): 13 ASR rows,
 * 1 VAD, 2 denoisers, 2 speaker-embedding extractors, plus the Cadence
 * punctuation model (token-classification served IN-PROCESS by `apps/stt`,
 * decision D-4). ids/slugs are UNCHANGED from the previous catalogue for every
 * surviving row (update-in-place on re-seed).
 *
 * Retired here: `whisper-small`, `whisper-large-v3-turbo`,
 * `whisper-large-v3-turbo-gguf` (see `retired.ts`).
 *
 * Cloud rows keep `sourceUri` = the vendor wire id: the STT cloud loaders read
 * `model_config.source_uri` verbatim (`openai_loader.py:67`,
 * `azure_speech_loader.py:200`), and `wireModelId` mirrors it until TASK-862
 * re-points the loaders at the new column.
 */
export const AUDIO_AI_MODELS: AiModelSeed[] = [
  // =========================================================================
  // automatic-speech-recognition — self-hosted (apps/stt, stt-worker)
  // =========================================================================
  {
    // faster-whisper whisper-large-v3-turbo, CTranslate2 (deepdml community
    // conversion). Slug/id kept for pipeline-YAML continuity even though it
    // still reads "int8" — the artifact is served int8_float16.
    id: '80000000-0000-0000-0001-000000000007',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Faster-Whisper Large V3 Turbo (CT2 int8)',
    slug: 'faster-whisper-large-v3-turbo-int8',
    description:
      'whisper-large-v3-turbo converted to CTranslate2 (deepdml community conversion), served int8_float16 by faster-whisper. Resolves by slug at runtime.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'deepdml/faster-whisper-large-v3-turbo-ct2',
    sourceRevision: 'main',
    format: AiModelFormat.FASTER_WHISPER,
    libraryName: 'faster-whisper',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'mit',
    baseModel: 'openai/whisper-large-v3-turbo',
    languages: ['en', 'ml'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 3000,
    // CTranslate2's compute_type vocabulary — resolve_ct2_compute_type()
    // hard-rejects anything outside its validated set.
    computeType: 'int8_float16',
    tags: ['multilingual', 'faster-whisper', 'ctranslate2', 'int8'],
  },
  {
    // NVIDIA Nemotron 3.5 streaming ASR (cache-aware FastConformer-RNNT).
    // Day-1 runtime is transformers `AutoModelForRNNT` (owner decision D-3 /
    // OD-3); the parakeet.cpp GGUF path stays an optional engine. The NVIDIA
    // repo carries the safetensors checkpoint the transformers loader reads.
    id: '80000000-0000-0000-0001-000000000012',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Nemotron 3.5 ASR Streaming 0.6B',
    slug: 'nemotron-3.5-asr-streaming-0.6b',
    description:
      'NVIDIA nemotron-3.5-asr-streaming-0.6b (cache-aware FastConformer-RNNT, 40 locales, OpenMDW-1.1) served by transformers AutoModelForRNNT. No Malayalam.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'nvidia/nemotron-3.5-asr-streaming-0.6b',
    sourceRevision: 'main',
    format: AiModelFormat.SAFETENSOR,
    libraryName: 'transformers',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'openmdw-1.1',
    languages: ['en'],
    provider: 'built-in',
    architecture: 'fastconformer-rnnt',
    memorySizeMb: 1600,
    computeType: 'float16',
    tags: ['streaming', 'multilingual', 'rnnt', 'transformers'],
  },
  {
    // ArcaAI in-house Malayalam+English code-switch full fine-tune of
    // whisper-large-v3-turbo, GGUF (f16) for whisper.cpp. Private Hub repo —
    // the publisher needs the SYSTEM `model-registry:huggingface` token.
    id: '80000000-0000-0000-0001-000000000018',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large ML-EN Code-Switch (whisper.cpp GGUF)',
    slug: 'arcaai-whisper-large-ml-en-gguf',
    description:
      'ArcaAI Malayalam+English code-switch full fine-tune of Whisper Large V3 Turbo, GGUF (f16) for the whisper.cpp ggml runtime via the pywhispercpp binding. Platform default for speech-to-text — the row the seeded realtime-transcription agent actually serves.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-GGUF',
    sourceRevision: 'main',
    format: AiModelFormat.WHISPER_CPP,
    libraryName: 'whisper.cpp',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3-turbo',
    languages: ['ml', 'en'],
    // TASK-938 (owner directive 2026-09-09): the election follows the row the seeded
    // `realtime-transcription` agent SERVES as primary — TASK-934 OD-2's own rule — and this
    // ticket moves the agent back to F16. Quantisation is near-free on accuracy either way
    // (q8_0 0.381 CER @ 7s vs f16 0.386 @ 7s, TASK-934), so this is a revert of the ROW, not
    // a claim that q8_0 measured worse.
    isPlatformDefaultFor: [AiTaskKind.SPEECH_TO_TEXT],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 1700,
    computeType: 'f16',
    // TASK-880 established the decode geometry that used to be the platform keys
    // `stt.whisperCpp.maxAudioSeconds` and `stt.streaming.partialWindowS` — model facts,
    // not box facts, so they ride the row and travel on `ResolvedAsrSpec.models.asr.metadata`.
    //
    // TASK-891 (A5) raised both to 30/30, matched, reasoning that whisper's encoder always
    // processes a fixed 30s mel-spectrogram window so a longer window costs nothing extra.
    // TASK-934 measured that reasoning against live Malayalam-English CER and reverted it:
    // 30s DOUBLES this fine-tune's CER relative to 7s (0.381 -> 0.645, both quantisations) —
    // the encoder's context length is not the same thing as this model's ACCURACY window,
    // which stays 7s. `partialWindowSec` and `maxDecodeWindowSec` are no longer required to
    // match ("so the last partial and the final decode the SAME audio" — the old
    // `session_manager.py` comment): TASK-934 lane S decoupled them into two independent
    // knobs. The final decode stays at this fine-tune's measured 7s accuracy window.
    //
    // TASK-985 (M-58) — the next sentence used to read "the partial window widens to 15s",
    // arguing for a value this row has never carried: `partialWindowSec` below is 6. The
    // MEASUREMENT behind that sentence stands (6s partials scored 31% garbage on English
    // streaming output against 0% at 15s; discharge-clip WER 0.274 -> 0.081 on the merged
    // build) — what is stale is the claim that this row acts on it. It does not, and the
    // seeded agent narrows the tail further still (`streaming.partialWindowSec: 3`, the
    // ALaaS Lane F2 latency arm), so the SERVED partial window is 3s, not 6 and not 15.
    // Treat 6 as an unreverted experiment: widening it is a live A/B arm, not a fix.
    // TASK-985 (ST-3) — `initialPrompt` is the ROW-LEVEL home for a priming prompt, and this row
    // DELIBERATELY DECLARES NONE. Absence is the measured-good configuration, so a row with no
    // opinion produces no priming prompt.
    //
    // ST-3 asked for the bilingual template to move here from `apps/stt`
    // (`language_modes._CODE_SWITCH_PROMPT_TEMPLATE`, rendered per language pair and gated by a
    // hard-coded `WHISPER_CPP_PAIR_PRIMING_PROMPT_ENABLED`), because a prompt A/B needed a code
    // change and a deploy. The MECHANISM moved and is what makes the arm configurable; the VALUE
    // did not, because it was measured on 2026-09-19 (TASK-985 §2.7 / §2.7.1) and is net-harmful
    // in BOTH languages on these weights. Single-variable, on the served f16 GGUF:
    //
    //   English clinical reads   medical_wer   0.885 / 0.935 / 0.918  WITH
    //                                       -> 0.033 / 0.048 / 0.131  WITHOUT
    //                            keyterm recall      0/21 WITH -> 21/21 WITHOUT
    //   Malayalam-English (5 code-switched clinical clips)
    //                            CER   0.896 / 0.946 / 1.000 / 0.924 / 0.904  WITH
    //                               -> 0.474 / 0.695 / 0.940 / 0.720 / 0.722  WITHOUT
    //                            mean CER 0.934 -> 0.710
    //
    // With the prompt on, the decoder returned 31/14/0/26/43 characters against references of
    // 211/203/199/236/302, and one clip produced no final at all. `apps/stt` now ships
    // `WHISPER_CPP_PAIR_PRIMING_PROMPT_ENABLED = False` (owner-approved).
    //
    // The template is RETAINED HERE, and only here, so the arm can be re-run by deliberate act —
    // paste it into this row's `initialPrompt` (or the admin form's Initial prompt field) to turn
    // the prompt back on for every agent that binds this model and sets no prompt of its own:
    //
    //   You are a professional transcriber, fluent in Malayalam and English. You are listening to
    //   a recording in which a person is potentially speaking both Malayalam and English, and no
    //   other languages. They may be speaking only one of these languages. They may have a strong
    //   accent. You are to transcribe utterances of each language accordingly.
    //
    // Why a comment and not a disabled field: `parseAiModelAsrProfile` rejects unknown keys and
    // NAMES them in `rejected`, so a parked `initialPromptDisabled` would WARN on every session
    // resolve for the life of the row.
    //
    // Two facts about how it resolves when a value IS present. The agent's own
    // `instruction.initialPrompt` OVERRIDES this whole — the two are never concatenated, which is
    // what lets `decoding.sources.initialPrompt` name one tier truthfully — so this row is the
    // default for any agent that sets no prompt: a new tenant agent, a cloned reference-set agent
    // whose prompt was cleared, or a sibling created for an A/B. That reach is the reason the
    // value is absent rather than merely unused. And the decoder window is 224 TOKENS
    // (`n_text_ctx / 2`), not 1000 characters: the character cap on the admin field is a sanity
    // check only, and in Malayalam it bounds nothing.
    // TASK-994 (2026-09-21) — `decoding.audioCtx: 768` is the MEASURED whisper.cpp encoder
    // context for THIS code-switch fine-tune: on two independent ml-en recordings (37 + 23 clips),
    // both quantisations and 6/7/10 s windows a reduced context cut CER by 0.05–0.10 (7 s:
    // 0.390 → 0.343 f16, 0.405 → 0.345 q8_0; second recording 0.363 → 0.260) and per-span decode
    // time by ~34 %; live through the WS gateway 768 and 1024 tied on CER (0.368 vs 0.374) and 768
    // committed 18 % earlier, so 768 is the realtime value. Only multiples of 256 are safe on the
    // Metal flash-attention build (640 collapsed the decode); `maxTokens` stays uncapped — a 32–64
    // cap deletes most of a Malayalam span. The en-medical rows below are unmeasured and keep the
    // engine default. Ticket README §6.3b / §6.6.
    // TASK-1055 owner default alignment (2026-10-09): `residency.defaultDevice` GPU 0, with Medical NER and GLiGuard.
    metaData: {
      asr: {
        maxDecodeWindowSec: 7,
        partialWindowSec: 6,
        decoding: {
          audioCtx: 768,
          hotwords: [
            'ceftriaxone',
            'amoxicillin',
            'piperacillin-tazobactam',
            'vancomycin',
            'ceftazidime',
            'azithromycin',
            'metronidazole',
            'troponin',
            'creatinine',
            'metformin',
            'lisinopril',
            'atorvastatin',
            'bisoprolol',
            'apixaban',
            'furosemide',
            'levothyroxine',
            'salbutamol',
            'prednisolone',
            'amlodipine',
            'omeprazole',
          ],
        },
      },
      residency: { defaultDevice: 'gpu0' },
    },
    tags: ['multilingual', 'malayalam', 'english', 'code-switch', 'ggml', 'whisper.cpp', 'private-repo'],
  },
  {
    // Same repo as the f16 row; the quant is chosen by `computeType`, which
    // `whisper_cpp_loader._select_gguf_file` matches the GGUF filename on.
    id: '80000000-0000-0000-0001-000000000019',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large ML-EN Code-Switch (whisper.cpp GGUF q8_0)',
    slug: 'arcaai-whisper-large-ml-en-gguf-q8_0',
    description:
      'ArcaAI Malayalam+English code-switch full fine-tune of Whisper Large V3 Turbo, GGUF (q8_0) for the whisper.cpp ggml runtime via the pywhispercpp binding. First fallback behind the f16 platform default.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-GGUF',
    sourceRevision: 'main',
    format: AiModelFormat.WHISPER_CPP,
    libraryName: 'whisper.cpp',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3-turbo',
    languages: ['ml', 'en'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 900,
    computeType: 'q8_0',
    // TASK-880 — the decode geometry that used to be the platform keys
    // `stt.whisperCpp.maxAudioSeconds` and `stt.streaming.partialWindowS`. Both applied
    // ONE number to every engine on the box; they describe THIS runtime, so they ride
    // the row and travel on `ResolvedAsrSpec.models.asr.metadata`. TASK-934 measured the
    // two windows independently (lane S decoupled them from the earlier "MUST match"
    // rule): 7s remains this fine-tune's accuracy window for the FINAL decode (Malayalam
    // CER doubles at 30s: 0.381 -> 0.645); the PARTIAL window widens to 15s because that is
    // where the streaming damage actually was — a 6s partial window measured 31% garbage
    // on English, 15s measured 0%, and the last partial no longer needs to decode the same
    // span as the final now that the two are independent. Live proof on the merged build:
    // discharge-clip WER 0.274 -> 0.081.
    // TASK-985 (ST-3) — `initialPrompt` is the ROW-LEVEL home for a priming prompt, and this row
    // DELIBERATELY DECLARES NONE. Absence is the measured-good configuration, so a row with no
    // opinion produces no priming prompt.
    //
    // ST-3 asked for the bilingual template to move here from `apps/stt`
    // (`language_modes._CODE_SWITCH_PROMPT_TEMPLATE`, rendered per language pair and gated by a
    // hard-coded `WHISPER_CPP_PAIR_PRIMING_PROMPT_ENABLED`), because a prompt A/B needed a code
    // change and a deploy. The MECHANISM moved and is what makes the arm configurable; the VALUE
    // did not, because it was measured on 2026-09-19 (TASK-985 §2.7 / §2.7.1) and is net-harmful
    // in BOTH languages on these weights. Single-variable, on the served f16 GGUF:
    //
    //   English clinical reads   medical_wer   0.885 / 0.935 / 0.918  WITH
    //                                       -> 0.033 / 0.048 / 0.131  WITHOUT
    //                            keyterm recall      0/21 WITH -> 21/21 WITHOUT
    //   Malayalam-English (5 code-switched clinical clips)
    //                            CER   0.896 / 0.946 / 1.000 / 0.924 / 0.904  WITH
    //                               -> 0.474 / 0.695 / 0.940 / 0.720 / 0.722  WITHOUT
    //                            mean CER 0.934 -> 0.710
    //
    // With the prompt on, the decoder returned 31/14/0/26/43 characters against references of
    // 211/203/199/236/302, and one clip produced no final at all. `apps/stt` now ships
    // `WHISPER_CPP_PAIR_PRIMING_PROMPT_ENABLED = False` (owner-approved).
    //
    // The template is RETAINED HERE, and only here, so the arm can be re-run by deliberate act —
    // paste it into this row's `initialPrompt` (or the admin form's Initial prompt field) to turn
    // the prompt back on for every agent that binds this model and sets no prompt of its own:
    //
    //   You are a professional transcriber, fluent in Malayalam and English. You are listening to
    //   a recording in which a person is potentially speaking both Malayalam and English, and no
    //   other languages. They may be speaking only one of these languages. They may have a strong
    //   accent. You are to transcribe utterances of each language accordingly.
    //
    // Why a comment and not a disabled field: `parseAiModelAsrProfile` rejects unknown keys and
    // NAMES them in `rejected`, so a parked `initialPromptDisabled` would WARN on every session
    // resolve for the life of the row.
    //
    // Two facts about how it resolves when a value IS present. The agent's own
    // `instruction.initialPrompt` OVERRIDES this whole — the two are never concatenated, which is
    // what lets `decoding.sources.initialPrompt` name one tier truthfully — so this row is the
    // default for any agent that sets no prompt: a new tenant agent, a cloned reference-set agent
    // whose prompt was cleared, or a sibling created for an A/B. That reach is the reason the
    // value is absent rather than merely unused. And the decoder window is 224 TOKENS
    // (`n_text_ctx / 2`), not 1000 characters: the character cap on the admin field is a sanity
    // check only, and in Malayalam it bounds nothing.
    // TASK-994 (2026-09-21) — `decoding.audioCtx: 768` is the MEASURED whisper.cpp encoder
    // context for THIS code-switch fine-tune: on two independent ml-en recordings (37 + 23 clips),
    // both quantisations and 6/7/10 s windows a reduced context cut CER by 0.05–0.10 (7 s:
    // 0.390 → 0.343 f16, 0.405 → 0.345 q8_0; second recording 0.363 → 0.260) and per-span decode
    // time by ~34 %; live through the WS gateway 768 and 1024 tied on CER (0.368 vs 0.374) and 768
    // committed 18 % earlier, so 768 is the realtime value. Only multiples of 256 are safe on the
    // Metal flash-attention build (640 collapsed the decode); `maxTokens` stays uncapped — a 32–64
    // cap deletes most of a Malayalam span. The en-medical rows below are unmeasured and keep the
    // engine default. Ticket README §6.3b / §6.6.
    metaData: {
      asr: {
        maxDecodeWindowSec: 7,
        partialWindowSec: 6,
        decoding: {
          audioCtx: 768,
          hotwords: [
            'ceftriaxone',
            'amoxicillin',
            'piperacillin-tazobactam',
            'vancomycin',
            'ceftazidime',
            'azithromycin',
            'metronidazole',
            'troponin',
            'creatinine',
            'metformin',
            'lisinopril',
            'atorvastatin',
            'bisoprolol',
            'apixaban',
            'furosemide',
            'levothyroxine',
            'salbutamol',
            'prednisolone',
            'amlodipine',
            'omeprazole',
          ],
        },
      },
    },
    tags: ['multilingual', 'malayalam', 'english', 'code-switch', 'ggml', 'whisper.cpp', 'private-repo'],
  },
  {
    // Same fine-tune, fp16 safetensor checkpoint served via transformers.
    id: '80000000-0000-0000-0001-000000000020',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large ML-EN Code-Switch (transformers)',
    slug: 'arcaai-whisper-large-ml-en',
    description:
      'ArcaAI Malayalam+English code-switch full fine-tune of Whisper Large V3 Turbo (fp16 safetensor) served via the transformers runtime.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.FINETUNED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16',
    sourceRevision: 'main',
    format: AiModelFormat.SAFETENSOR,
    libraryName: 'transformers',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3-turbo',
    languages: ['ml', 'en'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 3584,
    computeType: 'float16',
    tags: ['multilingual', 'malayalam', 'english', 'code-switch', 'transformers', 'private-repo'],
  },
  {
    // CTranslate2 conversion of the same fine-tune for faster-whisper.
    id: '80000000-0000-0000-0001-000000000021',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large ML-EN Code-Switch (CTranslate2)',
    slug: 'arcaai-whisper-large-ml-en-ct2',
    description:
      'ArcaAI Malayalam+English code-switch full fine-tune of Whisper Large V3 Turbo, converted to CTranslate2 for the faster-whisper runtime.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-ct2',
    sourceRevision: 'main',
    format: AiModelFormat.FASTER_WHISPER,
    libraryName: 'faster-whisper',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3-turbo',
    languages: ['ml', 'en'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 3000,
    computeType: 'float16',
    tags: ['multilingual', 'malayalam', 'english', 'code-switch', 'faster-whisper', 'ctranslate2', 'private-repo'],
  },
  {
    // TASK-1010 (OD-9) — the SAME fp16 checkpoint as `arcaai-whisper-large-ml-en`, as its own row
    // for the vLLM inference service (`apps/vllm`): readiness and inventory stay per serving
    // target. TASK-1021 (D-13) made it `provider`/`libraryName`/`servedBy: 'vllm'`, so its
    // usability follows the SYSTEM `stt/vllm` connection; vLLM is handed the published DIRECTORY
    // (`vllm` is not a single-file library). Reached ONLY through an agent (the Global-only
    // vLLM agent in `25-agents.ts`); nobody's platform default.
    // `_metadata.asr` carries the SERVING facts (OD-8): unquantised, and Whisper's 448-token decoder
    // context. `_metadata.serving` carries the ENGINE sizing (D-11): 5 GiB of GPU memory — refused
    // with 409 `SERVING_FACTS_MISSING` without it — and 64 concurrent sequences. A quantised variant
    // would be its own `…-fp8` row, never a toggle on this one.
    id: '80000000-0000-0000-0001-000000000026',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large ML-EN Code-Switch (vLLM)',
    slug: 'arcaai-whisper-large-ml-en-vllm',
    description:
      'ArcaAI Malayalam+English code-switch full fine-tune of Whisper Large V3 Turbo (fp16 safetensor), served by the vLLM inference service with continuous batching across streams (TASK-1021).',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.FINETUNED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16',
    sourceRevision: 'main',
    format: AiModelFormat.SAFETENSOR,
    libraryName: 'vllm',
    servedBy: 'vllm',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3-turbo',
    languages: ['ml', 'en'],
    provider: 'vllm',
    // `vllm` is ENGINE_SERVED, so the row must name what goes on the wire (the admin PATCH and the
    // agent publish gate both refuse it otherwise). The `vllm` service answers to the slug.
    wireModelId: 'arcaai-whisper-large-ml-en-vllm',
    architecture: 'whisper',
    memorySizeMb: 3584,
    computeType: 'float16',
    metaData: { asr: { quantization: 'none', maxModelLen: 448 }, serving: { vramGiB: 5, maxNumSeqs: 64 } },
    tags: ['multilingual', 'malayalam', 'english', 'code-switch', 'transformers', 'vllm', 'private-repo'],
  },
  {
    // ArcaAI in-house English medical fine-tune (2607.26 merge), GGUF f16 for
    // whisper.cpp. Verified against the HF API 2026-09-02: the repo carries
    // the dotted date segment.
    id: '80000000-0000-0000-0001-000000000022',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large EN-Medical (2607.26 merge, whisper.cpp GGUF)',
    slug: 'whisper-large-en-medical-260726-merged-gguf',
    description: 'ArcaAI in-house English medical fine-tune (2607.26 merge), GGUF (f16) for the whisper.cpp ggml runtime.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-large-en-medical-2607.26-merged-gguf',
    sourceRevision: 'main',
    format: AiModelFormat.WHISPER_CPP,
    libraryName: 'whisper.cpp',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3',
    languages: ['en'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 1700,
    computeType: 'f16',
    // TASK-880 — the decode geometry that used to be the platform keys
    // `stt.whisperCpp.maxAudioSeconds` and `stt.streaming.partialWindowS`. Both applied
    // ONE number to every engine on the box; they describe THIS runtime, so they ride
    // the row and travel on `ResolvedAsrSpec.models.asr.metadata`. 7s stays this fine-tune
    // family's accuracy window for the FINAL decode. TASK-934 (OD-1) applies the measured
    // ml-en profile to every whisper.cpp fine-tune row uniformly and drops the earlier
    // "MUST match" rule: `partialWindowSec` and `maxDecodeWindowSec` are independent knobs
    // (lane S) — the partial window widens to 15s because a short partial window is where
    // the streaming damage measured on the sibling ml-en fine-tune actually was (31%
    // garbage at 6s, 0% at 15s), while the final decode keeps its own 7s accuracy window.
    metaData: {
      asr: {
        maxDecodeWindowSec: 7,
        partialWindowSec: 6,
        decoding: {
          hotwords: [
            'ceftriaxone',
            'amoxicillin',
            'piperacillin-tazobactam',
            'vancomycin',
            'ceftazidime',
            'azithromycin',
            'metronidazole',
            'troponin',
            'creatinine',
            'metformin',
            'lisinopril',
            'atorvastatin',
            'bisoprolol',
            'apixaban',
            'furosemide',
            'levothyroxine',
            'salbutamol',
            'prednisolone',
            'amlodipine',
            'omeprazole',
          ],
        },
      },
    },
    tags: ['english', 'medical', 'fine-tune', 'ggml', 'whisper.cpp', 'private-repo'],
  },
  {
    // The q8_0 build of the SAME repo — the engine the realtime transcription
    // agent binds. A separate row rather than a `computeType` edit: one row
    // cannot stand for two quantizations of one repo.
    id: '80000000-0000-0000-0001-000000000024',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large EN-Medical (2607.26 merge, whisper.cpp GGUF q8_0)',
    slug: 'whisper-large-en-medical-260726-merged-gguf-q8_0',
    description:
      'ArcaAI in-house English medical fine-tune (2607.26 merge), GGUF (q8_0) for the whisper.cpp ggml runtime via the pywhispercpp binding. The engine the realtime transcription agent binds.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-large-en-medical-2607.26-merged-gguf',
    sourceRevision: 'main',
    format: AiModelFormat.WHISPER_CPP,
    libraryName: 'whisper.cpp',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3',
    languages: ['en'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 1700,
    computeType: 'q8_0',
    // TASK-880 — the decode geometry that used to be the platform keys
    // `stt.whisperCpp.maxAudioSeconds` and `stt.streaming.partialWindowS`. Both applied
    // ONE number to every engine on the box; they describe THIS runtime, so they ride
    // the row and travel on `ResolvedAsrSpec.models.asr.metadata`. 7s stays this fine-tune
    // family's accuracy window for the FINAL decode. TASK-934 (OD-1) applies the measured
    // ml-en profile to every whisper.cpp fine-tune row uniformly and drops the earlier
    // "MUST match" rule: `partialWindowSec` and `maxDecodeWindowSec` are independent knobs
    // (lane S) — the partial window widens to 15s because a short partial window is where
    // the streaming damage measured on the sibling ml-en fine-tune actually was (31%
    // garbage at 6s, 0% at 15s), while the final decode keeps its own 7s accuracy window.
    metaData: {
      asr: {
        maxDecodeWindowSec: 7,
        partialWindowSec: 6,
        decoding: {
          hotwords: [
            'ceftriaxone',
            'amoxicillin',
            'piperacillin-tazobactam',
            'vancomycin',
            'ceftazidime',
            'azithromycin',
            'metronidazole',
            'troponin',
            'creatinine',
            'metformin',
            'lisinopril',
            'atorvastatin',
            'bisoprolol',
            'apixaban',
            'furosemide',
            'levothyroxine',
            'salbutamol',
            'prednisolone',
            'amlodipine',
            'omeprazole',
          ],
        },
      },
    },
    tags: ['english', 'medical', 'fine-tune', 'ggml', 'whisper.cpp', 'q8_0', 'private-repo'],
  },
  {
    // CTranslate2 build of the same medical fine-tune for faster-whisper.
    id: '80000000-0000-0000-0001-000000000023',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ArcaAI Whisper Large EN-Medical (2607.26 merge, CTranslate2)',
    slug: 'whisper-large-en-medical-260726-merged-ct2',
    description: 'ArcaAI in-house English medical fine-tune (2607.26 merge), converted to CTranslate2 for the faster-whisper runtime.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.QUANTIZED_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'taphuynh/whisper-large-en-medical-2607.26-merged-ct2',
    sourceRevision: 'main',
    format: AiModelFormat.FASTER_WHISPER,
    libraryName: 'faster-whisper',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    baseModel: 'openai/whisper-large-v3',
    languages: ['en'],
    provider: 'built-in',
    architecture: 'whisper',
    memorySizeMb: 3000,
    computeType: 'float16',
    tags: ['english', 'medical', 'fine-tune', 'faster-whisper', 'ctranslate2', 'private-repo'],
  },

  // =========================================================================
  // automatic-speech-recognition — cloud (gateway-governed, executed by stt)
  // =========================================================================
  {
    id: '80000000-0000-0000-0001-000000000010',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Azure Speech STT',
    slug: 'azure-speech-stt',
    description:
      'Azure Cognitive Services Speech-to-Text (cloud). Credentials via the tenant → SYSTEM `stt`/`azure-speech` provider connection. `ml-IN` supported.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.LOCAL,
    sourceUri: 'azure://speech-to-text',
    sourceRevision: 'main',
    format: AiModelFormat.AZURE_SPEECH,
    libraryName: 'azure-speech',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.CLOUD,
    wireModelId: 'azure://speech-to-text',
    languages: ['en', 'ml'],
    availability: AiModelAvailability.NOT_APPLICABLE,
    // TASK-888 — `azure-speech`, not `azure`: the `stt` plane's BYO vocabulary
    // (`CLOUD_BYO_PROVIDERS.stt`), the SYSTEM `AiProviderConnection` row and
    // `azure_speech_loader.override_key` all spell it this way, and
    // `AsrAgentResolverService.resolveCredentials` gates a streaming session's
    // credential on THIS value.
    provider: 'azure-speech',
    architecture: null,
    memorySizeMb: 0,
    computeType: 'cloud',
    tags: ['cloud', 'azure', 'multilingual'],
  },
  {
    // PREVIEW service, batch-only. TASK-880 — the engine's gate is its own
    // `AiProviderConnection(stt, azure-foundry)` row (SYSTEM-seeded disabled), not the
    // deleted `AZURE_FOUNDRY_ENABLED` / `stt.azureFoundry.enabled` platform flag.
    // `MAI-Transcribe-1` was deprecated by Microsoft on 2026-08-20.
    id: '80000000-0000-0000-0001-000000000011',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Azure MAI-Transcribe 1.5',
    slug: 'mai-transcribe-1.5',
    description:
      'Microsoft MAI-Transcribe 1.5 via the Azure AI Foundry LLM Speech API (PREVIEW — no SLA, no diarization; batch-only). The Foundry lineup is MAI-Transcribe-1.5 and -2.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.LOCAL,
    sourceUri: 'mai-transcribe-1.5',
    sourceRevision: 'main',
    format: AiModelFormat.AZURE_FOUNDRY,
    libraryName: 'azure-foundry',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.CLOUD,
    wireModelId: 'mai-transcribe-1.5',
    languages: ['en'],
    availability: AiModelAvailability.NOT_APPLICABLE,
    // TASK-888 — its own vendor id, separate from `azure-speech` for the same
    // reason its connection row is (data residency on a PREVIEW service).
    provider: 'azure-foundry',
    architecture: null,
    memorySizeMb: 0,
    computeType: 'cloud',
    tags: ['cloud', 'azure-foundry', 'preview', 'multilingual', 'batch'],
  },
  {
    id: '80000000-0000-0000-0001-000000000016',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Sarvam Saaras v4 (STT)',
    slug: 'sarvam-saaras-v4',
    description:
      'Sarvam AI speech-to-text (saaras:v4, code-switch capable, 10+ Indic languages + English). Cloud; per-tenant BYOK via the `stt`/`sarvam` provider connection. Batch: audio up to `maxDecodeWindowSec` uses the synchronous REST call (multipart POST /speech-to-text); longer audio uses the asynchronous batch job API (POST /speech-to-text/job/v1, BUG-058). Live streaming uses the vendor duplex socket.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.LOCAL,
    sourceUri: 'saaras:v4',
    sourceRevision: 'main',
    format: AiModelFormat.SARVAM,
    libraryName: 'sarvam',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.CLOUD,
    wireModelId: 'saaras:v4',
    languages: ['ml', 'en', 'hi', 'ta', 'te', 'kn'],
    availability: AiModelAvailability.NOT_APPLICABLE,
    provider: 'sarvam',
    architecture: null,
    memorySizeMb: 0,
    computeType: 'cloud',
    tags: ['cloud', 'sarvam', 'byok', 'multilingual'],
    // BUG-058 — the vendor's synchronous REST cap: POST /speech-to-text rejects audio over 30 s
    // ("Please use the batch API for longer audio files"; https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/batch-api,
    // read 2026-10-31). `apps/stt` sends audio up to this window to the sync call and anything
    // longer through one async batch job per file; with no window declared, every call goes async.
    // BUG-058 OD-3 — the async batch job's poll cadence (how often to check the vendor job, not a
    // clinical threshold) and the margin kept back from the job budget. Same values as the
    // client's fail-safe constants; tune per model here.
    metaData: {
      asr: {
        maxDecodeWindowSec: 30,
        batchPollIntervalSec: 2,
        batchPollMaxIntervalSec: 15,
        batchDeadlineMarginSec: 15,
      },
    },
  },
  {
    // OD-2 (open): OpenAI lists `gpt-transcribe` (default) and
    // `gpt-4o-transcribe-diarize` as the successors of `gpt-4o-transcribe`,
    // which is on its retirement page. The wire id stays until the owner
    // confirms the replacement.
    id: '80000000-0000-0000-0001-000000000017',
    tenantId: SYSTEM_TENANT_ID,
    name: 'OpenAI GPT-4o Transcribe (STT)',
    slug: 'openai-gpt4o-transcribe',
    description:
      'OpenAI speech-to-text (gpt-4o-transcribe; POST /v1/audio/transcriptions). Cloud; per-tenant BYOK via the `stt`/`openai` provider connection. Wire id to be confirmed (OD-2).',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.LOCAL,
    sourceUri: 'gpt-4o-transcribe',
    sourceRevision: 'main',
    format: AiModelFormat.OPENAI,
    libraryName: 'openai',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.CLOUD,
    wireModelId: 'gpt-4o-transcribe',
    languages: ['en', 'ml'],
    availability: AiModelAvailability.NOT_APPLICABLE,
    provider: 'openai',
    architecture: null,
    memorySizeMb: 0,
    computeType: 'cloud',
    tags: ['cloud', 'openai', 'byok', 'multilingual'],
    // BUG-088 OD-2 — the official OpenAI endpoint serves the Realtime WebSocket, so this row keeps
    // today's duplex path. Absent = REST-only: a self-hosted OpenAI-compatible row stays REST
    // unless an admin declares it (vLLM Whisper should use the `vllm` format instead).
    metaData: {
      asr: {
        supportsRealtime: true,
      },
    },
  },

  // =========================================================================
  // voice-activity-detection
  // =========================================================================
  {
    // Silero VAD v5 ONNX from the `onnx-community` mirror — the identity the
    // stt runtime actually resolves (vad/silero_service.py). Canonical upstream
    // is `snakers4/silero-vad` (PyPI `silero-vad` / GitHub); recorded as the
    // base model.
    id: '80000000-0000-0000-0002-000000000004',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Silero VAD v5',
    slug: 'silero-vad',
    description:
      'Silero VAD v5 ONNX — the voice-activity detector the stt runtime loads from onnx-community/silero-vad. Lightweight, low-latency; recommended for production.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.VOICE_ACTIVITY_DETECTION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'onnx-community/silero-vad',
    sourceRevision: 'main',
    format: AiModelFormat.ONNX,
    libraryName: 'onnxruntime',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'mit',
    baseModel: 'snakers4/silero-vad',
    languages: [],
    provider: 'built-in',
    architecture: 'silero',
    memorySizeMb: 64,
    computeType: 'float32',
    tags: ['vad', 'lightweight', 'v5', 'recommended'],
  },

  // =========================================================================
  // audio-to-audio — denoisers
  // =========================================================================
  {
    // No Hub repo exists for RNNoise (`nickolay/rnnoise` was invalid); the
    // coefficients are compiled into the `pyrnnoise` package — nothing to
    // publish, so availability is NOT_APPLICABLE by construction.
    id: '80000000-0000-0000-0003-000000000003',
    tenantId: SYSTEM_TENANT_ID,
    name: 'RNNoise',
    slug: 'rnnoise',
    description:
      'RNNoise — lightweight recurrent-network noise suppression (pyrnnoise). Frame-accurate default denoiser for real-time capture; weights ship inside the package.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUDIO_TO_AUDIO,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.LOCAL,
    sourceUri: 'pypi:pyrnnoise',
    sourceRevision: 'main',
    format: AiModelFormat.PYTORCH,
    libraryName: 'pyrnnoise',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'bsd-3-clause',
    languages: [],
    availability: AiModelAvailability.NOT_APPLICABLE,
    provider: 'built-in',
    architecture: 'rnnoise',
    memorySizeMb: 32,
    computeType: 'float32',
    tags: ['noise-reduction', 'real-time', 'lightweight', 'cpu-friendly'],
  },
  {
    // DeepFilterNet3 — TASK-1030. The `deepfilternet` wheel does NOT carry the
    // checkpoint (`df.enhance.init_df` downloads it from GitHub at first use), so
    // the row is published like any self-hosted model: the official release's
    // `config.ini` + `checkpoints/model_120.ckpt.best` are staged once under
    // `s3://hope-models/sources/deepfilternet3/0.5.6/` and published from there.
    // `apps/stt` loads from the published prefix (`local_path`) and never downloads.
    // An engine that cannot run (unpublished weights, missing package) degrades the
    // session to no denoise and reports it — never a failed ASR task (OD-2).
    id: '80000000-0000-0000-0003-000000000004',
    tenantId: SYSTEM_TENANT_ID,
    name: 'DeepFilterNet3',
    slug: 'deepfilternet3',
    description:
      'DeepFilterNet3 — full-band (48kHz) deep-filtering noise suppression. Stronger suppression than RNNoise at higher compute cost; block-processed (~1s latency) in streaming. Official checkpoint published to the models bucket.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.AUDIO_TO_AUDIO,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.S3,
    sourceUri: 's3://hope-models/sources/deepfilternet3/0.5.6/',
    sourceRevision: 'v0.5.6',
    format: AiModelFormat.PYTORCH,
    libraryName: 'deepfilternet',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'mit',
    languages: [],
    provider: 'built-in',
    architecture: 'deepfilternet',
    memorySizeMb: 128,
    computeType: 'float32',
    tags: ['noise-reduction', 'full-band', 'dnn'],
  },

  // =========================================================================
  // audio-classification (speaker-embedding) — diarization feature extractors
  // =========================================================================
  {
    id: '80000000-0000-0000-0001-000000000013',
    tenantId: SYSTEM_TENANT_ID,
    name: 'ECAPA-TDNN Speaker Embedding',
    slug: 'ecapa-tdnn-voxceleb',
    description: 'SpeechBrain ECAPA-TDNN speaker-verification embeddings (192-d, ~1.71% EER). Diarization feature extractor.',
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.SPEAKER_EMBEDDING,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'speechbrain/spkrec-ecapa-voxceleb',
    sourceRevision: 'main',
    format: AiModelFormat.PYTORCH,
    libraryName: 'speechbrain',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'apache-2.0',
    languages: [],
    provider: 'built-in',
    architecture: 'ecapa-tdnn',
    memorySizeMb: 96,
    computeType: 'float32',
    // 192-d. Since TASK-887 an agent that binds this row for diarization declares its own
    // embedding space: profiles are enrolled with the agent's model and matched only against
    // profiles that model produced (`UserVoiceProfile.modelId`), so no width is load-bearing.
    metaData: { embedding: { dimension: 192 } },
    tags: ['diarization', 'speaker-embedding', 'ecapa'],
  },
  {
    id: '80000000-0000-0000-0001-000000000015',
    tenantId: SYSTEM_TENANT_ID,
    name: 'WeSpeaker ResNet34 Speaker Embedding (pyannote)',
    slug: 'wespeaker-voxceleb-resnet34',
    description:
      "pyannote WeSpeaker ResNet34 VoxCeleb speaker-verification embeddings — the SYSTEM ASR template's diarization embedding model (TASK-887).",
    category: ModelCategory.AUDIO,
    taskType: ModelTaskType.SPEAKER_EMBEDDING,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'pyannote/wespeaker-voxceleb-resnet34-LM',
    sourceRevision: 'main',
    format: AiModelFormat.PYTORCH,
    libraryName: 'pyannote-audio',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'cc-by-4.0',
    languages: [],
    provider: 'built-in',
    architecture: 'wespeaker',
    memorySizeMb: 96,
    computeType: 'float32',
    // 256-d — the model the seeded voice profiles were enrolled with (`seed/91-user.ts`,
    // `modelId: 'wespeaker-voxceleb-resnet34'`), and the one the SYSTEM ASR template names
    // (`seed/25-agents.ts`). Descriptive since TASK-887: a profile is matched only by the
    // model that embedded it, so the width no longer gates anything.
    metaData: { embedding: { dimension: 256 } },
    tags: ['diarization', 'speaker-embedding', 'wespeaker', 'default'],
  },

  // =========================================================================
  // token-classification — punctuation restoration, served IN-PROCESS by stt
  // (decision D-4: a network hop inside the realtime transcript path is the
  // wrong trade; the HF task stays token-classification, `servedBy` says who).
  // =========================================================================
  // TASK-966 — the row is named after the STT loader it selects. `stt.punctuation.service`
  // routes a punctuation slug to the direct transformers loader ONLY on the exact name
  // `cadence-fast` (`cadence_fast.MODEL_NAME`); every other name goes to the legacy
  // `cadence-punctuation` wrapper, which cannot load under the pinned transformers 5.x and
  // latches punctuation OFF for the process. The previous row (`cadence-punctuation`,
  // ai4bharat/Cadence 1B) bound exactly that dead path, so every seeded ASR agent passed
  // text through unpunctuated. Its slug is now in the retirement ledger.
  //
  // The loader reads the HF hub cache (`HF_HUB_CACHE`) at the pinned revision below; on the
  // cluster that cache is the s3fs-mounted `hope-models` bucket under `HF_HUB_OFFLINE=1`, so the
  // publish job (`POST admin/ai-models/:id/download`) must lay this row out before it serves.
  {
    id: '80000000-0000-0000-0004-000000000002',
    tenantId: SYSTEM_TENANT_ID,
    name: 'Cadence-Fast Punctuation (270M)',
    slug: 'cadence-fast',
    description:
      'ai4bharat/Cadence-Fast — 270M punctuation & casing restoration model used by the stt post-processing stage. The slug is the exact name the stt punctuation service maps to its direct transformers loader (pinned revision 8971c501). MIT, not gated.',
    category: ModelCategory.NLP,
    taskType: ModelTaskType.TOKEN_CLASSIFICATION,
    modelType: ModelType.BASE_MODEL,
    source: AiModelSource.HUGGINGFACE,
    sourceUri: 'ai4bharat/Cadence-Fast',
    sourceRevision: '8971c5011e4fba5dcfbcac52744587d7da605534',
    format: AiModelFormat.SAFETENSOR,
    libraryName: 'cadence-punctuation',
    servedBy: 'stt',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    license: 'mit',
    gated: false,
    languages: ['en', 'ml', 'hi'],
    provider: 'built-in',
    architecture: 'gemma3',
    memorySizeMb: 1100,
    computeType: 'float32',
    tags: ['punctuation', 'stt', 'cadence'],
  },
];
