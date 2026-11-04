-- BUG-088 OD-2: a deploy never refreshes seed data, so a database seeded before the flag existed
-- has an official OpenAI transcribe row with no `supportsRealtime`, and it would silently take the
-- REST path. Set it only where it is absent, so an admin's own value stays.
UPDATE core."AiModel"
SET "_metadata" = jsonb_set(
      COALESCE("_metadata", '{}'::jsonb),
      '{asr}',
      COALESCE("_metadata"->'asr', '{}'::jsonb) || '{"supportsRealtime": true}'::jsonb,
      true
    ),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "tenantId" = '00000000-0000-0000-0000-000000000000'
  AND slug = 'openai-gpt4o-transcribe'
  AND "_metadata"->'asr'->'supportsRealtime' IS NULL;
