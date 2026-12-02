"""Blob storage service for MinIO operations."""

import asyncio
import io
import logging
from collections.abc import AsyncGenerator
from datetime import timedelta
from typing import Literal, cast

from hope_obs import redact_id

from ..core.config.settings import get_settings
from ..core.exceptions import StorageError
from ..core.storage.minio_client import get_minio_client
from ..core.storage.providers import BlobStorageProvider, build_provider, default_provider
from .path_resolver import StoragePathResolver, get_path_resolver

logger = logging.getLogger(__name__)


class BlobService:
    """Service for storing and retrieving blobs from MinIO."""

    def __init__(
        self,
        path_resolver: StoragePathResolver | None = None,
    ):
        """
        Initialize blob service.

        Args:
            path_resolver: Optional path resolver instance
        """
        self._resolver = path_resolver or get_path_resolver()
        self._settings = get_settings()

    def _resolve_bucket(self, tenant_id: str | None, bucket_type: str) -> str:
        """Resolve the bucket to use for a given tenant.

        If *tenant_id* is provided the resolver's tenant-specific lookup
        is tried first; otherwise (or on miss) the default bucket for
        *bucket_type* is returned.

        Args:
            tenant_id: Optional tenant ID.
            bucket_type: One of ``"audio"``, ``"chunk"``, ``"model"``.

        Returns:
            Bucket name string.
        """
        if tenant_id:
            return self._resolver.resolve_tenant_bucket(tenant_id, bucket_type)
        defaults = {
            "audio": self._resolver.audio_bucket,
            "chunk": self._resolver.chunk_bucket,
            "model": self._resolver.model_bucket,
        }
        return defaults.get(bucket_type, self._resolver.audio_bucket)

    def _provider_for(self, tenant_id: str | None) -> BlobStorageProvider | None:
        """Resolve the storage provider for a tenant, if one is needed.

        Resolution order:
        1. A per-tenant ``storage`` descriptor registered on the resolver wins
           (multi-provider / multi-tenant routing).
        2. Otherwise, when the platform default is ``azure_blob`` the global
           default Azure provider is used.
        3. Otherwise ``None`` is returned, signalling the caller to use the
           existing global MinIO client path (unchanged legacy behaviour).
        """
        if tenant_id:
            descriptor = self._resolver.resolve_tenant_storage(tenant_id)
            if descriptor:
                return build_provider(descriptor)

        if getattr(self._settings, "storage_provider", "minio") == "azure_blob":
            return default_provider()

        return None

    async def upload_audio(
        self,
        audio_bytes: bytes,
        tenant_id: str,
        job_id: str,
        filename: str,
        consultation_id: str | None = None,
        content_type: str = "audio/wav",
        tenant_bucket_name: str | None = None,
    ) -> str:
        """
        Upload audio file to storage.

        Args:
            audio_bytes: Audio file bytes
            tenant_id: Tenant ID
            job_id: Transcription job ID
            filename: Original filename
            consultation_id: Optional consultation ID
            content_type: MIME type
            tenant_bucket_name: Optional explicit bucket name override

        Returns:
            Full storage URI
        """
        path = self._resolver.audio_path(
            tenant_id=tenant_id,
            consultation_id=consultation_id,
            job_id=job_id,
            filename=filename,
        )

        bucket = tenant_bucket_name or self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=audio_bytes,
            content_type=content_type,
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.audio_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(audio_bytes)},
        )
        return uri

    async def upload_processed_audio(
        self,
        audio_bytes: bytes,
        tenant_id: str,
        job_id: str,
        filename: str = "processed.wav",
        consultation_id: str | None = None,
        content_type: str = "audio/wav",
        tenant_bucket_name: str | None = None,
    ) -> str:
        """
        Upload processed (denoised / VAD-merged) audio to storage.

        This stores the audio *after* preprocessing has been applied
        (e.g. noise cancellation, VAD segment merging).  It is stored
        separately from the raw audio so that both versions are
        available for audit / playback.

        Args:
            audio_bytes: Processed audio bytes (WAV format)
            tenant_id: Tenant ID
            job_id: Transcription job ID
            filename: Descriptive filename (default ``processed.wav``)
            consultation_id: Optional consultation ID
            content_type: MIME type
            tenant_bucket_name: Optional explicit bucket name override

        Returns:
            Full storage URI
        """
        path = self._resolver.processed_audio_path(
            tenant_id=tenant_id,
            consultation_id=consultation_id,
            job_id=job_id,
            filename=filename,
        )

        bucket = tenant_bucket_name or self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=audio_bytes,
            content_type=content_type,
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.processed_audio_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(audio_bytes)},
        )
        return uri

    async def upload_chunk(
        self,
        chunk_bytes: bytes,
        session_id: str,
        chunk_index: int,
        content_type: str = "audio/wav",
    ) -> str:
        """
        Upload streaming audio chunk.

        Args:
            chunk_bytes: Audio chunk bytes
            session_id: Streaming session ID
            chunk_index: Chunk sequence number
            content_type: MIME type

        Returns:
            Full storage URI
        """
        path = self._resolver.chunk_path(
            session_id=session_id,
            chunk_index=chunk_index,
        )

        await self._upload_bytes(
            bucket=self._resolver.chunk_bucket,
            path=path,
            data=chunk_bytes,
            content_type=content_type,
        )

        return self._resolver.get_full_uri(self._resolver.chunk_bucket, path)

    async def upload_streaming_raw_chunk(
        self,
        chunk_bytes: bytes,
        tenant_id: str,
        session_id: str,
        chunk_index: int,
    ) -> str:
        """Upload a periodic raw PCM chunk to storage.

        Path: ``{tenant_id}/{year}/{month}/streaming/{session_id}/raw/chunk_{NNNN}.pcm``

        Args:
            chunk_bytes: Raw PCM s16le bytes for this chunk.
            tenant_id: Tenant ID.
            session_id: Streaming session ID.
            chunk_index: Zero-based chunk sequence number.

        Returns:
            Full storage URI.
        """
        path = self._resolver.streaming_raw_chunk_path(
            tenant_id=tenant_id,
            session_id=session_id,
            chunk_index=chunk_index,
        )

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=chunk_bytes,
            content_type="application/octet-stream",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.stream_chunk_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(chunk_bytes)},
        )
        return uri

    async def upload_streaming_processed_chunk(
        self,
        chunk_bytes: bytes,
        tenant_id: str,
        session_id: str,
        chunk_index: int,
    ) -> str:
        """Upload a processed audio chunk to storage.

        Path: ``{tenant_id}/{year}/{month}/streaming/{session_id}/processed/chunk_{NNNN}.pcm``

        Args:
            chunk_bytes: Processed PCM bytes for this chunk.
            tenant_id: Tenant ID.
            session_id: Streaming session ID.
            chunk_index: Zero-based chunk sequence number.

        Returns:
            Full storage URI.
        """
        path = self._resolver.streaming_processed_chunk_path(
            tenant_id=tenant_id,
            session_id=session_id,
            chunk_index=chunk_index,
        )

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=chunk_bytes,
            content_type="application/octet-stream",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.stream_processed_chunk_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(chunk_bytes)},
        )
        return uri

    async def upload_streaming_raw_complete(
        self,
        wav_bytes: bytes,
        tenant_id: str,
        session_id: str,
    ) -> str:
        """Upload the final combined WAV to storage.

        Path: ``{tenant_id}/{year}/{month}/streaming/{session_id}/raw/complete.wav``

        Args:
            wav_bytes: WAV-encoded audio bytes.
            tenant_id: Tenant ID.
            session_id: Streaming session ID.

        Returns:
            Full storage URI.
        """
        path = self._resolver.streaming_raw_complete_path(
            tenant_id=tenant_id,
            session_id=session_id,
        )

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=wav_bytes,
            content_type="audio/wav",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.stream_wav_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(wav_bytes)},
        )
        return uri

    async def upload_streaming_processed_complete(
        self,
        wav_bytes: bytes,
        tenant_id: str,
        session_id: str,
    ) -> str:
        """Upload the processed (post-denoise) combined WAV to storage.

        Path: ``{tenant_id}/{year}/{month}/streaming/{session_id}/processed/complete.wav``

        Args:
            wav_bytes: WAV-encoded processed audio bytes.
            tenant_id: Tenant ID.
            session_id: Streaming session ID.

        Returns:
            Full storage URI.
        """
        path = self._resolver.streaming_processed_complete_path(
            tenant_id=tenant_id,
            session_id=session_id,
        )

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=wav_bytes,
            content_type="audio/wav",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.stream_processed_wav_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(wav_bytes)},
        )
        return uri

    async def upload_streaming_transcript(
        self,
        transcript_bytes: bytes,
        tenant_id: str,
        session_id: str,
    ) -> str:
        """Upload streaming session transcript to storage.

        Path: ``{tenant_id}/{year}/{month}/streaming/{session_id}/transcript.json``

        Args:
            transcript_bytes: JSON-encoded transcript bytes.
            tenant_id: Tenant ID.
            session_id: Streaming session ID.

        Returns:
            Full storage URI.
        """
        path = self._resolver.streaming_transcript_path(
            tenant_id=tenant_id,
            session_id=session_id,
        )

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=transcript_bytes,
            content_type="application/json",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.stream_transcript_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(transcript_bytes)},
        )
        return uri

    async def upload_streaming_metadata(
        self,
        metadata_bytes: bytes,
        tenant_id: str,
        session_id: str,
    ) -> str:
        """Upload streaming session metadata to storage.

        Path: ``{tenant_id}/{year}/{month}/streaming/{session_id}/metadata.json``

        Args:
            metadata_bytes: JSON-encoded metadata bytes.
            tenant_id: Tenant ID.
            session_id: Streaming session ID.

        Returns:
            Full storage URI.
        """
        path = self._resolver.streaming_metadata_path(
            tenant_id=tenant_id,
            session_id=session_id,
        )

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=metadata_bytes,
            content_type="application/json",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.stream_metadata_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(metadata_bytes)},
        )
        return uri

    async def upload_transcript(
        self,
        transcript_data: str | bytes,
        tenant_id: str,
        job_id: str,
        consultation_id: str | None = None,
        format: str = "json",
    ) -> str:
        """
        Upload transcript file.

        Args:
            transcript_data: Transcript content
            tenant_id: Tenant ID
            job_id: Job ID
            consultation_id: Optional consultation ID
            format: Output format (json, txt, vtt, srt)

        Returns:
            Full storage URI
        """
        path = self._resolver.transcript_path(
            tenant_id=tenant_id,
            consultation_id=consultation_id,
            job_id=job_id,
            format=cast(Literal["txt", "json", "vtt", "srt"], format),
        )

        content_types = {
            "json": "application/json",
            "txt": "text/plain",
            "vtt": "text/vtt",
            "srt": "text/plain",
        }

        if isinstance(transcript_data, str):
            transcript_data = transcript_data.encode("utf-8")

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=transcript_data,
            content_type=content_types.get(format, "application/octet-stream"),
            tenant_id=tenant_id,
        )

        return self._resolver.get_full_uri(bucket, path)

    async def upload_batch_metadata(
        self,
        metadata_data: str | bytes,
        tenant_id: str,
        job_id: str,
        consultation_id: str | None = None,
    ) -> str:
        """Upload batch job metadata JSON to storage.

        Args:
            metadata_data: JSON-encoded metadata.
            tenant_id: Tenant ID.
            job_id: Job ID.
            consultation_id: Optional consultation ID.

        Returns:
            Full storage URI.
        """
        path = self._resolver.batch_metadata_path(
            tenant_id=tenant_id,
            consultation_id=consultation_id,
            job_id=job_id,
        )

        if isinstance(metadata_data, str):
            metadata_data = metadata_data.encode("utf-8")

        bucket = self._resolve_bucket(tenant_id, "audio")
        await self._upload_bytes(
            bucket=bucket,
            path=path,
            data=metadata_data,
            content_type="application/json",
            tenant_id=tenant_id,
        )

        uri = self._resolver.get_full_uri(bucket, path)
        logger.debug(
            "stt.storage.batch_metadata_uploaded",
            extra={"object": redact_id(uri), "sizeBytes": len(metadata_data)},
        )
        return uri

    # ------------------------------------------------------------------
    # TASK-1184 W5 — per-job decode checkpoints (Temporal batch chunk resume)
    # ------------------------------------------------------------------

    @staticmethod
    def _decode_checkpoint_path(job_id: str, name: str) -> str:
        # Date-free on purpose: a retry on the next day must find the same objects.
        return f"checkpoints/jobs/{job_id}/decode/{name}.json"

    async def upload_decode_checkpoint(
        self, tenant_id: str, job_id: str, name: str, data: bytes
    ) -> None:
        """Save one decode chunk's raw result in the tenant's audio bucket."""
        await self._upload_bytes(
            bucket=self._resolve_bucket(tenant_id, "audio"),
            path=self._decode_checkpoint_path(job_id, name),
            data=data,
            content_type="application/json",
            tenant_id=tenant_id,
        )

    async def download_decode_checkpoint(
        self, tenant_id: str, job_id: str, name: str
    ) -> bytes | None:
        """One decode chunk's saved result, or ``None`` when there is none (a miss)."""
        bucket = self._resolve_bucket(tenant_id, "audio")
        path = self._decode_checkpoint_path(job_id, name)
        provider = self._provider_for(tenant_id)
        exists = (
            provider.object_exists(bucket, path)
            if provider is not None
            else await self.exists(self._resolver.get_full_uri(bucket, path))
        )
        if not exists:
            return None
        return await self._download_bytes(bucket, path, tenant_id=tenant_id)

    async def delete_decode_checkpoints(self, tenant_id: str, job_id: str) -> int:
        """Delete EVERY decode checkpoint of a job (by prefix). Default MinIO backend only.

        By prefix, so a chunk a killed attempt saved after its last heartbeat goes too. A
        tenant with its own storage provider keeps them: the provider interface has no list
        or delete. Returns how many were deleted.
        """
        if self._provider_for(tenant_id) is not None:
            return 0
        bucket = self._resolve_bucket(tenant_id, "audio")
        prefix = f"checkpoints/jobs/{job_id}/decode/"
        client = get_minio_client()

        def _sync_delete() -> int:
            count = 0
            for obj in client.client.list_objects(bucket, prefix=prefix, recursive=True):
                client.client.remove_object(bucket, obj.object_name)
                count += 1
            return count

        return await asyncio.get_running_loop().run_in_executor(None, _sync_delete)

    async def download_audio(self, uri: str, tenant_id: str | None = None) -> bytes:
        """
        Download audio file from storage.

        Args:
            uri: Full storage URI
            tenant_id: Optional tenant ID used to select a per-tenant storage
                provider (falls back to the global MinIO client when omitted).

        Returns:
            Audio bytes
        """
        bucket, path = self._resolver.parse_uri(uri)
        return await self._download_bytes(bucket, path, tenant_id=tenant_id)

    async def download_audio_stream(
        self,
        uri: str,
        chunk_size: int = 1024 * 1024,  # 1MB chunks
    ) -> AsyncGenerator[bytes, None]:
        """
        Download audio file as async stream.

        Args:
            uri: Full storage URI
            chunk_size: Size of each chunk

        Yields:
            Audio bytes chunks
        """
        bucket, path = self._resolver.parse_uri(uri)

        client = get_minio_client()
        try:
            response = client.client.get_object(bucket, path)
            while True:
                chunk = response.read(chunk_size)
                if not chunk:
                    break
                yield chunk
        finally:
            response.close()
            response.release_conn()

    async def get_presigned_url(
        self,
        uri: str,
        expires_in: int = 3600,
    ) -> str:
        """
        Get presigned URL for direct download.

        Args:
            uri: Full storage URI
            expires_in: Expiry time in seconds

        Returns:
            Presigned URL
        """
        bucket, path = self._resolver.parse_uri(uri)

        client = get_minio_client()
        url = client.client.presigned_get_object(
            bucket,
            path,
            expires=timedelta(seconds=expires_in),
        )
        return url

    async def delete(self, uri: str) -> bool:
        """
        Delete blob from storage.

        Args:
            uri: Full storage URI

        Returns:
            True if deleted
        """
        bucket, path = self._resolver.parse_uri(uri)

        try:
            client = get_minio_client()
            client.client.remove_object(bucket, path)
            logger.debug("stt.storage.deleted", extra={"object": redact_id(uri)})
            return True
        except Exception as e:
            logger.warning(
                "stt.storage.delete_failed", extra={"object": redact_id(uri), "error": e}
            )
            return False

    async def delete_session_chunks(self, session_id: str) -> int:
        """
        Delete all chunks for a streaming session.

        Args:
            session_id: Session ID

        Returns:
            Number of chunks deleted
        """
        prefix = f"sessions/{session_id}/"
        client = get_minio_client()

        count = 0
        try:
            objects = client.client.list_objects(
                self._resolver.chunk_bucket,
                prefix=prefix,
                recursive=True,
            )

            for obj in objects:
                client.client.remove_object(self._resolver.chunk_bucket, obj.object_name)
                count += 1

            logger.info(
                "stt.storage.session_chunks_deleted",
                extra={"session": redact_id(session_id), "count": count},
            )
            return count

        except Exception as e:
            logger.warning("stt.storage.session_chunks_delete_failed", extra={"error": e})
            return count

    async def exists(self, uri: str) -> bool:
        """
        Check if blob exists.

        Args:
            uri: Full storage URI

        Returns:
            True if exists
        """
        bucket, path = self._resolver.parse_uri(uri)

        try:
            client = get_minio_client()
            client.client.stat_object(bucket, path)
            return True
        except Exception:
            return False

    async def get_size(self, uri: str) -> int:
        """
        Get size of blob in bytes.

        Args:
            uri: Full storage URI

        Returns:
            Size in bytes, 0 if not found
        """
        bucket, path = self._resolver.parse_uri(uri)

        try:
            client = get_minio_client()
            stat = client.client.stat_object(bucket, path)
            return stat.size or 0
        except Exception:
            return 0

    async def _upload_bytes(
        self,
        bucket: str,
        path: str,
        data: bytes,
        content_type: str,
        tenant_id: str | None = None,
    ) -> None:
        """Upload bytes to object storage.

        When the tenant has a registered storage descriptor (or the platform
        default provider is non-MinIO), the resolved provider is used;
        otherwise the global MinIO client is used (unchanged behaviour).

        The underlying SDKs are synchronous, so the actual I/O is offloaded
        to the default thread-pool executor to avoid blocking the event loop
        (and stalling frame processing / inference).
        """
        provider = self._provider_for(tenant_id)

        if provider is not None:

            def _sync_upload() -> None:
                provider.ensure_bucket(bucket)
                provider.put_bytes(bucket, path, data, content_type)

        else:
            client = get_minio_client()

            def _sync_upload() -> None:
                # Ensure bucket exists
                if not client.client.bucket_exists(bucket):
                    client.client.make_bucket(bucket)

                # Upload
                client.client.put_object(
                    bucket,
                    path,
                    io.BytesIO(data),
                    len(data),
                    content_type=content_type,
                )

        try:
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, _sync_upload)
        except Exception as e:
            raise StorageError(f"Failed to upload to {bucket}/{path}: {e}") from e

    async def _download_bytes(
        self,
        bucket: str,
        path: str,
        tenant_id: str | None = None,
    ) -> bytes:
        """Download bytes from object storage.

        Uses the tenant's resolved provider when one is registered; otherwise
        falls back to the global MinIO client (unchanged behaviour).
        """
        provider = self._provider_for(tenant_id)

        if provider is not None:
            try:
                return provider.get_bytes(bucket, path)
            except Exception as e:
                raise StorageError(f"Failed to download {bucket}/{path}: {e}") from e

        client = get_minio_client()

        try:
            response = client.client.get_object(bucket, path)
            data = response.read()
            response.close()
            response.release_conn()
            return data

        except Exception as e:
            raise StorageError(f"Failed to download {bucket}/{path}: {e}") from e


# Singleton instance
_service: BlobService | None = None


def get_blob_service() -> BlobService:
    """Get singleton blob service instance."""
    global _service
    if _service is None:
        _service = BlobService()
    return _service
