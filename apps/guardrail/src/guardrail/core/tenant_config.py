"""Per-tenant Guardrail config resolution from the database.

The Guardrail service resolves the admin-chosen provider/model **per tenant** at
request time by reading ``core."AiRoutingPolicy"`` (the ELECTED ``isDefault``
configuration per ``(tenant, taskKey)``) joined to ``core."AiModel"`` by the
``modelId`` FK, directly (SQLAlchemy + asyncpg, mirroring STT's read-only DB
access), with a short TTL cache (~60s). TASK-862 repointed this read off the
retired ``AiTaskDefault`` projection; nothing reads that table any more.

**The runtime cascade is exactly TWO tiers: request tenant → SYSTEM.**

    1. rows for the request tenant (``X-Tenant-Id`` header) — each lookup
       widens to the SYSTEM tenant's rows, preferring the tenant's own elected
       ``AiRoutingPolicy`` row over the SYSTEM row for the same task key
    2. the SYSTEM tenant's rows (``00000000-…``) — the platform default tier
    3. TUNING (``temperature`` / ``maxTokens`` / ``timeoutS``) rides on the
       SAME winning row's ``configJson`` — ``AiRuntimeProfile`` was retired by
       TASK-862 — so a tenant that elected its own configuration tunes it;
       provider and model SELECTION stays fail-closed (there is no env engine
       left to fall back to — guardrail hosts no LLM)

A request with **no** ``X-Tenant-Id`` has no tenant context and therefore
resolves SYSTEM only. It must never act as some customer tenant.

There is deliberately NO "default tenant" knob. SYSTEM is the DECLARED widening
target, not a configurable value, and ``50000000-…`` ("Global") is a CUSTOMER
tenant — the playground platform admins use to trial configuration before
promoting it into SYSTEM (``seed/00-constants.ts``). Promotion is an explicit
administrative action, never a resolution step: a runtime that falls back to
``50000000-…`` serves one customer's configuration to every other tenant. This
resolver did exactly that until /736 (GUARDRAIL_DEFAULT_TENANT_ID,
defaulting to the Global tenant) — see ``.claude/rules/00-project-context.md``
Principles, owner clarification 2026-08-16.

Tenant/SYSTEM precedence follows ``AiProviderConnection``'s three-state
semantics (``packages/applications/.../ai-provider-connection/constants.ts``):
absent (no tenant row) = no opinion, so the SYSTEM row applies; ENABLED = the
tenant's row wins outright; DISABLED = a VETO — the tenant has explicitly
refused a selection and the resolver fails closed (503, raised as
:class:`TenantSelectionVetoedError` and mapped in ``core/dependencies.py``)
rather than silently falling through to the SYSTEM row.

Cross-worker contract (the seed provides the SYSTEM rows):
    ``AiRoutingPolicy`` — taskKey ``guardrail.validate``, ``isDefault`` → ``modelId``
    ``AiModel``         — ``id`` → provider / sourceUri / metaData.azureDeployment
The model sent to the runtime is the AiModel row's **sourceUri**, not the slug.

Selection is DB-only (fail-closed at the dependency layer when the resolved
config is empty), and an ABSENT row is the only thing that widens to SYSTEM. A
DB read that FAILS raises :class:`TenantConfigUnavailableError` instead — it is
neither cached nor mistaken for "no tenant opinion", because a tenant may only
TIGHTEN relative to SYSTEM and would otherwise be silently downgraded to the
platform floor. The caller must not fall back to env for provider/model
selection either way.

Guardrail deliberately keeps this SQL resolver rather than adopting the HTTP
effective-config client the other services use. The ``temperature`` /
``maxTokens`` / ``timeoutS`` tuning is read off the winning row's ``configJson``
in the SAME query, so it costs no extra round-trip or TTL window. Those tuning
fields fail safe (absent ⇒ the judge policy's own defaults); the fail-closed
posture above still governs provider/model selection. Model WEIGHT paths stay
out of scope for this resolver.

This choice was re-examined against preferring gateway-resolved injection
over per-service DB reads, and CONFIRMED, on two
grounds the paragraph above did not state:

  1. Guardrail's callers are PEER SERVICES, not the gateway. TEXT calls
     ``POST /api/medical/validate`` directly (``text/services/external_guardrail.py``)
     and forwards only ``X-Tenant-Id`` — it has no resolved config to inject.
     The TTS pattern works precisely because the gateway is the caller;
     for guardrail that precondition does not hold, so injection is not
     structurally available.
  2. Pulling effective config over HTTP would put the GATEWAY on guardrail's
     safety-critical validate path and close a call cycle
     (gateway → TEXT → guardrail → gateway). A safety engine must not acquire a
     liveness dependency on the service it is protecting.

Of the three things that must not survive per-service, two are already
sound here: the TTL is DECLARED config (``settings.db.config_cache_ttl_s``,
env ``GUARDRAIL_V2_DB_CONFIG_CACHE_TTL_S``), not an invented constant; and the
fail-open/closed choice is fail-CLOSED on selection (503 in
``core/dependencies.py``), which lane F generalised into
``SettingDescriptor.failMode``. The cache key is ``f"{task_key}::{tenant_id}"`` —
tenant-keyed, so the tenant-keying requirement is satisfied.

The one genuine gap is INVALIDATION: a gateway-side ``AiRoutingPolicy`` /
``AiModel`` change is not pushed here, so it lands within one TTL window rather
than immediately. Closing it needs a PUBLISHER in the gateway (the TS side
already has its own settings channel, ``app-settings:invalidate``); a subscriber
here without one would be dead code, so it is deliberately not added yet.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, String, select
from sqlalchemy.dialects.postgresql import ENUM, JSONB
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from guardrail.core.config import Settings
from guardrail.core.logging import get_logger
from guardrail.core.metrics import record_config_cache_event

logger = get_logger(__name__)

# Cross-worker contract — do NOT rename (seeded by the TS worker).
TASK_KEY_GUARDRAIL_VALIDATE = "guardrail.validate"

# aux-model selection keys (SYSTEM AiRoutingPolicy ⋈ AiModel):
#   guardrail.safety → LLM-safety moderation model (six tasks)
#   guardrail.pii → PII span model (English only)
#   guardrail.groundedness → NLI entailment scorer
# The runtime model id is the joined AiModel row's sourceUri (never the slug), and
# the model's LABEL TAXONOMY rides along in `AiModel._metadata.labelTaxonomy` — so a
# taxonomy is resolved through the SAME tenant → SYSTEM cascade as the selection it
# belongs to, which is what makes it configuration rather than a Python literal.
# The models themselves run in `apps/nlp` ( Phases 3 & 6).
TASK_KEY_GUARDRAIL_SAFETY = "guardrail.safety"
#: TASK-1049 R1 / TASK-1050 §10.3 — the prompt-injection classifier (Prompt Guard 2 86M)
#: that answers `jailbreak_detection` in place of the `guardrail.safety` model. Same
#: tenant → SYSTEM cascade and the same veto semantics as `guardrail.safety`. ABSENT at
#: both tiers = no opinion: `jailbreak_detection` stays on the `guardrail.safety` model,
#: exactly as before this key existed. A tenant VETO makes it undetermined (never a
#: fold-through to GLiGuard).
TASK_KEY_GUARDRAIL_INJECTION = "guardrail.injection"
TASK_KEY_GUARDRAIL_PII = "guardrail.pii"
#: TASK-1035 — the PII span model `apps/text`'s egress pipeline pseudonymizes from,
#: returned by `/guardrail/screen/inbound` when `include_pii_spans` is set.
TASK_KEY_GUARDRAIL_PII_SPANS = "guardrail.pii.spans"
TASK_KEY_GUARDRAIL_GROUNDEDNESS = "guardrail.groundedness"

# AVAILABILITY (TASK-886) — WHICH declared screening policies apply to a tenant.
#
# A PSEUDO task key, deliberately: it names no `AiRoutingPolicy` row and joins no
# `AiModel`. It rides this resolver's existing machinery — the same TTL cache,
# the same `f"{task_key}::{tenant_id}"` key (rule 06 makes tenant-keying
# MANDATORY), the same single-flight, the same `invalidate()` — instead of
# growing a second cache beside it, which is how two caches for one plane drift
# apart. `_load_from_db` routes it to `_load_availability`.
TASK_KEY_GUARDRAIL_AVAILABILITY = "guardrail.availability"

# Platform-wide rows live on the SYSTEM tenant (house rule: NULL-tenant is banned).
SYSTEM_TENANT_ID = "00000000-0000-0000-0000-000000000000"

# a DECLARED tenant-less internal call.
#
# Some internal work genuinely has no tenant (the platform-wide async
# `job_processor`, whose Redis job envelope has no tenant column at all; a by-slug
# model-weight lookup; a control-plane pull). Before this marker those calls were
# INDISTINGUISHABLE from an `X-Tenant-Id` dropped in transit, and this resolver had
# to guess. Guessing is what made the failure mode invisible: because a tenant may
# only TIGHTEN relative to SYSTEM, resolving SYSTEM on an absent header silently
# downgrades a tenant that chose a stricter safety posture to the platform floor,
# with no error raised anywhere.
#
# The value is deliberately NOT UUID-shaped, so a future bug that treats it as a
# real tenant id trips an existing UUID check instead of addressing some tenant's
# rows. `tenantless:` alone is not enough — the reason slug is REQUIRED so a log
# line naming the value explains itself.
TENANTLESS_PREFIX = "tenantless:"


def is_tenantless_marker(tenant_id: str | None) -> bool:
    """True when the caller DECLARED it has no tenant (vs. simply omitting one)."""
    return bool(tenant_id) and str(tenant_id).strip().startswith(TENANTLESS_PREFIX)


# Internal keys of the resolved per-tenant field map (cache entries).
KEY_PROVIDER = "provider"
KEY_MODEL = "model"
KEY_AZURE_DEPLOYMENT = "azure-deployment"
# The selected model's declared label taxonomy, JSON-encoded (the cache holds strings).
KEY_LABEL_TAXONOMY = "label-taxonomy"
# The selected model's declared POLICY blob, JSON-encoded (/A-5).
# Thresholds and verdict-deciding criteria are configuration, and they ride the
# registry row for the same reason the taxonomy does: it is the one plane already
# resolved through the two-tier `request tenant → SYSTEM` cascade. See
# `core/policy.py` for the governed key set and the per-key `failMode`.
KEY_POLICY = "policy"
#: The tenant's AVAILABILITY selection, JSON-encoded (TASK-886). Read from
#: `core."TenantGuardrailPolicy"`, NOT from a registry row: availability says
#: which CHECKS run, which is a different question from which MODEL runs.
KEY_AVAILABILITY = "availability"
#: The selected NLI checkpoint's ENTAILMENT CALIBRATION
#: (`AiModel._metadata.entailment`). Distinct from `labelTaxonomy`: it declares
#: which adapter the row expects and the score bounds that adapter's specific
#: BUILD — including its quantisation — was calibrated against. `apps/nlp`
#: refuses to score when it is absent or names a different adapter, so failing
#: to forward it degrades the groundedness gate to `unverified` rather than
#: letting it mis-score. That is the safe direction, but it is still a gate
#: that silently stops working, so this key must travel with the selection.
KEY_ENTAILMENT = "entailment"
# Tuning read off the winning `AiRoutingPolicy.configJson` (TASK-862 — the
# former `AiRuntimeProfile` row), cached alongside the selection keys.
KEY_TEMPERATURE = "temperature"
KEY_MAX_TOKENS = "max-tokens"
KEY_TIMEOUT_S = "timeout-s"
#: The ENGINE ENDPOINT for the selected judge provider, read from that provider's
#: `AiProviderConnection` row through the same two-tier cascade (TASK-890), and
#: the tenant tier that row came FROM.
#:
#: Non-secret, and deliberately the ONLY thing taken off that row.
#: `encryptedApiKey` is Vault-Transit ciphertext guardrail cannot decrypt and must
#: never try to — which is exactly why the fallback these two keys feed is
#: restricted to ENGINE_SERVED_PROVIDERS, whose engines authenticate nobody.
KEY_PROVIDER_BASE_URL = "provider-base-url"
KEY_PROVIDER_CONNECTION_TENANT = "provider-connection-tenant"

#: Providers served by an engine the PLATFORM (or the tenant) runs, which take an
#: address and no credential — mirroring `PLATFORM_SELF_HOST_CONNECTIONS`'s `llm:`
#: entries in `seed/17-ai-provider-connection.ts`, and the set `apps/text` serves
#: through `OpenAICompatProvider` (`api_key=... or "not-needed"`).
#:
#: This is a CAPABILITY CLASSIFICATION, not configuration: it answers "does this
#: provider need a credential at all", which is a property of the wire, not a
#: choice an admin makes. Everything an admin does choose — which provider, which
#: model, which endpoint — is still resolved from the registry.
ENGINE_SERVED_PROVIDERS = frozenset({"lm-studio", "ollama", "vllm", "llama-cpp", "built-in"})

#: The capability discriminator on `AiProviderConnection` for an LLM connection.
#: The judge is an LLM call; the same (tenant, provider) pair can also hold an
#: `stt`/`tts` row, and reading one of those for a judgement would be a category
#: error the unique key `(tenantId, service, provider)` exists to prevent.
_LLM_SERVICE = "llm"

# Weight-source keys carried alongside the model identity.
_SLUG_TASK_KEY_PREFIX = "slug::"
KEY_CHECKSUM = "checksum"
KEY_SOURCE = "source"
KEY_SOURCE_REVISION = "source-revision"
#: TASK-1050: the row's judge capability declaration (`AiModel._metadata.judge`) and
#: its serving library (`AiModel.libraryName`) — the judge runner reads both.
KEY_JUDGE = "judge"
KEY_LIBRARY_NAME = "library-name"
#: TASK-1050 W5: `AiModel.servedBy` — the workload that executes the row. The judge runner picks
#: a `qwen3guard_native` model's transport from it (`lmstudio` → TEXT `native_chat`, else nlp).
KEY_SERVED_BY = "served-by"


class TenantSelectionVetoedError(Exception):
    """A tenant explicitly DISABLED its own elected ``AiRoutingPolicy`` row for a task key.

    Three-state parity with ``AiProviderConnection``: absent = no opinion (the
    SYSTEM row applies), ENABLED = the tenant's row wins, DISABLED = a VETO.
    The resolver must fail closed here and must never fold through to the
    SYSTEM row — callers map this to HTTP 503 (see ``core/dependencies.py``).
    """

    def __init__(self, *, tenant_id: str, task_key: str) -> None:
        self.tenant_id = tenant_id
        self.task_key = task_key
        super().__init__(
            f"tenant {tenant_id!r} has DISABLED its own AiRoutingPolicy selection "
            f"for task_key {task_key!r} — veto, not falling through to SYSTEM."
        )


class TenantConfigUnavailableError(Exception):
    """The tenant's rows could not be READ — which is NOT the same as absent.

    Absence means "no opinion" and legitimately widens to SYSTEM. A failed read
    means we do not KNOW the tenant's opinion, and because a tenant may only
    TIGHTEN relative to SYSTEM, answering with the platform row silently
    downgrades a tenant that chose a stricter posture. Same reasoning as
    ``TENANTLESS_PREFIX`` above: an unknown is only safe once it stops being
    indistinguishable from a declared absence. Callers map this to HTTP 503.
    """

    def __init__(self, *, tenant_id: str, task_key: str, cause: str) -> None:
        self.tenant_id = tenant_id
        self.task_key = task_key
        super().__init__(
            f"could not read guardrail config for tenant {tenant_id!r}, task_key "
            f"{task_key!r}: {cause} — not widening to SYSTEM."
        )


class _Base(DeclarativeBase):
    """Declarative base local to the guardrail tenant-config reader."""


# Mirror Prisma's `core."ResourceStatusType"` enum so the resourceStatus filter
# binds correctly against the Postgres enum column (create_type=False — it already
# exists from Prisma). Member set MUST match enums.prisma exactly
# (packages/database/src/prisma/db_main/enums.prisma).
_ResourceStatusType = ENUM(
    "ENABLED",
    "DISABLED",
    "SUSPENDED",
    "ARCHIVED",
    "DELETED",
    name="ResourceStatusType",
    schema="core",
    create_type=False,
)


# Mirror Prisma's `core."AiRoutingPolicyStatus"` enum (enums.prisma) — same
# create_type=False posture as `_ResourceStatusType` above.
_AiRoutingPolicyStatus = ENUM(
    "DRAFT",
    "ACTIVE",
    "ARCHIVED",
    name="AiRoutingPolicyStatus",
    schema="core",
    create_type=False,
)


class AiRoutingPolicyRead(_Base):
    """Read-only mapping of ``core."AiRoutingPolicy"`` (column names from Prisma).

    TASK-862: this replaced ``AiTaskDefaultRead``. One row is ONE provider
    configuration for ``(tenantId, taskKey)``; the ``isDefault = true`` row is
    the elected default (DB-enforced, at most one per selection) and ``modelId``
    is the FK into the catalogue — no string join on a slug any more.
    """

    __tablename__ = "AiRoutingPolicy"
    __table_args__ = {"schema": "core"}

    id: Mapped[str] = mapped_column(String, primary_key=True)
    tenant_id: Mapped[str] = mapped_column("tenantId", String)
    task_key: Mapped[str] = mapped_column("taskKey", String)
    model_id: Mapped[str | None] = mapped_column("modelId", String)
    is_default: Mapped[bool] = mapped_column("isDefault", Boolean)
    enabled: Mapped[bool] = mapped_column(Boolean)
    status: Mapped[str] = mapped_column(_AiRoutingPolicyStatus)
    resource_status: Mapped[str] = mapped_column("resourceStatus", _ResourceStatusType)
    # Task-specific extras (absorbed from `AiTaskDefault.configJson`); carries
    # the `temperature` / `maxTokens` / `timeoutS` tuning since TASK-862.
    config_json: Mapped[dict[str, Any] | None] = mapped_column("configJson", JSONB)


class AiModelRead(_Base):
    """Read-only mapping of ``core."AiModel"`` (registry columns this reader needs)."""

    __tablename__ = "AiModel"
    __table_args__ = {"schema": "core"}

    id: Mapped[str] = mapped_column(String, primary_key=True)
    tenant_id: Mapped[str] = mapped_column("tenantId", String)
    slug: Mapped[str] = mapped_column(String)
    provider: Mapped[str | None] = mapped_column(String)
    source_uri: Mapped[str | None] = mapped_column("sourceUri", String)
    meta_data: Mapped[dict[str, Any] | None] = mapped_column("_metadata", JSONB)
    resource_status: Mapped[str] = mapped_column("resourceStatus", _ResourceStatusType)
    # Weight-source columns. `localPath` is NOT among them: TASK-890 dropped
    # the column (it is DERIVED from the bucket identity now), and guardrail
    # forwarded it to nobody anyway. Naming it here 500s every resolve.
    checksum: Mapped[str | None] = mapped_column(String)
    source: Mapped[str | None] = mapped_column(String)
    source_revision: Mapped[str | None] = mapped_column("sourceRevision", String)
    #: TASK-1049 Track R / TASK-1050: which loader serves the row (`transformers`, `seq-cls`, …).
    library_name: Mapped[str | None] = mapped_column("libraryName", String)
    #: TASK-1050 W5: the workload that executes the row (`lmstudio`, `nlp`, `text`, …).
    served_by: Mapped[str | None] = mapped_column("servedBy", String)


class AiProviderConnectionRead(_Base):
    """Read-only mapping of ``core."AiProviderConnection"`` — the ENDPOINT only.

    `encryptedApiKey` and `keyVersion` are deliberately ABSENT from this mapping,
    not merely unread: a column this class does not name is a column no future
    edit here can accidentally select. Guardrail resolves an address for a keyless
    engine and nothing else; a credential reaches `apps/text` only as the opaque
    blob the gateway (or the caller) injected.
    """

    __tablename__ = "AiProviderConnection"
    __table_args__ = {"schema": "core"}

    id: Mapped[str] = mapped_column(String, primary_key=True)
    tenant_id: Mapped[str] = mapped_column("tenantId", String)
    service: Mapped[str] = mapped_column(String)
    provider: Mapped[str] = mapped_column(String)
    base_url: Mapped[str | None] = mapped_column("baseUrl", String)
    enabled: Mapped[bool] = mapped_column(Boolean)
    resource_status: Mapped[str] = mapped_column("resourceStatus", _ResourceStatusType)


class TenantGuardrailPolicyRead(_Base):
    """Read-only mapping of ``core."TenantGuardrailPolicy"`` (TASK-886).

    ONE row per tenant (``tenantId`` is unique); the SYSTEM tenant owns the
    platform default set. ``policies`` is the selected set keyed by the check
    names in ``services/screening.py``.
    """

    __tablename__ = "TenantGuardrailPolicy"
    __table_args__ = {"schema": "core"}

    id: Mapped[str] = mapped_column(String, primary_key=True)
    tenant_id: Mapped[str] = mapped_column("tenantId", String)
    policies: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    resource_status: Mapped[str] = mapped_column("resourceStatus", _ResourceStatusType)


_GuardrailNoticeStatusType = ENUM(
    "OPEN",
    "ACKNOWLEDGED",
    "RESOLVED",
    name="GuardrailNoticeStatus",
    schema="core",
    create_type=False,
)


class GuardrailNoticeRead(_Base):
    """Read-only mapping of ``core."GuardrailNotice"`` — ONLY what an override check needs.

    TASK-1050 (contract amendment 5d0760a60): the harness re-runs a blocked node after an
    `acknowledged` hold resolution and sends ``X-Hope-Guardrail-Override: <noticeId>``.
    Guardrail never trusts the header; it reads this row (the sanctioned read-only SQL
    transport) and honours the override only for a matching, resolved, recent notice.
    The gateway is the only writer of the table.
    """

    __tablename__ = "GuardrailNotice"
    __table_args__ = {"schema": "core"}

    id: Mapped[str] = mapped_column(String, primary_key=True)
    tenant_id: Mapped[str] = mapped_column("tenantId", String)
    status: Mapped[str] = mapped_column("status", _GuardrailNoticeStatusType)
    resolution: Mapped[str | None] = mapped_column(String)
    dedupe_key: Mapped[str] = mapped_column("dedupeKey", String)
    # TASK-1072 — the run step the notice was raised in: a superseding run re-screens under a new
    # run id and matches the override by THIS scope (`apply_guardrail_override`).
    run_id: Mapped[str | None] = mapped_column("runId", String)
    node_id: Mapped[str | None] = mapped_column("nodeId", String)
    # TASK-1072 — a gateway-derived run-scoped notice names the notice its run is parked on
    # (``pausedOnNoticeId``); the override matches that notice's finding.
    meta_data: Mapped[dict[str, Any] | None] = mapped_column("_metadata", JSONB)
    created_at: Mapped[Any] = mapped_column("createdAt", DateTime)
    resolved_at: Mapped[Any] = mapped_column("resolvedAt", DateTime)


#: The hold timeout cap (`guardrail.hold.timeoutSeconds` ceiling, README §9.8.1): an
#: override naming a notice older than this is refused.
GUARDRAIL_OVERRIDE_MAX_AGE_S = 24 * 60 * 60

_NOTICE_ID_SHAPE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


@dataclass(frozen=True)
class GuardrailOverrideVerdict:
    """Whether an `X-Hope-Guardrail-Override` may be honoured, and for which dedupe key."""

    ok: bool
    reason: str = ""
    dedupe_key: str | None = None
    #: TASK-1072 — the run / node the verified notice was raised in (absent outside a run).
    run_id: str | None = None
    node_id: str | None = None


def _paused_on(row: Any) -> str | None:
    """``_metadata.pausedOnNoticeId`` of a gateway-derived run-scoped notice, else ``None``."""
    meta = getattr(row, "meta_data", None)
    value = meta.get("pausedOnNoticeId") if isinstance(meta, dict) else None
    return value if isinstance(value, str) and value else None


def _override_refusal(
    row: Any, tenant_id: str, *, now: datetime | None, max_age_s: int
) -> str | None:
    """Why ``row`` cannot back an override, or ``None`` when it can (tenant checked first)."""
    if row is None:
        return "unknown_notice"
    if str(getattr(row, "tenant_id", "")) != str(tenant_id):
        return "tenant_mismatch"
    if str(getattr(row, "status", "")).upper() != "RESOLVED":
        return "not_resolved"
    if str(getattr(row, "resolution", "") or "").lower() != "acknowledged":
        return "not_acknowledged"
    created = getattr(row, "created_at", None)
    if not isinstance(created, datetime):
        return "expired"
    if created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    if ((now or datetime.now(UTC)) - created).total_seconds() > max_age_s:
        return "expired"
    if not str(getattr(row, "dedupe_key", "") or ""):
        return "no_dedupe_key"
    return None


def _override_verdict(row: Any, *, dedupe_key: str) -> GuardrailOverrideVerdict:
    if not dedupe_key:
        return GuardrailOverrideVerdict(False, "no_dedupe_key")
    return GuardrailOverrideVerdict(
        True,
        "",
        dedupe_key,
        run_id=str(getattr(row, "run_id", None) or "") or None,
        node_id=str(getattr(row, "node_id", None) or "") or None,
    )


@dataclass(frozen=True)
class GuardrailTenantConfig:
    """A resolved per-tenant guardrail config (any field may be ``None``)."""

    provider: str | None = None
    model: str | None = None
    azure_deployment: str | None = None
    # The selected model's declared label taxonomy (`AiModel._metadata.labelTaxonomy`).
    # `None` = the row has no opinion, which for a taxonomy is FAIL-CLOSED at the
    # call site: guardrail carries no built-in label list to fall back on.
    label_taxonomy: dict[str, Any] | None = None
    # The selected model's declared POLICY blob (`AiModel._metadata.policy`).
    # `None` = the row has no opinion; what that MEANS is declared per key in
    # `core/policy.py` (fail-closed for criteria, open-to-default for tuning) —
    # never decided at the call site.
    policy: dict[str, Any] | None = None
    #: `AiModel._metadata.entailment` — the selected NLI build's calibration.
    entailment: dict[str, Any] | None = None
    #: The tenant's AVAILABILITY selection (TASK-886), or `None` when the
    #: `guardrail.availability` pseudo task key was not the one resolved.
    #: `None` and `{}` mean the same thing to `GuardrailAvailability.from_blob`
    #: — "no opinion", which resolves the platform default set. There is no
    #: value of this field that turns screening off.
    availability: dict[str, Any] | None = None
    #: The selected judge provider's ENGINE ENDPOINT and the tenant tier its
    #: `AiProviderConnection` row came from (TASK-890). Populated only for
    #: `ENGINE_SERVED_PROVIDERS`; `None` everywhere else, including for every
    #: cloud provider, which therefore has no fallback and stays fail-closed
    #: without an injected credential.
    provider_base_url: str | None = None
    provider_connection_tenant_id: str | None = None
    # The tenant the primary lookup targeted (request tenant or default tenant).
    source_tenant_id: str | None = None
    # Tuning off the winning row's ``configJson`` (TASK-862; formerly the
    # ``AiRuntimeProfile`` row). None on every field means "no opinion": the
    # judge policy's own defaults win, byte-identical to the untuned path.
    temperature: float | None = None
    max_tokens: int | None = None
    timeout_s: int | None = None
    # Weight source. None on every field means "no DB opinion", so the
    # caller's env fallback keeps behaviour byte-identical to the env-only path.
    checksum: str | None = None
    source: str | None = None
    source_revision: str | None = None
    #: TASK-1050: `AiModel._metadata.judge` — the lanes / protocol / category map the
    #: row DECLARES. `None` = no declaration (only the grandfathered medical lane runs).
    judge: dict[str, Any] | None = None
    #: TASK-1050: `AiModel.libraryName`, forwarded to apps/nlp so it binds the right loader.
    library_name: str | None = None
    #: TASK-1050 W5: `AiModel.servedBy`. `None` = the row did not say (the nlp judge path).
    served_by: str | None = None


@dataclass
class _CacheEntry:
    keys: dict[str, str]
    expires_at: float
    # A cached VETO (see `TenantSelectionVetoedError`) must keep raising on
    # every cache hit within the TTL — it must never be read back as `keys`
    # (which would look like silent fall-through to "no opinion").
    vetoed: bool = False


def _decode_taxonomy(value: str | None) -> dict[str, Any] | None:
    """Decode the cached taxonomy blob; unparseable ⇒ None (fail closed upstream)."""
    if not value:
        return None
    try:
        decoded = json.loads(value)
    except (TypeError, ValueError):
        return None
    return decoded if isinstance(decoded, dict) else None


def _as_float(value: str | None) -> float | None:
    """Parse a cached profile number; unparseable ⇒ None (keep the env value)."""
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _as_int(value: str | None) -> int | None:
    """Parse a cached profile integer; non-positive/unparseable ⇒ None."""
    if value is None:
        return None
    try:
        parsed = int(float(value))
    except (TypeError, ValueError):
        return None
    return parsed if parsed > 0 else None


def _clean(value: str | None) -> str | None:
    """Treat empty/whitespace-only strings as unset (so fallback can apply)."""
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def create_session_factory(
    *, database_url: str, pool_size: int = 5, max_overflow: int = 10
) -> async_sessionmaker[AsyncSession]:
    """Create an async session factory bound to a new read-only engine."""
    engine = create_async_engine(
        database_url,
        pool_size=pool_size,
        max_overflow=max_overflow,
        pool_pre_ping=True,
    )
    return async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


class TenantConfigResolver:
    """Resolves per-tenant guardrail config with a simple per-tenant TTL cache."""

    def __init__(
        self,
        *,
        session_factory: Callable[[], AsyncSession],
        cache_ttl_s: int = 60,
        time_func: Callable[[], float] = time.monotonic,
    ) -> None:
        self._session_factory = session_factory
        self._cache_ttl_s = cache_ttl_s
        self._time = time_func
        self._cache: dict[str, _CacheEntry] = {}
        # Single-flight. One in-flight load per `task_key::tenant_id`;
        # every other coroutine that misses the same key AWAITS that load instead of
        # issuing its own. Without it, the opening burst of N consultation sessions is
        # N identical `AiRoutingPolicy ⋈ AiModel` queries against a pool_size=5 engine.
        # Keyed identically to the cache, so coalescing can never merge two tenants.
        self._in_flight: dict[str, asyncio.Future[dict[str, str]]] = {}

    async def resolve(
        self,
        tenant_id: str | None,
        task_key: str = TASK_KEY_GUARDRAIL_VALIDATE,
    ) -> GuardrailTenantConfig:
        """Resolve config for ``tenant_id`` (header value), widening to SYSTEM.

        ``task_key`` selects which elected ``AiRoutingPolicy`` row to read —
        ``guardrail.validate`` (default), ``guardrail.safety`` (GLiNER) or
        ``guardrail.groundedness`` (MiniCheck).

        Resolution order: request-tenant rows → SYSTEM rows → env (the caller
        applies env defaults for any field still ``None``). Widening is
        tenant-level: a request tenant with no guardrail rows defers entirely to
        SYSTEM, so an azure-deployment never bleeds across a provider boundary.
        A blank/absent ``tenant_id`` resolves SYSTEM directly — never a customer
        tenant (see the module docstring).
        """
        raw = (tenant_id or "").strip()
        # A DECLARED tenant-less call routes to SYSTEM explicitly, and is NOT an
        # anomaly. Recognising it here — before the `or None` coercion — is what
        # keeps "absent" available as an unambiguous defect signal: after
        # every legitimate caller either names a tenant or names its reason.
        if is_tenantless_marker(raw):
            logger.debug(
                "guardrail.tenant.declared_tenantless",
                marker=raw,
                task_key=task_key,
            )
            raw = ""
        requested = raw or None
        primary_tenant = requested or SYSTEM_TENANT_ID

        keys = await self._get_for_tenant(primary_tenant, task_key)
        source = primary_tenant
        if not keys and primary_tenant != SYSTEM_TENANT_ID:
            keys = await self._get_for_tenant(SYSTEM_TENANT_ID, task_key)
            source = SYSTEM_TENANT_ID

        return GuardrailTenantConfig(
            provider=_clean(keys.get(KEY_PROVIDER)),
            model=_clean(keys.get(KEY_MODEL)),
            azure_deployment=_clean(keys.get(KEY_AZURE_DEPLOYMENT)),
            label_taxonomy=_decode_taxonomy(keys.get(KEY_LABEL_TAXONOMY)),
            policy=_decode_taxonomy(keys.get(KEY_POLICY)),
            entailment=_decode_taxonomy(keys.get(KEY_ENTAILMENT)),
            availability=_decode_taxonomy(keys.get(KEY_AVAILABILITY)),
            provider_base_url=_clean(keys.get(KEY_PROVIDER_BASE_URL)),
            provider_connection_tenant_id=_clean(keys.get(KEY_PROVIDER_CONNECTION_TENANT)),
            source_tenant_id=source,
            temperature=_as_float(keys.get(KEY_TEMPERATURE)),
            max_tokens=_as_int(keys.get(KEY_MAX_TOKENS)),
            timeout_s=_as_int(keys.get(KEY_TIMEOUT_S)),
            checksum=_clean(keys.get(KEY_CHECKSUM)),
            source=_clean(keys.get(KEY_SOURCE)),
            source_revision=_clean(keys.get(KEY_SOURCE_REVISION)),
            judge=_decode_taxonomy(keys.get(KEY_JUDGE)),
            library_name=_clean(keys.get(KEY_LIBRARY_NAME)),
            served_by=_clean(keys.get(KEY_SERVED_BY)),
        )

    # `resolve_model_source` / `resolve_model_source_by_slug` are GONE
    # Phase 6): weight STAGING moved to `apps/nlp` with the weights. Guardrail
    # neither materialises a weight file nor names a path — since TASK-890 the
    # path is derived from the bucket identity by whoever loads the weights.

    async def resolve_availability(self, tenant_id: str | None) -> Any:
        """Resolve which screening policies apply to ``tenant_id`` (TASK-886).

        Returns a :class:`~guardrail.core.availability.GuardrailAvailability`.
        Widening is the SAME two tiers as everything else in this module —
        request tenant → SYSTEM, on ABSENCE ONLY — because it goes through
        :meth:`resolve`, which already implements it. An empty or all-disabled
        row reads as absence at BOTH ends: `_load_availability` returns `{}` for
        it (so `resolve` widens), and `GuardrailAvailability.from_blob` collapses
        it again (so even a hand-written SYSTEM row cannot empty the gate).
        """
        from guardrail.core.availability import GuardrailAvailability

        # TASK-1050 (policy v2): the effective value of every field cascades
        # platform default → SYSTEM row → tenant row FIELD BY FIELD, so both rows
        # are read (each through the same tenant-keyed cache + single-flight). A
        # tenant row that only toggles `enabled` must never reset the action a
        # platform admin set on the SYSTEM row — a whole-row widening could not
        # express that.
        raw = (tenant_id or "").strip()
        if is_tenantless_marker(raw):
            raw = ""
        system_keys = await self._get_for_tenant(SYSTEM_TENANT_ID, TASK_KEY_GUARDRAIL_AVAILABILITY)
        tenant_keys: dict[str, str] = {}
        if raw and raw != SYSTEM_TENANT_ID:
            tenant_keys = await self._get_for_tenant(raw, TASK_KEY_GUARDRAIL_AVAILABILITY)
        system_blob = _decode_taxonomy(system_keys.get(KEY_AVAILABILITY))
        tenant_blob = _decode_taxonomy(tenant_keys.get(KEY_AVAILABILITY))
        return GuardrailAvailability.from_tiers(
            system_blob=system_blob,
            tenant_blob=tenant_blob,
            source_tenant_id=raw if tenant_blob else SYSTEM_TENANT_ID,
        )

    async def resolve_model_id(
        self,
        tenant_id: str | None,
        task_key: str,
    ) -> str | None:
        """Resolve just the runtime model id (``AiModel.sourceUri``) for a task key.

        the aux models (GLiNER / MiniCheck) only need the model
        identity; provider/azure-deployment don't apply. Returns ``None`` when
        no ENABLED SYSTEM selection exists (the caller fails closed with 503).
        """
        cfg = await self.resolve(tenant_id, task_key)
        return cfg.model

    async def _get_for_tenant(self, tenant_id: str, task_key: str) -> dict[str, str]:
        """Return ``{key: value}`` for a tenant, using/refreshing the TTL cache.

        Only a RESULT is cached — a successful load, or a veto. A load ERROR
        raises (see :class:`TenantConfigUnavailableError`) and is not stored, so
        a recovered DB is served immediately rather than after the TTL window.
        Concurrent misses still cost one connection attempt, via single-flight.
        """
        now = self._time()
        cache_key = f"{task_key}::{tenant_id}"
        entry = self._cache.get(cache_key)
        if entry is not None and entry.expires_at > now:
            record_config_cache_event("hit")
            if entry.vetoed:
                raise TenantSelectionVetoedError(tenant_id=tenant_id, task_key=task_key)
            return entry.keys

        # SINGLE-FLIGHT. A load is already running for this exact
        # key — await it rather than starting a second one. `shield` is deliberately
        # NOT used: if the leader is cancelled the followers see the cancellation and
        # retry, which is correct for a request-scoped read.
        running = self._in_flight.get(cache_key)
        if running is not None:
            record_config_cache_event("coalesced")
            return await asyncio.shield(running)

        record_config_cache_event("miss")

        loop = asyncio.get_running_loop()
        future: asyncio.Future[dict[str, str]] = loop.create_future()
        self._in_flight[cache_key] = future
        try:
            keys = await self._load_and_cache(tenant_id, task_key, cache_key, now)
        except BaseException as exc:
            if not future.done():
                future.set_exception(exc)
            # Every waiter must observe the SAME outcome the leader did — a
            # coalesced load that resolved some callers and failed others would be
            # worse than no coalescing at all.
            future.exception()  # mark retrieved; waiters still see it via `await`
            raise
        else:
            if not future.done():
                future.set_result(keys)
            return keys
        finally:
            self._in_flight.pop(cache_key, None)

    async def _load_and_cache(
        self, tenant_id: str, task_key: str, cache_key: str, now: float
    ) -> dict[str, str]:
        """The leader's half of :meth:`_get_for_tenant` — load, then cache."""
        try:
            keys = await self._load_from_db(tenant_id, task_key)
        except TenantSelectionVetoedError:
            # Cache the veto itself (same TTL) so a disabled selection doesn't
            # cost a DB round-trip on every request — but never collapse it
            # into the fail-open empty-dict path below; a veto must keep
            # raising, never look like "no opinion".
            self._cache[cache_key] = _CacheEntry(
                keys={}, expires_at=now + self._cache_ttl_s, vetoed=True
            )
            raise
        except Exception as exc:
            # A failed READ is not an absent row. It used to become `{}`, which
            # `resolve()` reads as "no tenant opinion" and widens to SYSTEM —
            # silently serving the platform floor to a tenant that may have
            # chosen something stricter, for a whole TTL window, with nothing
            # raised anywhere. It is also deliberately NOT cached: a veto is a
            # stable declaration and may be, but a transient error must not
            # outlive the condition that caused it. Single-flight above already
            # bounds the concurrent cost of an unreachable DB to one attempt.
            logger.warning(
                "guardrail.tenant_config.db_error",
                tenant_id=tenant_id,
                task_key=task_key,
                error=str(exc),
            )
            raise TenantConfigUnavailableError(
                tenant_id=tenant_id, task_key=task_key, cause=str(exc)
            ) from exc

        self._cache[cache_key] = _CacheEntry(keys=keys, expires_at=now + self._cache_ttl_s)
        return keys

    async def _load_from_db(
        self,
        tenant_id: str,
        task_key: str = TASK_KEY_GUARDRAIL_VALIDATE,
    ) -> dict[str, str]:
        """Resolve this tenant's guardrail model via ``AiRoutingPolicy ⋈ AiModel``.

        Tenant-first selection (AiProviderConnection three-state parity): reads
        the ELECTED (``isDefault``, ACTIVE) ``task_key`` row for BOTH
        ``tenant_id`` and SYSTEM — ENABLED *or* DISABLED / switched off, so a
        disabled tenant row is visible rather than indistinguishable from an
        absent one — and prefers a tenant-owned live row over the SYSTEM row
        (``_row_rank``). Absence (no tenant row) defers entirely to SYSTEM. A
        tenant-owned row that is DISABLED (``resourceStatus``) or switched off
        (``enabled = false``) is a VETO: raises
        :class:`TenantSelectionVetoedError` rather than folding through to
        SYSTEM (mapped to HTTP 503 in ``core/dependencies.py``).
        The ``AiModel`` join is by the ``modelId`` FK, ENABLED-only and
        shared-read across ``[SYSTEM, request-tenant]``.
        Returns: provider ← ``AiModel.provider``, model ← ``AiModel.sourceUri``,
        azure deployment ← ``AiModel._metadata->>'azureDeployment'``, tuning ←
        ``AiRoutingPolicy.configJson`` (``temperature`` / ``maxTokens`` / ``timeoutS``).
        """
        model_scope = [SYSTEM_TENANT_ID, tenant_id]

        # AVAILABILITY (TASK-886) reads its OWN table — no routing row, no model
        # join. Routed here so it inherits this resolver's cache, single-flight
        # and invalidation rather than growing a parallel one.
        if task_key == TASK_KEY_GUARDRAIL_AVAILABILITY:
            return await self._load_availability(tenant_id)

        # `slug::<slug>` is a by-slug pseudo task key for weight
        # consumers that have no routing row (e.g. harness atomic-fact).
        if task_key.startswith(_SLUG_TASK_KEY_PREFIX):
            return await self._load_model_by_slug(
                task_key[len(_SLUG_TASK_KEY_PREFIX) :], model_scope, tenant_id
            )

        policy_scope = (
            [SYSTEM_TENANT_ID, tenant_id] if tenant_id != SYSTEM_TENANT_ID else [SYSTEM_TENANT_ID]
        )

        async with self._session_factory() as session:
            result = await session.execute(
                select(
                    AiRoutingPolicyRead.tenant_id.label("default_tenant_id"),
                    AiRoutingPolicyRead.resource_status.label("default_resource_status"),
                    AiRoutingPolicyRead.enabled.label("default_enabled"),
                    AiRoutingPolicyRead.config_json.label("config_json"),
                    AiModelRead.tenant_id.label("model_tenant_id"),
                    AiModelRead.provider,
                    AiModelRead.source_uri,
                    AiModelRead.meta_data,
                    # Weight source travels with the identity.
                    AiModelRead.checksum,
                    AiModelRead.source,
                    AiModelRead.source_revision,
                    AiModelRead.library_name,
                    AiModelRead.served_by,
                )
                .select_from(AiRoutingPolicyRead)
                .join(
                    AiModelRead,
                    (AiModelRead.id == AiRoutingPolicyRead.model_id)
                    & AiModelRead.tenant_id.in_(model_scope)
                    & (AiModelRead.resource_status == "ENABLED"),
                    isouter=True,
                )
                .where(
                    AiRoutingPolicyRead.task_key == task_key,
                    AiRoutingPolicyRead.tenant_id.in_(policy_scope),
                    AiRoutingPolicyRead.is_default.is_(True),
                    AiRoutingPolicyRead.status == "ACTIVE",
                    AiRoutingPolicyRead.resource_status.in_(("ENABLED", "DISABLED")),
                )
            )
            rows = result.all()

            def _is_live(r: Any) -> bool:
                return r.default_resource_status == "ENABLED" and bool(
                    getattr(r, "default_enabled", True)
                )

            # VETO: the tenant's OWN elected row is DISABLED or switched off — fail
            # closed, never fall through to the SYSTEM row.
            if tenant_id != SYSTEM_TENANT_ID and any(
                r.default_tenant_id == tenant_id and not _is_live(r) for r in rows
            ):
                raise TenantSelectionVetoedError(tenant_id=tenant_id, task_key=task_key)

            enabled_rows = [r for r in rows if _is_live(r)]
            row = min(enabled_rows, key=lambda r: self._row_rank(r, tenant_id), default=None)
            if row is None:
                return {}

            # The judge provider's ENGINE ENDPOINT (TASK-890), read in the SAME
            # session — a second connection per config load would multiply against
            # a pool_size=5 engine for a value that is cached beside the selection.
            # Issued ONLY for a keyless engine: a cloud selection needs a credential
            # this service must not read, so there is nothing to ask for and it does
            # not ask.
            connection_rows = (
                await self._engine_connection_rows(session, row.provider, tenant_id)
                if row.provider in ENGINE_SERVED_PROVIDERS
                else []
            )

        keys: dict[str, str] = {}
        if row.provider:
            keys[KEY_PROVIDER] = row.provider
        if row.source_uri:
            keys[KEY_MODEL] = row.source_uri
        keys.update(self._metadata_keys(row.meta_data))

        # Weight-source columns. Absent values are simply not
        # set, so the caller's env fallback still applies.
        for key, value in (
            (KEY_CHECKSUM, getattr(row, "checksum", None)),
            (KEY_SOURCE, getattr(row, "source", None)),
            (KEY_SOURCE_REVISION, getattr(row, "source_revision", None)),
            (KEY_LIBRARY_NAME, getattr(row, "library_name", None)),
            (KEY_SERVED_BY, getattr(row, "served_by", None)),
        ):
            if isinstance(value, str) and value.strip():
                keys[key] = value

        # Tuning rides on the WINNING row's configJson (TASK-862) — row-level,
        # never a blend of two tiers, exactly like the selection itself.
        keys.update(self._tuning_from_config(getattr(row, "config_json", None)))
        keys.update(self._engine_connection_keys(connection_rows, tenant_id, row.provider))
        return keys

    @staticmethod
    def _metadata_keys(meta_data: Any) -> dict[str, str]:
        """What an `AiModel._metadata` blob declares, as resolver keys."""
        meta = meta_data if isinstance(meta_data, dict) else {}
        keys: dict[str, str] = {}
        deployment = meta.get("azureDeployment")
        if isinstance(deployment, str) and deployment.strip():
            keys[KEY_AZURE_DEPLOYMENT] = deployment
        for key, name in (
            (KEY_LABEL_TAXONOMY, "labelTaxonomy"),
            (KEY_POLICY, "policy"),
            (KEY_ENTAILMENT, "entailment"),
            (KEY_JUDGE, "judge"),
        ):
            value = meta.get(name)
            if isinstance(value, dict) and value:
                keys[key] = json.dumps(value)
        return keys

    @staticmethod
    async def _engine_connection_rows(session: Any, provider: str, tenant_id: str) -> list[Any]:
        """The ``AiProviderConnection`` rows for one keyless engine, both tiers.

        ENABLED *or* DISABLED, so a tenant's refusal is VISIBLE rather than
        indistinguishable from an absent row — the same reason the selection query
        above admits both.
        """
        result = await session.execute(
            select(
                AiProviderConnectionRead.tenant_id.label("connection_tenant_id"),
                AiProviderConnectionRead.base_url.label("base_url"),
                AiProviderConnectionRead.enabled.label("connection_enabled"),
                AiProviderConnectionRead.resource_status.label("connection_resource_status"),
            ).where(
                AiProviderConnectionRead.provider == provider,
                AiProviderConnectionRead.service == _LLM_SERVICE,
                AiProviderConnectionRead.tenant_id.in_([SYSTEM_TENANT_ID, tenant_id]),
                AiProviderConnectionRead.resource_status.in_(("ENABLED", "DISABLED")),
            )
        )
        return list(result.all())

    @staticmethod
    def _engine_connection_keys(rows: list[Any], tenant_id: str, provider: str) -> dict[str, str]:
        """Elect the engine endpoint from those rows — two tiers, three states.

        * the request tenant's own LIVE row wins;
        * ABSENT (no tenant row) widens to SYSTEM — the platform's engine;
        * a tenant row that is DISABLED or switched off is a VETO of the fallback
          and yields ``{}``. It must NOT widen: a tenant that refused this
          provider being served the platform's engine behind its back is the
          precise failure the three-state contract exists to stop. The judge then
          has no connection and fails closed on `text`'s own 503 — the right
          answer, because the tenant said no.

        ``{}`` for anything unusable (no row, blank endpoint) — the caller then
        simply has no fallback to offer.
        """

        def _live(row: Any) -> bool:
            return getattr(row, "connection_resource_status", None) == "ENABLED" and bool(
                getattr(row, "connection_enabled", False)
            )

        owned = [r for r in rows if getattr(r, "connection_tenant_id", None) == tenant_id]
        if tenant_id != SYSTEM_TENANT_ID and owned and not any(_live(r) for r in owned):
            logger.info("guardrail.judge.connection_vetoed", provider=provider, tenant_id=tenant_id)
            return {}

        for row in owned if any(_live(r) for r in owned) else rows:
            base_url = str(getattr(row, "base_url", None) or "").strip()
            if _live(row) and base_url:
                return {
                    KEY_PROVIDER_BASE_URL: base_url,
                    KEY_PROVIDER_CONNECTION_TENANT: str(row.connection_tenant_id),
                }
        return {}

    @staticmethod
    def _tuning_from_config(config_json: Any) -> dict[str, str]:
        """``configJson`` → the three tuning keys; anything non-numeric is ignored."""
        if not isinstance(config_json, dict):
            return {}
        tuning: dict[str, str] = {}
        for key, name in (
            (KEY_TEMPERATURE, "temperature"),
            (KEY_MAX_TOKENS, "maxTokens"),
            (KEY_TIMEOUT_S, "timeoutS"),
        ):
            value = config_json.get(name)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                tuning[key] = str(value)
        return tuning

    async def _load_availability(self, tenant_id: str) -> dict[str, str]:
        """Read ONE tenant's `TenantGuardrailPolicy` row (TASK-886).

        Returns `{}` when the tenant has no ENABLED row **or** when its row
        selects nothing — the two are the same statement ("no opinion"), and
        returning `{}` for both is what makes `resolve()` widen to SYSTEM in
        either case. That is the mechanism behind "there is no off": a row that
        disables everything cannot be distinguished from an absent one, so it
        can only ever mean "follow the platform".

        A read that FAILS raises (via `_load_and_cache`) rather than returning
        `{}`, exactly as the selection path does. The CALLER decides what an
        unavailable availability means; `core/availability.py` documents why
        that answer is the strictest set rather than a 503.
        """
        async with self._session_factory() as session:
            result = await session.execute(
                select(TenantGuardrailPolicyRead.policies).where(
                    TenantGuardrailPolicyRead.tenant_id == tenant_id,
                    TenantGuardrailPolicyRead.resource_status == "ENABLED",
                )
            )
            row = result.first()

        policies = row[0] if row is not None else None
        if not isinstance(policies, dict) or not policies:
            return {}
        from guardrail.core.availability import is_tenant_guardrail_policy_v2

        # A v2 row (TASK-1050) is always an explicit opinion — its entries live under
        # `checks` / `directions`, so the legacy "all disabled" test below would read
        # every v2 row as empty. A LEGACY row that enables nothing is still absence.
        if not is_tenant_guardrail_policy_v2(policies) and not any(
            isinstance(v, dict) and v.get("enabled") is True for v in policies.values()
        ):
            return {}
        return {KEY_AVAILABILITY: json.dumps(policies)}

    async def _load_model_by_slug(
        self, slug: str, model_scope: list[str], tenant_id: str
    ) -> dict[str, str]:
        """Read one ENABLED `AiModel` row by slug (no task-key join).

        Carries everything a routing read carries about the MODEL, so a model dry run (TASK-1161)
        tests a draft with the taxonomy, judge declaration and engine it would run with.
        """
        async with self._session_factory() as session:
            result = await session.execute(
                select(
                    AiModelRead.tenant_id.label("model_tenant_id"),
                    AiModelRead.provider,
                    AiModelRead.source_uri,
                    AiModelRead.meta_data,
                    AiModelRead.checksum,
                    AiModelRead.source,
                    AiModelRead.source_revision,
                    AiModelRead.library_name,
                    AiModelRead.served_by,
                ).where(
                    AiModelRead.slug == slug,
                    AiModelRead.tenant_id.in_(model_scope),
                    AiModelRead.resource_status == "ENABLED",
                )
            )
            rows = result.all()

            # Tenant-first, SYSTEM on absence — same order as the selection above.
            row = min(
                rows,
                key=lambda r: self._model_rank(r.model_tenant_id, tenant_id),
                default=None,
            )
            if row is None:
                return {}

            connection_rows = (
                await self._engine_connection_rows(session, row.provider, tenant_id)
                if row.provider in ENGINE_SERVED_PROVIDERS
                else []
            )

        keys: dict[str, str] = self._metadata_keys(getattr(row, "meta_data", None))
        for key, value in (
            (KEY_MODEL, row.source_uri),
            (KEY_PROVIDER, row.provider),
            (KEY_CHECKSUM, row.checksum),
            (KEY_SOURCE, row.source),
            (KEY_SOURCE_REVISION, row.source_revision),
            (KEY_LIBRARY_NAME, getattr(row, "library_name", None)),
            (KEY_SERVED_BY, getattr(row, "served_by", None)),
        ):
            if isinstance(value, str) and value.strip():
                keys[key] = value
        keys.update(self._engine_connection_keys(connection_rows, tenant_id, row.provider))
        return keys

    @staticmethod
    def _model_rank(model_tenant_id: str | None, tenant_id: str) -> int:
        """Catalog-row preference: the request tenant's own row, then SYSTEM.

        ``AiModel`` is shared-read across ``[SYSTEM, request tenant]``, and the
        tie-break used to prefer SYSTEM unconditionally — so a tenant that
        registered its own row for a slug lost to the platform's copy of it,
        which is the one thing a tenant's row cannot mean. ``None`` is the outer
        join finding nothing at all and must lose to any real row.
        """
        if model_tenant_id == tenant_id:
            return 0
        if model_tenant_id == SYSTEM_TENANT_ID:
            return 1
        return 2

    @staticmethod
    def _row_rank(row: Any, tenant_id: str) -> tuple[int, int]:
        """Preference rank for a joined row.

        First: the tenant's OWN ``AiRoutingPolicy`` row over the SYSTEM row
        (tenant-first resolution ). Second, as a tie-break
        within the winning owner: the same tenant-first order over the joined
        ``AiModel`` catalog row (``_model_rank``).
        """
        return (
            0 if row.default_tenant_id == tenant_id else 1,
            TenantConfigResolver._model_rank(row.model_tenant_id, tenant_id),
        )

    async def verify_guardrail_override(
        self,
        tenant_id: str,
        notice_id: str,
        *,
        now: datetime | None = None,
        max_age_s: int = GUARDRAIL_OVERRIDE_MAX_AGE_S,
    ) -> GuardrailOverrideVerdict:
        """Read-only check of an override's notice. NEVER raises; never cached.

        Honoured only when the ``core."GuardrailNotice"`` row with that id belongs to
        ``tenant_id``, is ``RESOLVED`` with resolution ``acknowledged``, and was raised
        within ``max_age_s``. Every other answer — including a DB outage — is a refusal
        with a reason the caller logs.

        TASK-1072 — the verdict carries the row's ``runId`` / ``nodeId`` (a superseding run
        matches its predecessor's notice by them). A gateway-derived run-scoped notice
        (``_metadata.pausedOnNoticeId``) verifies under the id its run is parked on; and that
        parked id, when not itself acknowledged, verifies through a RESOLVED + acknowledged
        derived successor of the same tenant.
        """
        candidate = (notice_id or "").strip()
        if not _NOTICE_ID_SHAPE.match(candidate):
            return GuardrailOverrideVerdict(False, "malformed_notice_id")
        columns = (
            GuardrailNoticeRead.id,
            GuardrailNoticeRead.tenant_id,
            GuardrailNoticeRead.status,
            GuardrailNoticeRead.resolution,
            GuardrailNoticeRead.dedupe_key,
            GuardrailNoticeRead.run_id,
            GuardrailNoticeRead.node_id,
            GuardrailNoticeRead.meta_data,
            GuardrailNoticeRead.created_at,
            GuardrailNoticeRead.resolved_at,
        )
        successor: Any = None
        try:
            async with self._session_factory() as session:
                result = await session.execute(
                    select(*columns).where(GuardrailNoticeRead.id == candidate)
                )
                row = result.first()
                refusal = _override_refusal(row, tenant_id, now=now, max_age_s=max_age_s)
                if refusal in ("not_resolved", "not_acknowledged"):
                    # TASK-1072 — the run is parked on THIS id, but the clinician resolved the
                    # gateway-derived run-scoped notice raised for its re-block: honour that one.
                    found = await session.execute(
                        select(*columns)
                        .where(
                            GuardrailNoticeRead.tenant_id == str(tenant_id),
                            GuardrailNoticeRead.meta_data["pausedOnNoticeId"].astext == candidate,
                            GuardrailNoticeRead.status == "RESOLVED",
                        )
                        .order_by(GuardrailNoticeRead.resolved_at.desc())
                        .limit(1)
                    )
                    successor = found.first()
        except Exception as exc:  # noqa: BLE001 — an outage refuses the override, never the request
            logger.warning("guardrail.override.lookup_failed", error_type=type(exc).__name__)
            return GuardrailOverrideVerdict(False, "db_unavailable")
        if refusal is not None:
            if (
                successor is not None
                and _paused_on(successor) == candidate
                and _override_refusal(successor, tenant_id, now=now, max_age_s=max_age_s) is None
            ):
                return _override_verdict(row, dedupe_key=str(getattr(row, "dedupe_key", "") or ""))
            return GuardrailOverrideVerdict(False, refusal)
        # A derived notice overrides the finding of the notice its run is parked on.
        return _override_verdict(
            row, dedupe_key=_paused_on(row) or str(getattr(row, "dedupe_key", "") or "")
        )

    def clear_cache(self) -> None:
        """Drop all cached entries (test/admin helper)."""
        self._cache.clear()

    def invalidate(self, *, tenant_id: str | None = None, task_key: str | None = None) -> int:
        """Drop cached entries; return how many were dropped.

        **Invalidation is the propagation path; the TTL is a bounded-staleness
        safety net** (rule 09 §Config caches). Before guardrail had no
        invalidation at all, so a platform admin tightening a safety threshold
        waited out the full TTL window on every node — with the loosest admissible
        posture still being served meanwhile.

        Scope narrows as arguments are supplied: no arguments drop everything, a
        `tenant_id` drops that tenant's entries across all task keys, and both drop
        exactly one entry. A VETO entry is dropped like any other — the veto is
        re-established by the next load, from the row that still declares it.
        """
        if tenant_id is None and task_key is None:
            dropped = len(self._cache)
            self._cache.clear()
            return dropped

        doomed = [
            key
            for key in self._cache
            # The cache key is `f"{task_key}::{tenant_id}"`; split from the RIGHT so a
            # task key containing "::" (the `slug::` pseudo-keys do) still parses.
            for cached_task, _, cached_tenant in [key.rpartition("::")]
            if (tenant_id is None or cached_tenant == tenant_id)
            and (task_key is None or cached_task == task_key)
        ]
        for key in doomed:
            self._cache.pop(key, None)
        return len(doomed)


