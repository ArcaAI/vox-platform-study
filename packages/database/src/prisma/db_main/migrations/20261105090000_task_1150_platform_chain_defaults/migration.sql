-- TASK-1150: a deploy never re-seeds, so a database seeded before these three elections existed has
-- no platform default for them, and fallback tier 3 is absent for every tenant. Same rule as
-- `seed/16-ai-routing-policy.ts`: the model is whichever SYSTEM row holds `isPlatformDefaultFor`, and
-- this is create-only, so an election an admin already made stays. On a fresh database no model
-- exists yet, this inserts nothing, and the seed creates the rows.
INSERT INTO core."AiRoutingPolicy" (
  "id", "tenantId", "taskKey", "taskKind", "displayName", "modelId",
  "isDefault", "enabled", "status", "activatedAt", "createdBy", "updatedAt"
)
SELECT
  d.id,
  '00000000-0000-0000-0000-000000000000',
  d.task_key,
  d.task_kind::core."AiTaskKind",
  m.slug,
  m.id,
  true,
  true,
  'ACTIVE'::core."AiRoutingPolicyStatus",
  CURRENT_TIMESTAMP,
  '60000000-0000-0000-0000-000000000000',
  CURRENT_TIMESTAMP
FROM (
  VALUES
    ('89000000-0000-0000-0000-000000000020', 'text.generation', 'TEXT_GENERATION'),
    ('89000000-0000-0000-0000-000000000021', 'stt.transcribe', 'SPEECH_TO_TEXT'),
    ('89000000-0000-0000-0000-000000000022', 'tts.synthesize', 'TEXT_TO_SPEECH')
) AS d(id, task_key, task_kind)
CROSS JOIN LATERAL (
  SELECT model.id, model.slug
  FROM core."AiModel" model
  WHERE model."tenantId" = '00000000-0000-0000-0000-000000000000'
    AND model."resourceStatus" = 'ENABLED'
    AND model."isPlatformDefaultFor" @> ARRAY[d.task_kind::core."AiTaskKind"]
  ORDER BY model.id
  LIMIT 1
) AS m
WHERE NOT EXISTS (
  SELECT 1
  FROM core."AiRoutingPolicy" elected
  WHERE elected."tenantId" = '00000000-0000-0000-0000-000000000000'
    AND elected."taskKey" = d.task_key
    AND elected."isDefault" = true
    AND elected."resourceStatus" <> 'DELETED'
)
ON CONFLICT ("id") DO NOTHING;
