"""TASK-1108 — ``VaultTransitEnvelopeCodec``: every Temporal payload encrypted at rest.

Pins, against an in-memory transit with real key-wrapping semantics (``_fake_transit``):

* round trip for every payload kind the harness writes (pydantic models, dicts, str, bytes,
  ``None``, failure details);
* ciphertext carries no plaintext — a known clinical phrase is absent from the bytes;
* tampering fails closed: a flipped bit, a different AAD, a different key id;
* legacy plaintext payloads pass through, and a pre-codec history still replays;
* Vault down ⇒ encode raises (no plaintext fallback) and decode of a foreign DEK raises;
* DEK rotation by TTL and by count, single-flight under concurrency, old payloads still decode;
* a real workflow run under the codec leaves only ciphertext in its history.
"""

from __future__ import annotations

import asyncio
import base64
import dataclasses
import json
import os
import uuid
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import BaseModel
from temporalio.api.common.v1 import Payload
from temporalio.api.failure.v1 import Failure
from temporalio.client import WorkflowHistory
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.converter import DataConverter
from temporalio.exceptions import ApplicationError
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Replayer, Worker

from harness.temporal.activities import ping_activity
from harness.temporal.payload_codec import (
    ENCODING_ENCRYPTED,
    METADATA_ENCRYPTION_KEY_ID,
    METADATA_ENCRYPTION_VERSION,
    PayloadEncryptionError,
    VaultTransitEnvelopeCodec,
)
from harness.temporal.workflows import HarnessDocWorkflow, HarnessPingWorkflow
from harness.tests.unit.temporal._fake_transit import FakeTransit

PHRASE = "patient reports crushing substernal chest pain radiating to the left arm"
_FIXTURES = Path(__file__).parent / "fixtures"


class _Note(BaseModel):
    consultation_id: str
    text: str
    sections: dict[str, str]


class _Clock:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


def _codec(transit: FakeTransit | None = None, **kw: object) -> VaultTransitEnvelopeCodec:
    return VaultTransitEnvelopeCodec(transit or FakeTransit(), key_name="hope-temporal", **kw)  # type: ignore[arg-type]


def _converter(codec: VaultTransitEnvelopeCodec) -> DataConverter:
    return dataclasses.replace(pydantic_data_converter, payload_codec=codec)


# ── round trip ────────────────────────────────────────────────────────────────


class TestRoundTrip:
    @pytest.mark.asyncio
    async def test_every_payload_kind_round_trips(self) -> None:
        dc = _converter(_codec())
        note = _Note(consultation_id="c-1", text=PHRASE, sections={"hpi": PHRASE})
        values = [note, {"transcript": PHRASE, "n": 3}, PHRASE, PHRASE.encode(), None, [1, 2]]
        payloads = await dc.encode(values)
        decoded = await dc.decode(payloads, [_Note, dict, str, bytes, type(None), list])
        assert decoded == values

    @pytest.mark.asyncio
    async def test_encoded_payload_shape(self) -> None:
        codec = _codec()
        [enc] = await codec.encode(await pydantic_data_converter.encode([PHRASE]))
        assert enc.metadata["encoding"] == ENCODING_ENCRYPTED == b"binary/encrypted"
        assert enc.metadata[METADATA_ENCRYPTION_VERSION] == b"1"
        assert enc.metadata[METADATA_ENCRYPTION_KEY_ID].startswith(b"vault:v1:")
        # nonce (12) + GCM tag (16) at least
        assert len(enc.data) > 28
        assert set(enc.metadata) == {
            "encoding",
            METADATA_ENCRYPTION_KEY_ID,
            METADATA_ENCRYPTION_VERSION,
        }

    @pytest.mark.asyncio
    async def test_inner_metadata_survives(self) -> None:
        codec = _codec()
        original = Payload(metadata={"encoding": b"json/plain", "x-custom": b"v"}, data=b'"a"')
        [enc] = await codec.encode([original])
        [dec] = await codec.decode([enc])
        assert dec == original

    @pytest.mark.asyncio
    async def test_failure_details_are_encrypted_and_round_trip(self) -> None:
        dc = _converter(_codec())
        failure = Failure()
        await dc.encode_failure(ApplicationError("boom", {"note": PHRASE}, type="X"), failure)
        details = failure.application_failure_info.details.payloads
        assert details and all(p.metadata["encoding"] == b"binary/encrypted" for p in details)
        assert PHRASE.encode() not in failure.SerializeToString()
        err = await dc.decode_failure(failure)
        assert isinstance(err, ApplicationError)
        assert err.details[0] == {"note": PHRASE}

    @pytest.mark.asyncio
    async def test_ciphertext_contains_no_plaintext(self) -> None:
        codec = _codec()
        plain = await pydantic_data_converter.encode(
            [_Note(consultation_id="c", text=PHRASE, sections={})]
        )
        [enc] = await codec.encode(plain)
        blob = enc.SerializeToString()
        assert PHRASE.encode() not in blob
        assert b"substernal" not in blob
        assert b"json/plain" not in blob  # the inner metadata is encrypted too

    @pytest.mark.asyncio
    async def test_same_plaintext_encrypts_differently(self) -> None:
        codec = _codec()
        plain = await pydantic_data_converter.encode([PHRASE, PHRASE])
        a, b = await codec.encode(plain)
        assert a.data != b.data  # random nonce per payload