# ---------------------------------------------------------------------------
# `guardrail:config:invalidate` (TASK-1050 OD-11, README §11.3 B)
#
# The gateway publishes on this channel after a guardrail-policy write (a platform
# policy key, a lane → model routing write, a `TenantGuardrailPolicy` write), so an
# admin who hits Save and immediately tests sees the new rule. Payload:
# `{"tenantId"?: string, "taskKeys"?: string[]}` — an absent field widens, so an
# empty payload (or one that does not parse) drops EVERYTHING: dropping too much
# costs one re-read, dropping too little serves a stale safety rule. The TTL stays
# the bounded-staleness backstop. A SYSTEM-tier write names the SYSTEM tenant: every
# tenant that widens to SYSTEM reads the SYSTEM entry on its own, so dropping that
# entry is enough.
# ---------------------------------------------------------------------------

GUARDRAIL_CONFIG_INVALIDATION_CHANNEL = "guardrail:config:invalidate"


def parse_guardrail_config_invalidation(
    payload: str | bytes | None,
) -> tuple[str | None, tuple[str, ...] | None]:
    """`(tenant_id, task_keys)` one message narrows to; `None` = every value."""
    if isinstance(payload, (bytes, bytearray)):
        payload = payload.decode("utf-8", errors="replace")
    text = str(payload or "").strip()
    if not text:
        return None, None
    try:
        body = json.loads(text)
    except ValueError:
        return None, None
    if not isinstance(body, dict):
        return None, None
    tenant = body.get("tenantId")
    tenant_id = tenant.strip() if isinstance(tenant, str) and tenant.strip() else None
    raw_keys = body.get("taskKeys")
    task_keys: tuple[str, ...] | None = None
    if isinstance(raw_keys, list):
        named = tuple(k.strip() for k in raw_keys if isinstance(k, str) and k.strip())
        task_keys = named or None
    return tenant_id, task_keys


