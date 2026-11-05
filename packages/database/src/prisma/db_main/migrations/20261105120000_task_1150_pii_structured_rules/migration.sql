-- TASK-1150: a deploy never re-seeds, so a database seeded before `piiStructuredRules` existed keeps
-- running with no structured PII rules. Same rule as `seed/ai-models/nlp.ts`: the rules ride the
-- one-model row's `policy` and `policyDefaults`. Create-only: a value already on the row stays. On a
-- fresh database the row does not exist yet, this changes nothing, and the seed writes it.
WITH r AS (
  SELECT $rules${"rules": [{"id": "email-1", "label": "email", "pattern": "[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}"}, {"id": "abha_number-1", "label": "abha_number", "pattern": "\\b[A-Za-z0-9._-]+@(?:abdm|sbx)\\b"}, {"id": "url-1", "label": "url", "pattern": "https?://[^\\s,;)\\\"']+"}, {"id": "ip_address-1", "label": "ip_address", "pattern": "(?<![\\d.])(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)(?!\\d|\\.\\d)"}, {"id": "tax_id-1", "label": "tax_id", "pattern": "\\b[A-Z]{5}\\d{4}[A-Z]\\b"}, {"id": "abha_number-2", "label": "abha_number", "pattern": "(?<!\\d)\\d{2}-\\d{4}-\\d{4}-\\d{4}(?!\\d)"}, {"id": "abha_number-3", "label": "abha_number", "pattern": "(?i)\\bABHA\\b\\W{0,12}(\\d{14})(?!\\d)", "group": 1}, {"id": "phone_number-1", "label": "phone_number", "pattern": "(?<![\\w+])\\+91[\\s-]?[6-9]\\d{4}[\\s-]?\\d{5}(?!\\d)"}, {"id": "phone_number-2", "label": "phone_number", "pattern": "(?<![\\w+])0?[6-9]\\d{4}[\\s-]?\\d{5}(?!\\d)"}, {"id": "phone_number-3", "label": "phone_number", "pattern": "(?<![\\w+])0\\d{2,4}[\\s-]\\d{6,8}(?!\\d)"}, {"id": "phone_number-4", "label": "phone_number", "pattern": "(?<![\\w+])\\+(?!91)\\d{1,3}[\\s-]?\\d{2,4}[\\s-]\\d{3,4}[\\s-]\\d{3,4}(?!\\d)"}, {"id": "postal_code-1", "label": "postal_code", "pattern": "(?i)\\b(?:pin(?:[\\s-]?code)?|postal code|zip)\\W{0,4}([1-9]\\d{5})(?!\\d)", "group": 1}, {"id": "postal_code-2", "label": "postal_code", "pattern": "(?<=[A-Za-z], )([1-9]\\d{5})(?!\\d)", "group": 1}, {"id": "medical_record_number-1", "label": "medical_record_number", "pattern": "\\b(?:MRN|UHID)\\b[\\s:#.-]*([A-Z0-9][A-Z0-9-]{4,})", "group": 1}, {"id": "insurance_id-1", "label": "insurance_id", "pattern": "(?i)\\b(?:policy|insurance|member|PMJAY|ECHS)\\b[^\\n\\d]{0,24}?([A-Z0-9][A-Z0-9-]{5,})", "group": 1}, {"id": "device_id-1", "label": "device_id", "pattern": "(?i)\\b(?:serial|device id|IMEI)\\b[^\\n\\w]{0,10}([A-Z0-9][A-Z0-9-]{4,})", "group": 1}, {"id": "sensitive_date-1", "label": "sensitive_date", "pattern": "\\b\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}\\b"}, {"id": "sensitive_date-2", "label": "sensitive_date", "pattern": "\\b\\d{4}-\\d{2}-\\d{2}\\b"}, {"id": "sensitive_date-3", "label": "sensitive_date", "pattern": "\\b\\d{1,2}(?:st|nd|rd|th)? (?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.? \\d{4}\\b"}, {"id": "sensitive_date-4", "label": "sensitive_date", "pattern": "\\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.? \\d{1,2}(?:st|nd|rd|th)?, \\d{4}\\b"}, {"id": "national_id_number-1", "label": "national_id_number", "pattern": "(?<!\\d)[2-9]\\d{3}[ -]?\\d{4}[ -]?\\d{4}(?!\\d)", "check": "verhoeff"}]}$rules$::jsonb AS rules
)
UPDATE core."AiModel" AS model
SET "_metadata" = jsonb_set(
      jsonb_set(
        COALESCE(model."_metadata", '{}'::jsonb),
        '{policy}',
        COALESCE(model."_metadata"->'policy', '{}'::jsonb) || jsonb_build_object('piiStructuredRules', r.rules),
        true
      ),
      '{policyDefaults}',
      COALESCE(model."_metadata"->'policyDefaults', '{}'::jsonb) || jsonb_build_object('piiStructuredRules', r.rules),
      true
    ),
    "updatedAt" = CURRENT_TIMESTAMP
FROM r
WHERE model."tenantId" = '00000000-0000-0000-0000-000000000000'
  AND model.slug = 'gliner2-guardrails-pii-multi'
  AND model."_metadata"->'policy'->'piiStructuredRules' IS NULL;
