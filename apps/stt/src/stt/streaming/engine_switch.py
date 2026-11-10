"""Per-session STT engine-switch controller.

Owns the engine transitions for a single streaming session: classification of
per-utterance inference failures, the consecutive-failure threshold, the auto/
manual triggers, and the observable ``provider_switched`` publication +
Prometheus counter.

Two transition policies live here and are deliberately asymmetric:

* **Automatic, failure-driven** (``record_failure``) is ONE-WAY
  ``primary → fallback``. A failing engine is never auto-selected again for the
  life of the session.
* **Manual, user-initiated** (``switch_manual``) is BIDIRECTIONAL — a clinician
  may switch to the fallback AND back to the primary — subject to a short
  cooldown that debounces rapid double-taps. It ignores the auto-switch toggle
  (an explicit user choice).

The class carries NO Redis/model-cache imports: the manager injects callables
(build the primary ASR callable, build the fallback ASR callable, swap the
reference the inference loop reads, publish the switch status), so the
transition logic is unit-testable in isolation with fakes. Selection is
FAIL-CLOSED — an engine that cannot be built raises rather than silently
substituting an engine the tenant did not configure; the session stays on the
currently-active engine.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from typing import Any

import structlog

from stt.core.exceptions import (
    CloudASRAuthError,
    CloudASRQuotaError,
    CloudASRTranscriptionError,
    ModelError,
)
from stt.core.metrics import STT_PROVIDER_SWITCH_TOTAL

logger = structlog.get_logger(__name__)

# Failures that mandate an IMMEDIATE switch — retrying the same engine is
# pointless (a bad/absent key or an exhausted quota will not fix itself within
# the session).
_IMMEDIATE_SWITCH_ERRORS = (CloudASRAuthError, CloudASRQuotaError)
# Failures that switch only after a RUN of consecutive failures — a single
# transient blip should not abandon the primary engine.
_THRESHOLD_SWITCH_ERRORS = (CloudASRTranscriptionError, ModelError)

# The union of both, PUBLIC because the inference worker must let exactly these
# propagate for ``record_failure`` below to ever see them. Its
# broad ``except Exception`` used to convert every ASR failure into an empty
# transcript, so auto-fallback was deaf to the failure class it exists for.
# Keep this the single source of truth: a class added to one tuple above and
# duplicated into ``inference.py`` by hand is how that break returns.
SWITCHABLE_ASR_ERRORS = _IMMEDIATE_SWITCH_ERRORS + _THRESHOLD_SWITCH_ERRORS

# Trigger reasons, published on the ``provider_switched`` status result.
REASON_AUTO = "auto"
REASON_USER = "user"

# Engine identifiers.
_PRIMARY = "primary"
_FALLBACK = "fallback"

# Default debounce between two consecutive user-initiated switches (seconds).
_DEFAULT_MANUAL_SWITCH_COOLDOWN_S = 1.5

# TASK-1169 — the chain ran out and the platform default was not in it, because the
# tenant's "Follow platform defaults" switch is off for this task (the gateway sets
# `platform_defaults_off` on the session create only then). One stable code on every
# HTTP body and stream entry, one fixed PHI-free sentence, one log reason.
PLATFORM_DEFAULTS_OFF_CODE = "PLATFORM_DEFAULTS_OFF"
PLATFORM_DEFAULTS_OFF_MESSAGE = (
    "No model could serve this request and platform defaults are off for this task, "
    "so the platform default was not tried."
)
PLATFORM_DEFAULTS_OFF_REASON = "platform-defaults-off"
STT_TASK_KEY = "stt.transcribe"


class PlatformDefaultsOffError(RuntimeError):
    """TASK-1169 AC-17 — session create ran out of engines on a flagged session.

    Raised by ``SessionManager.create_session`` (chained ``from`` the engine's own
    failure) and mapped by the create route to 503 ``{code, message}``.
    """

    code = PLATFORM_DEFAULTS_OFF_CODE

    def __init__(self) -> None:
        super().__init__(PLATFORM_DEFAULTS_OFF_MESSAGE)


class EngineSwitchController:
    """Per-session engine switch: one-way auto, bidirectional manual."""

    def __init__(
        self,
        *,
        session_id: str,
        tenant_id: str | None,
        primary_pipeline_id: str,
        fallback_pipeline_id: str | None,
        build_fallback: Callable[[], Awaitable[Any]],
        # The swap carries the TARGET pipeline id alongside whatever the builder
        # returned, so the inference worker's per-utterance provenance stamp is
        # updated in the same function body as the engine it names.
        #
        # TASK-985 M-34 — what a builder returns is OPAQUE here, and that is
        # load-bearing rather than lazy typing. The manager's builders now
        # return a whole engine BINDING (callable + that engine's prompt,
        # decode window, lexicon, punctuation config, language pin and
        # front-end geometry) because a switch that moves only the callable
        # leaves the session decoding on one engine with another engine's
        # parameters. This controller owns WHEN to switch; it must not acquire
        # opinions about what an engine consists of.
        apply_callable: Callable[[Any, str | None], None],
        publish_switch: Callable[[str, str, str, str, int | None], Awaitable[None]],
        build_primary: Callable[[], Awaitable[Any]] | None = None,
        auto_switch_enabled: bool = True,
        consecutive_failure_threshold: int = 2,
        manual_switch_cooldown_s: float = _DEFAULT_MANUAL_SWITCH_COOLDOWN_S,
        clock: Callable[[], float] = time.monotonic,
        # TASK-1150 A-3 — told about every failed window, whatever is decided about it below.
        on_window_failure: Callable[[BaseException], None] | None = None,
        # TASK-1169 AC-19 — the gateway resolved this session with the platform
        # default left out of the chain. When a failure that would have armed the
        # auto switch finds nothing left to switch to, `on_platform_defaults_off` is
        # awaited ONCE for the session (the manager publishes the coded error entry).
        platform_defaults_off: bool = False,
        on_platform_defaults_off: Callable[[], Awaitable[None]] | None = None,
        # TASK-1171 AC-14 — a session recovered after a crash that had ALREADY
        # reported starts with the report claimed (once per session, OD-5).
        platform_defaults_off_reported: bool = False,
    ) -> None:
        self._on_window_failure = on_window_failure
        self._platform_defaults_off = bool(platform_defaults_off)
        self._on_platform_defaults_off = on_platform_defaults_off
        self._platform_defaults_off_reported = bool(platform_defaults_off_reported)
        self._session_id = session_id
        self._tenant_id = tenant_id
        self._primary_pipeline_id = primary_pipeline_id
        self._fallback_pipeline_id = fallback_pipeline_id
        self._build_fallback = build_fallback
        self._build_primary = build_primary
        self._apply_callable = apply_callable
        self._publish_switch = publish_switch
        self._auto_switch_enabled = auto_switch_enabled
        self._threshold = max(1, int(consecutive_failure_threshold))
        self._manual_cooldown_s = max(0.0, float(manual_switch_cooldown_s))
        self._clock = clock
        self._consecutive_failures = 0
        self._active = _PRIMARY
        # False once the session opened directly on the fallback because the
        # primary ASR never loaded at create — a switch BACK to primary is then
        # impossible (there is no primary engine to build).
        self._primary_available = True
        self._last_manual_switch_at: float | None = None
        # Serializes the transition so a manual switch racing an auto switch
        # cannot both run the swap.
        self._lock = asyncio.Lock()

    @property
    def active_engine(self) -> str:
        """``'primary'`` or ``'fallback'``."""
        return self._active

    @property
    def switched(self) -> bool:
        """True while the fallback engine is the live one."""
        return self._active == _FALLBACK

    @property
    def has_fallback(self) -> bool:
        return bool(self._fallback_pipeline_id)

    @property
    def can_switch_to_primary(self) -> bool:
        """True when a user switch back to the primary engine is possible: the
        primary loaded at create AND a primary builder is wired."""
        return self._primary_available and self._build_primary is not None

    @staticmethod
    def _classify(exc: BaseException) -> str:
        """Bucket a per-utterance failure: ``immediate``/``threshold``/``ignore``."""
        if isinstance(exc, _IMMEDIATE_SWITCH_ERRORS):
            return "immediate"
        if isinstance(exc, _THRESHOLD_SWITCH_ERRORS):
            return "threshold"
        return "ignore"

    def record_success(self) -> None:
        """A clean utterance resets the consecutive-failure run."""
        self._consecutive_failures = 0

    async def record_failure(
        self, exc: BaseException, *, utterance_index: int | None = None
    ) -> bool:
        """Register a failed utterance; return True if it triggered a switch.

        AUTO path — strictly one-way ``primary → fallback``. No-ops (returns
        False) when auto-switch is disabled, no fallback is configured, or the
        session is already on the fallback (a failing engine is never
        auto-selected again).
        """
        if self._on_window_failure is not None:
            self._on_window_failure(exc)
        if not self._auto_switch_enabled:
            return False
        if self.switched or not self.has_fallback:
            await self._note_nothing_left(exc)
            return False
        kind = self._classify(exc)
        if kind == "immediate":
            return await self._auto_switch(utterance_index)
        if kind == "threshold":
            self._consecutive_failures += 1
            if self._consecutive_failures >= self._threshold:
                return await self._auto_switch(utterance_index)
        return False

    async def _auto_switch(self, utterance_index: int | None) -> bool:
        """The ARMED auto switch. TASK-1171 AC-15 — a fallback that fails to BUILD
        leaves nothing to switch to: a flagged session reports PLATFORM_DEFAULTS_OFF
        once, then the build error is re-raised unchanged (callers keep their log;
        the session stays on the primary and a later armed failure retries)."""
        try:
            return await self._switch_to(_FALLBACK, REASON_AUTO, utterance_index)
        except Exception:
            if self._claim(nothing_left_required=False):
                await self._report_platform_defaults_off()
            raise

    @property
    def platform_defaults_off_reported(self) -> bool:
        """True once this session has reported PLATFORM_DEFAULTS_OFF."""
        return self._platform_defaults_off_reported

    def claim_platform_defaults_off(self) -> bool:
        """Claim the session's one PLATFORM_DEFAULTS_OFF report; True iff it is yours.

        True only for a flagged session with auto-switch on and nothing left to
        switch to, the first time. Publishes nothing: the caller owns the entry
        (the duplex path adds the code to the error entry it already publishes).
        """
        return self._claim(nothing_left_required=True)

    def _claim(self, *, nothing_left_required: bool) -> bool:
        """The claim itself. ``nothing_left_required=False`` only for an armed auto
        switch whose fallback failed to build (TASK-1171 AC-15): a fallback is
        configured, but nothing is left to switch to."""
        if (
            not self._platform_defaults_off
            or not self._auto_switch_enabled
            or self._platform_defaults_off_reported
            or (nothing_left_required and not (self.switched or not self.has_fallback))
        ):
            return False
        self._platform_defaults_off_reported = True
        logger.warning(
            "stt.platform_defaults_off",
            session_id=self._session_id,
            tenant_id=self._tenant_id,
            task_key=STT_TASK_KEY,
            reason=PLATFORM_DEFAULTS_OFF_REASON,
            active=self._active,
        )
        return True

    async def _note_nothing_left(self, exc: BaseException) -> None:
        """A failure with nothing left to switch to. Flagged sessions only: arm the
        report by the switch rule (immediate class at once, threshold class after N
        in a row) and report it once. Unflagged sessions keep today's no-op."""
        if not self._platform_defaults_off or self._platform_defaults_off_reported:
            return
        kind = self._classify(exc)
        if kind == "threshold":
            self._consecutive_failures += 1
            if self._consecutive_failures < self._threshold:
                return
        elif kind != "immediate":
            return
        if not self.claim_platform_defaults_off():
            return
        await self._report_platform_defaults_off()

    async def _report_platform_defaults_off(self) -> None:
        """Await the manager's report callback; a failing report never breaks the
        failure path it rides on."""
        if self._on_platform_defaults_off is None:
            return
        try:
            await self._on_platform_defaults_off()
        except Exception as report_exc:  # noqa: BLE001 — never break the failure path
            logger.warning(
                "stt.platform_defaults_off_report_failed",
                session_id=self._session_id,
                error_type=type(report_exc).__name__,
            )

    async def switch_manual(
        self, target: str = _FALLBACK, *, utterance_index: int | None = None
    ) -> bool:
        """User-initiated switch. Bidirectional; ignores the
        auto-switch toggle (a manual request is an explicit user choice).

        ``target`` defaults to ``'fallback'`` for native-path back-compat.

        A manual switch arriving within ``manual_switch_cooldown_s`` of the
        previous SUCCESSFUL manual switch is rejected (returns False, does not
        raise) to debounce rapid double-taps. Returns False (no raise) when the
        target is unreachable — already active, no fallback configured, or the
        primary never loaded.
        """
        now = self._clock()
        if (
            self._last_manual_switch_at is not None
            and (now - self._last_manual_switch_at) < self._manual_cooldown_s
        ):
            logger.info(
                "stt.provider_switch_cooldown",
                session_id=self._session_id,
                target=target,
                since_last_s=round(now - self._last_manual_switch_at, 3),
            )
            return False
        switched = await self._switch_to(target, REASON_USER, utterance_index)
        if switched:
            self._last_manual_switch_at = now
        return switched

    async def note_switched_at_create(self, *, utterance_index: int | None = None) -> None:
        """Record a create-time switch: the session opened directly on the
        fallback because the primary ASR load failed at ``create_session``. The
        fallback callable is already installed by the manager, so this only flips
        state and emits the observable event + metric (reason ``auto``). The
        primary is marked unavailable — there is nothing to switch back to."""
        async with self._lock:
            if self.switched:
                return
            self._primary_available = False
            self._active = _FALLBACK
            self._consecutive_failures = 0
            await self._emit_switch(_FALLBACK, REASON_AUTO, utterance_index)

    async def note_started_on_fallback(self) -> None:
        """Record a user-selected start-on-fallback: the session
        opened directly on the fallback because the caller asked for it
        (``start_on='fallback'``), NOT because the primary failed to load.

        Unlike :meth:`note_switched_at_create`, the primary stays available
        (``_primary_available`` remains ``True``) so — given a wired
        ``build_primary`` — ``can_switch_to_primary`` is ``True`` and a later
        switch-back to the primary works.

        It emits NO ``provider_switched`` event: there is no transition to
        announce (the session started here), and the client already reflects
        ``isFallback`` from the start option. So no ``_emit_switch`` call."""
        async with self._lock:
            if self.switched:
                return
            self._active = _FALLBACK
            self._consecutive_failures = 0

    async def _switch_to(self, target: str, reason: str, utterance_index: int | None) -> bool:
        """Directional swap. Returns True iff the live engine changed."""
        async with self._lock:
            if target == self._active:
                return False  # already on the requested engine
            target_pipeline_id: str | None
            if target == _FALLBACK:
                if not self.has_fallback:
                    return False
                # Selection is fail-closed: propagate a build failure rather than
                # pretend a switch happened. The session stays on the primary.
                new_binding = await self._build_fallback()
                target_pipeline_id = self._fallback_pipeline_id
            elif target == _PRIMARY:
                if not self.can_switch_to_primary:
                    return False
                assert self._build_primary is not None  # narrowed by can_switch_to_primary
                new_binding = await self._build_primary()
                target_pipeline_id = self._primary_pipeline_id
            else:
                return False
            self._apply_callable(new_binding, target_pipeline_id)
            self._active = target
            self._consecutive_failures = 0
            await self._emit_switch(target, reason, utterance_index)
            return True

    async def _emit_switch(self, active: str, reason: str, utterance_index: int | None) -> None:
        # from/to follow the direction of travel: to the fallback we go
        # primary→fallback; back to the primary we go fallback→primary.
        if active == _FALLBACK:
            from_pipeline = self._primary_pipeline_id
            to_pipeline = self._fallback_pipeline_id or ""
        else:
            from_pipeline = self._fallback_pipeline_id or ""
            to_pipeline = self._primary_pipeline_id
        try:
            STT_PROVIDER_SWITCH_TOTAL.labels(
                **{
                    "tenant": self._tenant_id or "unknown",
                    "from": from_pipeline,
                    "to": to_pipeline,
                    "reason": reason,
                }
            ).inc()
        except Exception:  # noqa: BLE001 — metrics must never break the swap
            pass
        await self._publish_switch(
            from_pipeline,
            to_pipeline,
            reason,
            active,
            utterance_index,
        )
        logger.info(
            "stt.provider_switched",
            session_id=self._session_id,
            from_pipeline=from_pipeline,
            to_pipeline=to_pipeline,
            reason=reason,
            active=active,
            utterance_index=utterance_index,
        )