def apply_guardrail_config_invalidation(resolver: Any, payload: str | bytes | None) -> int:
    """Drop the cache entries one message names; returns how many were dropped."""
    tenant_id, task_keys = parse_guardrail_config_invalidation(payload)
    if task_keys is None:
        return int(resolver.invalidate(tenant_id=tenant_id))
    return sum(int(resolver.invalidate(tenant_id=tenant_id, task_key=key)) for key in task_keys)


async def guardrail_config_invalidation_listener(redis: Any, resolver: Any) -> None:
    """Subscribe to :data:`GUARDRAIL_CONFIG_INVALIDATION_CHANNEL` for the process lifetime.

    Never fails the service: a Redis outage degrades propagation back to the TTL.
    """
    if resolver is None or redis is None:
        return
    try:
        pubsub = redis.pubsub()
        await pubsub.subscribe(GUARDRAIL_CONFIG_INVALIDATION_CHANNEL)
    except Exception as exc:  # noqa: BLE001 — propagation degrades to the TTL
        logger.warning("guardrail.policy_invalidation.unavailable", error=str(exc))
        return
    try:
        async for message in pubsub.listen():
            if not isinstance(message, dict) or message.get("type") != "message":
                continue
            raw = message.get("data")
            dropped = apply_guardrail_config_invalidation(resolver, raw)
            record_config_cache_event("invalidated")
            tenant_id, task_keys = parse_guardrail_config_invalidation(raw)
            logger.info(
                "guardrail.policy_invalidated",
                tenant_id=tenant_id,
                task_keys=list(task_keys) if task_keys else None,
                dropped=dropped,
            )
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("guardrail.policy_invalidation.stopped", error=str(exc))
    finally:
        # Bounded: a close that cannot complete (a connection torn down mid-listen)
        # must never wedge shutdown.
        try:
            await asyncio.wait_for(pubsub.aclose(), timeout=2.0)
        except BaseException:  # noqa: BLE001
            pass