# ── tamper ────────────────────────────────────────────────────────────────────


class TestTamper:
    @pytest.mark.asyncio
    async def test_bit_flip_fails(self) -> None:
        codec = _codec()
        [enc] = await codec.encode(await pydantic_data_converter.encode([PHRASE]))
        data = bytearray(enc.data)
        data[-5] ^= 0x01
        enc.data = bytes(data)
        with pytest.raises(PayloadEncryptionError):
            await codec.decode([enc])

    @pytest.mark.asyncio
    async def test_wrong_aad_fails(self) -> None:
        transit = FakeTransit()
        codec = _codec(transit)
        [enc] = await codec.encode(await pydantic_data_converter.encode([PHRASE]))
        wrapped = enc.metadata[METADATA_ENCRYPTION_KEY_ID].decode()
        dek = await transit.decrypt_datakey("hope-temporal", wrapped)
        nonce = os.urandom(12)
        inner = (await pydantic_data_converter.encode([PHRASE]))[0].SerializeToString()
        forged = Payload(
            metadata=dict(enc.metadata),
            data=nonce + AESGCM(dek).encrypt(nonce, inner, b"some-other-aad"),
        )
        with pytest.raises(PayloadEncryptionError):
            await codec.decode([forged])

    @pytest.mark.asyncio
    async def test_wrong_key_id_fails(self) -> None:
        codec = _codec(dek_max_payloads=1)
        a, b = await codec.encode(await pydantic_data_converter.encode([PHRASE, "other"]))
        assert a.metadata[METADATA_ENCRYPTION_KEY_ID] != b.metadata[METADATA_ENCRYPTION_KEY_ID]
        a.metadata[METADATA_ENCRYPTION_KEY_ID] = b.metadata[METADATA_ENCRYPTION_KEY_ID]
        with pytest.raises(PayloadEncryptionError):
            await codec.decode([a])

    @pytest.mark.asyncio
    async def test_garbage_key_id_fails(self) -> None:
        codec = _codec()
        [enc] = await codec.encode(await pydantic_data_converter.encode([PHRASE]))
        enc.metadata[METADATA_ENCRYPTION_KEY_ID] = b"vault:v1:" + base64.b64encode(b"x" * 60)
        with pytest.raises(PayloadEncryptionError):
            await codec.decode([enc])

    @pytest.mark.asyncio
    async def test_truncated_data_fails(self) -> None:
        codec = _codec()
        [enc] = await codec.encode(await pydantic_data_converter.encode([PHRASE]))
        enc.data = enc.data[:10]
        with pytest.raises(PayloadEncryptionError):
            await codec.decode([enc])

    @pytest.mark.asyncio
    async def test_unknown_version_on_an_encrypted_payload_raises(self) -> None:
        codec = _codec()
        [enc] = await codec.encode(await pydantic_data_converter.encode([PHRASE]))
        enc.metadata[METADATA_ENCRYPTION_VERSION] = b"2"
        with pytest.raises(PayloadEncryptionError, match="version"):
            await codec.decode([enc])


# ── legacy ────────────────────────────────────────────────────────────────────


