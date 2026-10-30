# hope-harness AppRole policy (TASK-1108).
#
# Scope: the harness API + Temporal worker, and NOTHING else. They envelope-encrypt
# Temporal payloads (PayloadCodec): a data key is generated wrapped by the
# `hope-temporal` transit key, the plaintext half encrypts locally (AES-256-GCM),
# and decode unwraps the stored wrapped key. No kv, no other transit key, no DB creds.
# The key itself is created in dev-init.sh / test-init.sh / configure-app-auth.sh.

# Generate a data key: plaintext + wrapped (ciphertext) form
path "transit/datakey/wrapped/hope-temporal" {
  capabilities = ["update"]
}

# Unwrap a stored wrapped data key
path "transit/decrypt/hope-temporal" {
  capabilities = ["update"]
}

# AppRole token self-maintenance
path "auth/token/renew-self" {
  capabilities = ["update"]
}
path "auth/token/lookup-self" {
  capabilities = ["read"]
}