def build_judge_client(
    settings: Settings,
    tenant_cfg: GuardrailTenantConfig,
    http_client: Any,
    tenant_id: str,
    provider_overrides: dict[str, Any] | None = None,
    breaker: Any = None,
    judge_timeout_s: float | None = None,
) -> Any:
    """Build the delegated guardian for a resolved per-tenant selection.

    Guardrail hosts no engine : this returns a
    :class:`~guardrail.services.external_text_client.TextJudgeClient` pointed at
    ``apps/text``'s isolated judge lane. The DB supplies the provider/model pair
    — the ONLY selection input — and the winning row's ``configJson`` supplies
    optional tuning; absent tuning leaves the policy defaults in force.

    ``base_url`` and ``api_key`` are deliberately absent from the argument list.
    The endpoint is `text`'s (bootstrap transport) and the tenant's credential
    travels only as an opaque ``provider_overrides`` blob.

    What the connection map ends up carrying — the injected blob, or the engine
    endpoint this resolver read for a keyless provider — is `_judge_connection`'s
    decision, stated there. A CREDENTIAL is still never resolved here: guardrail
    reads `AiProviderConnection.baseUrl` and nothing else off that row.

    Three values that used to be `JudgePolicy` literals are resolved here instead
    (TASK-878). Precedence is UNCHANGED — the winning row's `configJson` tuning
    still wins where it carries one; what moved is what it falls back TO:

    * ``temperature`` / ``max_tokens`` ← this row's ``_metadata.policy``
      (``judgeTemperature`` / ``judgeMaxTokens``), fail-CLOSED, so an unseeded
      row raises `GuardrailUndeterminedError` and the route answers 503 rather
      than judging at a temperature nobody chose;
    * ``timeout_s`` ← the platform ``guardrail.judge.timeoutSeconds``, passed in
      by the caller (which owns the async control-plane read). ``None`` keeps the
      declared default, so a caller with no control plane still builds a client.
    """
    from guardrail.core.effective_config import DEFAULT_JUDGE_TIMEOUT_S
    from guardrail.core.policy import GuardrailPolicy
    from guardrail.services.external_text_client import TextJudgeClient

    # POLICY, resolved through the same two-tier cascade as the selection above
    # (/A-5). `require_criteria` is fail-CLOSED: an unseeded criteria
    # string raises `GuardrailUndeterminedError`, which the route maps to 503.
    policy = GuardrailPolicy.from_blob(
        tenant_cfg.policy, source_tenant_id=tenant_cfg.source_tenant_id
    )

    provider = (tenant_cfg.provider or "").strip()
    model = tenant_cfg.model or ""
    # Azure addresses the model by DEPLOYMENT name on the gateway, so it wins
    # over a generic model name when the row carries one.
    if provider.lower() == "azure" and tenant_cfg.azure_deployment:
        model = tenant_cfg.azure_deployment

    return TextJudgeClient(
        base_url=settings.text_url,
        http_client=http_client,
        service_token=settings.peer_service_token(settings.service_token),
        provider=provider,
        model=model,
        tenant_id=tenant_id,
        criteria=policy.require_criteria("medicalValidationCriteria"),
        policy=settings.judge,
        min_confidence=policy.judge_min_confidence,
        temperature=(
            policy.judge_temperature if tenant_cfg.temperature is None else tenant_cfg.temperature
        ),
        max_tokens=(
            policy.judge_max_tokens if tenant_cfg.max_tokens is None else tenant_cfg.max_tokens
        ),
        timeout_s=(
            float(tenant_cfg.timeout_s)
            if tenant_cfg.timeout_s is not None
            else (DEFAULT_JUDGE_TIMEOUT_S if judge_timeout_s is None else judge_timeout_s)
        ),
        provider_overrides=_judge_connection(provider, provider_overrides, tenant_cfg),
        breaker=breaker,
        # TASK-1047 OD-5: optional HERE (only the `regions` path reads it, and that
        # path fails closed without it), never defaulted.
        window_criteria=(
            policy.blob.get("medicalWindowScopeCriteria")
            if isinstance(policy.blob.get("medicalWindowScopeCriteria"), str)
            else None
        ),
        # TASK-1131 AC-8: the same posture, for scope `prompt`.
        prompt_window_criteria=(
            policy.blob.get("medicalPromptScopeCriteria")
            if isinstance(policy.blob.get("medicalPromptScopeCriteria"), str)
            else None
        ),
    )


