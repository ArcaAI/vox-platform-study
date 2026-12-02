-- TASK-1188 (P2-OD-1, P3-OD-4/5) — DATA migration: the SYSTEM inference engines, their connections
-- and the built-in model links, for databases seeded before them (owner decision 2026-11-23: ship the
-- back-fill as a migration so the `hope-db-migrate` PreSync job applies it in every environment).
--
-- WHY. The seed reaches only a NEVER-SEEDED database (`hope-db-migrate` runs RUN_SEED=none; the
-- out-of-band seed job is guarded by emptiness), so without this an existing environment has no
-- engine rows and the engine gate refuses LM Studio and every built-in stt/tts/nlp model
-- (`ENGINE_NOT_REGISTERED`).
--
-- IDEMPOTENT and NON-DESTRUCTIVE: inserts only (ON CONFLICT DO NOTHING / NOT EXISTS), and links only
-- models that name no connection yet, to an engine that exists and is not RETIRED. On an EMPTY
-- database (migrate before seed) it creates the two in-process connections and their engines, skips
-- the four Phase 2 engines (their connections come from the seed, which then creates the engines)
-- and links nothing. Values mirror seed/17-ai-provider-connection.ts and seed/17a-inference-engine.ts.
-- 1. Connections (ids and values = seed/17-ai-provider-connection.ts) ------------------------------
INSERT INTO "core"."AiProviderConnection"
  ("id", "tenantId", "service", "provider", "slug", "defaultForProvider", "baseUrl", "enabled", "_metadata", "createdBy", "createdAt", "updatedAt")
VALUES
  ('87000000-0000-0000-0000-0000000000c6', '00000000-0000-0000-0000-000000000000', 'stt', 'hope-stt', 'hope-stt', 'hope-stt', NULL, TRUE,
   '{"note": "HOPE speech-to-text service (apps/stt), in-process models; owned by the hope-stt inference engine."}'::jsonb,
   '60000000-0000-0000-0000-000000000000', NOW(), NOW()),
  ('87000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'nlp', 'hope-nlp', 'hope-nlp', 'hope-nlp', NULL, TRUE,
   '{"note": "HOPE NLP service (apps/nlp), in-process models; owned by the hope-nlp inference engine."}'::jsonb,
   '60000000-0000-0000-0000-000000000000', NOW(), NOW())
ON CONFLICT DO NOTHING;

-- 2. Engines (ids and values = seed/17a-inference-engine.ts SYSTEM_INFERENCE_ENGINES) ----------------
INSERT INTO "core"."InferenceEngine"
  ("id", "tenantId", "slug", "name", "engineType", "servedTasks", "acceptedFormats", "mode", "healthProbe", "status", "connectionId", "createdBy", "createdAt", "updatedAt")
SELECT e.id, '00000000-0000-0000-0000-000000000000', e.slug, e.name, e.engine_type, e.served_tasks, e.accepted_formats::"core"."AiModelFormat"[],
       'placed', e.health_probe, 'REGISTERED', e.connection_id, '60000000-0000-0000-0000-000000000000', NOW(), NOW()
FROM (VALUES
  ('8d000000-0000-0000-0000-000000000001', 'lm-studio',        'LM Studio',           'lmstudio', ARRAY['llm'], ARRAY['GGUF','MLX'],
   '{"path": "/v1/models", "expectStatus": 200}'::jsonb, '87000000-0000-0000-0000-000000000002'),
  ('8d000000-0000-0000-0000-000000000002', 'vllm-asr',         'vLLM ASR pool',       'vllm',     ARRAY['stt'], ARRAY['SAFETENSOR'],
   '{"path": "/health", "expectStatus": 200}'::jsonb,    '87000000-0000-0000-0000-0000000000c5'),
  ('8d000000-0000-0000-0000-000000000003', 'tts-kokoro',       'Kokoro TTS',          'tts',      ARRAY['tts'], ARRAY['PYTORCH'],
   NULL::jsonb, '87000000-0000-0000-0000-0000000000d3'),
  ('8d000000-0000-0000-0000-000000000004', 'tts-indic-parler', 'Indic Parler TTS',    'tts',      ARRAY['tts'], ARRAY['SAFETENSOR'],
   NULL::jsonb, '87000000-0000-0000-0000-0000000000d4'),
  ('8d000000-0000-0000-0000-000000000005', 'hope-stt',         'HOPE speech-to-text', 'stt',      ARRAY['stt'], ARRAY['FASTER_WHISPER','WHISPER_CPP','SAFETENSOR','ONNX','PYTORCH'],
   NULL::jsonb, '87000000-0000-0000-0000-0000000000c6'),
  ('8d000000-0000-0000-0000-000000000006', 'hope-nlp',         'HOPE NLP',            'nlp',      ARRAY['nlp'], ARRAY['SAFETENSOR','GGUF'],
   NULL::jsonb, '87000000-0000-0000-0000-0000000000b1')
) AS e(id, slug, name, engine_type, served_tasks, accepted_formats, health_probe, connection_id)
WHERE EXISTS (SELECT 1 FROM "core"."AiProviderConnection" c
              WHERE c."id" = e.connection_id AND c."tenantId" = '00000000-0000-0000-0000-000000000000')
  AND NOT EXISTS (SELECT 1 FROM "core"."InferenceEngine" x
                  WHERE x."connectionId" = e.connection_id
                     OR (x."tenantId" = '00000000-0000-0000-0000-000000000000' AND x."slug" = e.slug))
ON CONFLICT DO NOTHING;

-- 3. Model links (rule = seed/17a-inference-engine.ts builtInEngineConnectionIdFor) -----------------
WITH target AS (
  SELECT m."id" AS model_id,
         CASE
           WHEN m."servedBy" = 'stt' THEN '87000000-0000-0000-0000-0000000000c6'
           WHEN m."servedBy" = 'nlp' THEN '87000000-0000-0000-0000-0000000000b1'
           WHEN m."servedBy" = 'tts' AND m."_metadata"->>'ttsProvider' = 'kokoro'       THEN '87000000-0000-0000-0000-0000000000d3'
           WHEN m."servedBy" = 'tts' AND m."_metadata"->>'ttsProvider' = 'indic_parler' THEN '87000000-0000-0000-0000-0000000000d4'
         END AS connection_id
  FROM "core"."AiModel" m
  WHERE m."tenantId" = '00000000-0000-0000-0000-000000000000'
    AND m."provider" = 'built-in'
    AND m."sourceConnectionId" IS NULL
)
UPDATE "core"."AiModel" m
SET "sourceConnectionId" = t.connection_id,
    "_version" = m."_version" + 1,
    "updatedAt" = NOW()
FROM target t
WHERE m."id" = t.model_id
  AND t.connection_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM "core"."InferenceEngine" e
              WHERE e."connectionId" = t.connection_id AND e."status" <> 'RETIRED');


-- Verification (read-only) -----------------------------------------------------------------------
-- Every engine and the connection it owns:
--   SELECT e."slug", e."status", c."service", c."provider" FROM "core"."InferenceEngine" e
--   JOIN "core"."AiProviderConnection" c ON c."id" = e."connectionId" ORDER BY e."slug";
-- Built-in stt/tts/nlp models still unlinked (expect 0 rows on a seeded catalogue; indic_f5 has no row):
--   SELECT "slug", "servedBy" FROM "core"."AiModel"
--   WHERE "tenantId" = '00000000-0000-0000-0000-000000000000' AND "provider" = 'built-in'
--     AND "servedBy" IN ('stt','tts','nlp') AND "resourceStatus" <> 'DELETED' AND "sourceConnectionId" IS NULL;
