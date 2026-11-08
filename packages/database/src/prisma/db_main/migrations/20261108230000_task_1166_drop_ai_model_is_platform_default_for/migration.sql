-- TASK-1166 OD-16: drop `AiModel.isPlatformDefaultFor`. The platform default per task is the SYSTEM
-- `AiRoutingPolicy` default row of the task's election key (OD-7): TEXT_GENERATION -> text.generation,
-- SPEECH_TO_TEXT -> stt.transcribe, TEXT_TO_SPEECH -> tts.synthesize.
--
-- Before the column goes, any election only the column still records is carried onto a routing row,
-- so no election is lost where the two disagree. Only a MISSING SYSTEM default is backfilled: where a
-- live default row already exists it is the source (OD-7) and is left as it is. The holder is the
-- ENABLED SYSTEM model whose column elects the kind (lowest id on a tie, as TASK-1150 did). Same
-- shape as `AiModelService.setPlatformDefaultFor`: the holder's own live SYSTEM row for the key is
-- elected when it has one (step 1); otherwise a new ACTIVE row is created at priority 0 (step 2).
-- The other task kinds had no election key, so no routing row could hold them; nothing read them.

-- Step 1: elect the holder's existing SYSTEM row for the key.
WITH election(task_key, task_kind) AS (
  VALUES ('text.generation', 'TEXT_GENERATION'), ('stt.transcribe', 'SPEECH_TO_TEXT'), ('tts.synthesize', 'TEXT_TO_SPEECH')
),
missing AS (
  SELECT e.task_key, e.task_kind
  FROM election e
  WHERE NOT EXISTS (
    SELECT 1
    FROM core."AiRoutingPolicy" elected
    WHERE elected."tenantId" = '00000000-0000-0000-0000-000000000000'
      AND elected."taskKey" = e.task_key
      AND elected."isDefault" = true
      AND elected."resourceStatus" <> 'DELETED'
  )
),
holder AS (
  SELECT DISTINCT ON (mi.task_key) mi.task_key, model.id AS model_id
  FROM missing mi
  JOIN core."AiModel" model
    ON model."tenantId" = '00000000-0000-0000-0000-000000000000'
   AND model."resourceStatus" = 'ENABLED'
   AND model."isPlatformDefaultFor" @> ARRAY[mi.task_kind::core."AiTaskKind"]
  ORDER BY mi.task_key, model.id
),
own AS (
  SELECT DISTINCT ON (h.task_key) candidate.id
  FROM holder h
  JOIN core."AiRoutingPolicy" candidate
    ON candidate."tenantId" = '00000000-0000-0000-0000-000000000000'
   AND candidate."taskKey" = h.task_key
   AND candidate."modelId" = h.model_id
   AND candidate."resourceStatus" <> 'DELETED'
  ORDER BY h.task_key, (candidate."status" = 'ACTIVE') DESC, candidate."priority", candidate."policyVersion" DESC, candidate.id
)
UPDATE core."AiRoutingPolicy" target
SET "isDefault" = true,
    "enabled" = true,
    "status" = 'ACTIVE'::core."AiRoutingPolicyStatus",
    "activatedAt" = COALESCE(target."activatedAt", CURRENT_TIMESTAMP),
    "_version" = target."_version" + 1,
    "updatedBy" = '60000000-0000-0000-0000-000000000000',
    "updatedAt" = CURRENT_TIMESTAMP
FROM own
WHERE target.id = own.id;

-- Step 2: no row of the holder's for the key: create the elected candidate.
WITH election(task_key, task_kind) AS (
  VALUES ('text.generation', 'TEXT_GENERATION'), ('stt.transcribe', 'SPEECH_TO_TEXT'), ('tts.synthesize', 'TEXT_TO_SPEECH')
),
missing AS (
  SELECT e.task_key, e.task_kind
  FROM election e
  WHERE NOT EXISTS (
    SELECT 1
    FROM core."AiRoutingPolicy" elected
    WHERE elected."tenantId" = '00000000-0000-0000-0000-000000000000'
      AND elected."taskKey" = e.task_key
      AND elected."isDefault" = true
      AND elected."resourceStatus" <> 'DELETED'
  )
),
holder AS (
  SELECT DISTINCT ON (mi.task_key) mi.task_key, mi.task_kind, model.id AS model_id, model.name, model."sourceConnectionId"
  FROM missing mi
  JOIN core."AiModel" model
    ON model."tenantId" = '00000000-0000-0000-0000-000000000000'
   AND model."resourceStatus" = 'ENABLED'
   AND model."isPlatformDefaultFor" @> ARRAY[mi.task_kind::core."AiTaskKind"]
  ORDER BY mi.task_key, model.id
)
INSERT INTO core."AiRoutingPolicy" (
  "id", "tenantId", "taskKey", "taskKind", "displayName", "providerConnectionId", "modelId",
  "isDefault", "enabled", "status", "priority", "policyVersion", "activatedAt", "createdBy", "updatedAt"
)
SELECT
  uuidv7(),
  '00000000-0000-0000-0000-000000000000',
  h.task_key,
  h.task_kind::core."AiTaskKind",
  h.name,
  h."sourceConnectionId",
  h.model_id,
  true,
  true,
  'ACTIVE'::core."AiRoutingPolicyStatus",
  0,
  COALESCE((
    SELECT max(prior."policyVersion")
    FROM core."AiRoutingPolicy" prior
    WHERE prior."tenantId" = '00000000-0000-0000-0000-000000000000'
      AND prior."taskKey" = h.task_key
  ), 0) + 1,
  CURRENT_TIMESTAMP,
  '60000000-0000-0000-0000-000000000000',
  CURRENT_TIMESTAMP
FROM holder h;

-- Step 3: the column.
ALTER TABLE "core"."AiModel" DROP COLUMN "isPlatformDefaultFor";
