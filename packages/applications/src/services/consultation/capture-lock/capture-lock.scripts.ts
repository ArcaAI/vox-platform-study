/**
 * TASK-1105 — the capture-lease Lua scripts, private to `ConsultationCaptureLockService` (see the
 * README "Lease helper decision"). Every write is owner-checked and atomic (Redis runs one script at
 * a time), so two pods racing a claim are arbitrated by Redis itself.
 *
 * The stored value is the JSON `{ holderKey, captureGroupId?, sids, credentialClass, principalId, since }`.
 * `sids` is never empty while the key exists (the last member's release deletes the key), so cjson
 * never has to encode an empty array (which it would write as `{}`).
 *
 * Every script answers a TABLE whose first entry is the outcome. `IRedisCacheService.eval` answers
 * `null` when Redis is down or the script failed, so `null` always means "unavailable".
 */

/**
 * KEYS[1] lease. ARGV[1] claimant value (JSON), ARGV[2] TTL seconds, ARGV[3] '1' = takeover.
 * → {'acquired', value, pttl} | {'joined', value, pttl} | {'taken_over', value, pttl, previous} | {'held', current, pttl}
 */
export const CAPTURE_CLAIM_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local ttl = tonumber(ARGV[2])
if not raw then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ttl)
  return {'acquired', ARGV[1], redis.call('PTTL', KEYS[1])}
end
local current = cjson.decode(raw)
local claimant = cjson.decode(ARGV[1])
if current.holderKey == claimant.holderKey then
  local seen = {}
  for _, sid in ipairs(current.sids) do seen[sid] = true end
  for _, sid in ipairs(claimant.sids) do
    if not seen[sid] then
      table.insert(current.sids, sid)
      seen[sid] = true
    end
  end
  local joined = cjson.encode(current)
  redis.call('SET', KEYS[1], joined, 'EX', ttl)
  return {'joined', joined, redis.call('PTTL', KEYS[1])}
end
if ARGV[3] == '1' then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ttl)
  return {'taken_over', ARGV[1], redis.call('PTTL', KEYS[1]), raw}
end
return {'held', raw, redis.call('PTTL', KEYS[1])}
`;

/**
 * Replace a STALE holder, only if the stored value is still exactly the one read (compare-and-set).
 * KEYS[1] lease. ARGV[1] expected value, ARGV[2] claimant value, ARGV[3] TTL seconds.
 * → {'acquired', value, pttl} | {'changed'}
 */
export const CAPTURE_STEAL_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return {'changed'}
end
redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
return {'acquired', ARGV[2], redis.call('PTTL', KEYS[1])}
`;

/**
 * Extend the lease for a member session; a session of the holding group that is not yet a member
 * is added. Nothing is created when the key is absent.
 * KEYS[1] lease. ARGV[1] sid, ARGV[2] the session's holder key, ARGV[3] TTL seconds.
 * → {'renewed', pttl} | {'lost'} | {'absent'}
 */
export const CAPTURE_RENEW_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'absent'}
end
local ttl = tonumber(ARGV[3])
local current = cjson.decode(raw)
for _, sid in ipairs(current.sids) do
  if sid == ARGV[1] then
    redis.call('EXPIRE', KEYS[1], ttl)
    return {'renewed', redis.call('PTTL', KEYS[1])}
  end
end
if current.holderKey == ARGV[2] then
  table.insert(current.sids, ARGV[1])
  redis.call('SET', KEYS[1], cjson.encode(current), 'EX', ttl)
  return {'renewed', redis.call('PTTL', KEYS[1])}
end
return {'lost'}
`;

/**
 * Remove member sessions; delete the key when none is left (compare-and-delete). The TTL of a
 * retained lease is kept.
 * KEYS[1] lease. ARGV[1] JSON array of sids.
 * → {'released'} | {'retained', value, pttl} | {'not_holder'} | {'absent'}
 */
export const CAPTURE_RELEASE_MEMBERS_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'absent'}
end
local current = cjson.decode(raw)
local leaving = {}
for _, sid in ipairs(cjson.decode(ARGV[1])) do leaving[sid] = true end
local kept = {}
local removed = 0
for _, sid in ipairs(current.sids) do
  if leaving[sid] then
    removed = removed + 1
  else
    table.insert(kept, sid)
  end
end
if removed == 0 then
  return {'not_holder'}
end
if #kept == 0 then
  redis.call('DEL', KEYS[1])
  return {'released'}
end
current.sids = kept
local value = cjson.encode(current)
redis.call('SET', KEYS[1], value, 'KEEPTTL')
return {'retained', value, redis.call('PTTL', KEYS[1])}
`;

/** Unconditional delete (stop / close / approve). KEYS[1] lease. → {'released'} | {'absent'} */
export const CAPTURE_RELEASE_ALL_SCRIPT = `
if redis.call('DEL', KEYS[1]) == 1 then
  return {'released'}
end
return {'absent'}
`;

/** KEYS[1] lease. → {'held', value, pttl} | {'free'} */
export const CAPTURE_PEEK_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'free'}
end
return {'held', raw, redis.call('PTTL', KEYS[1])}
`;