def _judge_connection(
    provider: str,
    injected: dict[str, Any] | None,
    tenant_cfg: GuardrailTenantConfig,
) -> dict[str, Any] | None:
    """The connection map the judge call carries — injected, else resolved.

    ``apps/text`` holds no endpoint and no credential of its own, so a judge call
    with no entry for its own provider is a 503 there and a 502 at the gateway.
    Two ways one arrives, in strict order:

    1. **INJECTED.** The caller forwarded what the gateway resolved for it. It
       WINS, always, and is never merged into or second-guessed: the gateway
       already ran the tenant → SYSTEM cascade with access to the credential, and
       a value from that resolution beats anything read here.
    2. **RESOLVED (TASK-890).** The gateway forwards only the entry for the
       provider the GENERATION selected, so a tenant generating on Azure while the
       judge runs on the platform's LM Studio arrives with an entry that names
       another provider — present, and useless to the judge. For an
       ENGINE-SERVED provider the endpoint alone is a complete connection, and
       `_load_engine_connection` resolved it through the same two tiers.

    A CLOUD provider gets nothing here, by construction. Its connection is a
    credential, guardrail cannot decrypt one, and a base_url without a key would
    only convert a clear "no connection" into a confusing "no key". Fail closed.

    ``funding`` is DERIVED from the tier that supplied the endpoint, never
    stamped: `09-infrastructure-devops.md` §"Tenant-first resolution & BYO" —
    a call site that stamps it mis-bills silently.
    """
    if injected and provider in injected:
        return injected
    base_url = (tenant_cfg.provider_base_url or "").strip()
    if not provider or provider not in ENGINE_SERVED_PROVIDERS or not base_url:
        return injected
    fallback: dict[str, Any] = dict(injected or {})
    fallback[provider] = {
        "base_url": base_url,
        "funding": (
            "platform" if tenant_cfg.provider_connection_tenant_id == SYSTEM_TENANT_ID else "tenant"
        ),
    }
    return fallback