class TestLegacy:
    @pytest.mark.asyncio
    async def test_plaintext_payloads_pass_through_unchanged(self) -> None:
        transit = FakeTransit()
        codec = _codec(transit)
        plain = await pydantic_data_converter.encode([{"a": PHRASE}, None, b"raw"])
        decoded = await codec.decode(plain)
        assert decoded == plain
        assert transit.decrypt_calls == 0 and transit.generate_calls == 0

    @pytest.mark.asyncio
    async def test_mixed_batch_decodes(self) -> None:
        codec = _codec()
        plain = await pydantic_data_converter.encode(["legacy"])
        [enc] = await codec.encode(await pydantic_data_converter.encode(["new"]))
        decoded = await _converter(codec).decode([plain[0], enc], [str, str])
        assert decoded == ["legacy", "new"]

    @pytest.mark.asyncio
    async def test_pre_codec_history_replays_with_codec_on(self) -> None:
        replayer = Replayer(workflows=[HarnessDocWorkflow], data_converter=_converter(_codec()))
        history = WorkflowHistory.from_json(
            "doc_workflow_post_task553_assemble_reuse_history",
            (_FIXTURES / "doc_workflow_post_task553_assemble_reuse_history.json").read_text(),
        )
        await replayer.replay_workflow(history)


# ── vault down ────────────────────────────────────────────────────────────────


class TestVaultDown:
    @pytest.mark.asyncio
    async def test_encode_raises_never_plaintext(self) -> None:
        transit = FakeTransit()
        transit.down = True
        codec = _codec(transit)
        with pytest.raises(PayloadEncryptionError):
            await codec.encode(await pydantic_data_converter.encode([PHRASE]))

    @pytest.mark.asyncio
    async def test_decode_of_a_foreign_dek_raises(self) -> None:
        transit = FakeTransit()
        [enc] = await _codec(transit).encode(await pydantic_data_converter.encode([PHRASE]))
        transit.down = True
        with pytest.raises(PayloadEncryptionError):
            await _codec(transit).decode([enc])  # a fresh process: nothing cached

    @pytest.mark.asyncio
    async def test_error_message_carries_no_plaintext_key(self) -> None:
        transit = FakeTransit()
        transit.down = True
        with pytest.raises(PayloadEncryptionError) as info:
            await _codec(transit).encode(await pydantic_data_converter.encode([PHRASE]))
        assert PHRASE not in str(info.value)


# ── DEK lifecycle ─────────────────────────────────────────────────────────────


