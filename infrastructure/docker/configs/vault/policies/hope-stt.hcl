# hope-stt AppRole policy (TASK-1184 W5).
#
# Scope: the batch-STT Temporal worker, and NOTHING else. It envelope-encrypts its
# Temporal payloads exactly as the harness does (hope_env.vault_transit + the v1
# envelope codec): a data key is generated wrapped by the `hope-temporal` transit
# key, the plaintext half encrypts locally (AES-256-GCM), and decode unwraps the
# stored wrapped key. No kv, no other transit key, no DB creds. Same key as the
# harness so one Temporal namespace and one codec server serve both. A deployment
# that names a different key (`stt.batch.temporal.transitKeyName`) must grant it here.

path "transit/datakey/wrapped/hope-temporal" {
  capabilities = ["update"]
}

path "transit/decrypt/hope-temporal" {
  capabilities = ["update"]
}

path "auth/token/renew-self" {
  capabilities = ["update"]
}
path "auth/token/lookup-self" {
  capabilities = ["read"]
}