class TestDekRotation:
    @pytest.mark.asyncio
    async def test_defaults_match_owner_decision(self) -> None:
        codec = _codec()
        assert codec.dek_ttl_seconds == 900
        assert codec.dek_max_payloads == 10_000
        assert codec.unwrap_cache_size == 1_000

    @pytest.mark.asyncio
    async def test_rotation_by_count(self) -> None:
        transit = FakeTransit()
        codec = _codec(transit, dek_max_payloads=3)
        encoded = [
            (await codec.encode(await pydantic_data_converter.encode([f"v{i}"])))[0]
            for i in range(7)
        ]
        ids = [p.metadata[METADATA_ENCRYPTION_KEY_ID] for p in encoded]
        assert len(set(ids)) == 3
        assert ids[0] == ids[1] == ids[2] != ids[3]
        assert transit.generate_calls == 3
        fresh = _codec(transit)
        assert await _converter(fresh).decode(encoded, [str] * 7) == [f"v{i}" for i in range(7)]

    @pytest.mark.asyncio
    async def test_rotation_by_ttl_and_old_payloads_still_decode(self) -> None:
        clock = _Clock()
        transit = FakeTransit()
        codec = _codec(transit, dek_ttl_seconds=900, clock=clock)
        [a] = await codec.encode(await pydantic_data_converter.encode(["a"]))
        clock.now += 899
        [b] = await codec.encode(await pydantic_data_converter.encode(["b"]))
        clock.now += 2
        [c] = await codec.encode(await pydantic_data_converter.encode(["c"]))
        assert a.metadata[METADATA_ENCRYPTION_KEY_ID] == b.metadata[METADATA_ENCRYPTION_KEY_ID]
        assert a.metadata[METADATA_ENCRYPTION_KEY_ID] != c.metadata[METADATA_ENCRYPTION_KEY_ID]
        assert await _converter(codec).decode([a, b, c], [str] * 3) == ["a", "b", "c"]

    @pytest.mark.asyncio
    async def test_own_deks_decode_without_a_vault_call(self) -> None:
        transit = FakeTransit()
        codec = _codec(transit, dek_max_payloads=2)
        encoded = await codec.encode(await pydantic_data_converter.encode(list("abcde")))
        await codec.decode(encoded)
        assert transit.generate_calls == 3
        assert transit.decrypt_calls == 0  # every DEK this process minted is already cached

    @pytest.mark.asyncio
    async def test_concurrent_encodes_rotate_once(self) -> None:
        transit = FakeTransit()
        codec = _codec(transit)
        plain = await pydantic_data_converter.encode([PHRASE])
        results = await asyncio.gather(*(codec.encode(plain) for _ in range(50)))
        assert transit.generate_calls == 1
        assert len({r[0].metadata[METADATA_ENCRYPTION_KEY_ID] for r in results}) == 1

    @pytest.mark.asyncio
    async def test_concurrent_encodes_respect_the_count_bound(self) -> None:
        transit = FakeTransit()
        codec = _codec(transit, dek_max_payloads=10)
        plain = await pydantic_data_converter.encode([PHRASE])
        results = await asyncio.gather(*(codec.encode(plain) for _ in range(35)))
        counts: dict[bytes, int] = {}
        for r in results:
            key_id = r[0].metadata[METADATA_ENCRYPTION_KEY_ID]
            counts[key_id] = counts.get(key_id, 0) + 1
        assert max(counts.values()) <= 10
        assert len(counts) == 4

    @pytest.mark.asyncio
    async def test_unwrap_cache_is_bounded_lru(self) -> None:
        transit = FakeTransit()
        producer = _codec(transit, dek_max_payloads=1)
        encoded = await producer.encode(await pydantic_data_converter.encode(["a", "b", "c"]))
        consumer = _codec(transit, unwrap_cache_size=2)
        before = transit.decrypt_calls
        await consumer.decode(encoded)  # 3 unwraps; 'a' evicted
        await consumer.decode([encoded[2]])  # cached
        assert transit.decrypt_calls - before == 3
        await consumer.decode([encoded[0]])  # evicted → unwrap again
        assert transit.decrypt_calls - before == 4

    @pytest.mark.asyncio
    async def test_invalid_bounds_rejected(self) -> None:
        for kw in ({"dek_ttl_seconds": 0}, {"dek_max_payloads": 0}, {"unwrap_cache_size": 0}):
            with pytest.raises(ValueError):
                _codec(**kw)


# ── a real run ────────────────────────────────────────────────────────────────


def _all_payloads(history_json: str) -> list[dict[str, object]]:
    found: list[dict[str, object]] = []

    def walk(node: object) -> None:
        if isinstance(node, dict):
            if "metadata" in node and "data" in node:
                found.append(node)
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(json.loads(history_json))
    return found


class TestWorkflowRun:
    @pytest.mark.asyncio
    async def test_history_holds_only_ciphertext_and_replays(self) -> None:
        codec = _codec()
        dc = _converter(codec)
        async with await WorkflowEnvironment.start_time_skipping(data_converter=dc) as env:
            tq = f"task1108-{uuid.uuid4()}"
            wf_id = f"task1108-{uuid.uuid4()}"
            async with Worker(
                env.client,
                task_queue=tq,
                workflows=[HarnessPingWorkflow],
                activities=[ping_activity],
            ):
                result = await env.client.execute_workflow(
                    HarnessPingWorkflow.run, PHRASE, id=wf_id, task_queue=tq
                )
            assert result.message == f"pong: {PHRASE}"
            history = await env.client.get_workflow_handle(wf_id).fetch_history()

        raw = history.to_json()
        assert "substernal" not in raw
        assert base64.b64encode(PHRASE.encode()).decode()[:24] not in raw
        payloads = _all_payloads(raw)
        assert payloads
        encoding_b64 = base64.b64encode(b"binary/encrypted").decode()
        assert all(p["metadata"]["encoding"] == encoding_b64 for p in payloads)  # type: ignore[index]

        await Replayer(workflows=[HarnessPingWorkflow], data_converter=dc).replay_workflow(history)
        with pytest.raises(Exception):  # noqa: B017 - without the codec the history is unreadable
            result = await Replayer(
                workflows=[HarnessPingWorkflow], data_converter=pydantic_data_converter
            ).replay_workflow(history)
            if result.replay_failure is not None:
                raise result.replay_failure
