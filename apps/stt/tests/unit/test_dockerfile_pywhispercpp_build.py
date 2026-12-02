"""Regression tests for the STT CUDA pywhispercpp image-build contract."""

import re
from pathlib import Path

DOCKERFILE = Path(__file__).parents[2] / "docker" / "Dockerfile"


def _dockerfile_text() -> str:
    return DOCKERFILE.read_text(encoding="utf-8")


def test_pywhispercpp_build_passes_static_cuda_settings_through_cmake_args() -> None:
    dockerfile = _dockerfile_text()

    assert (
        'CMAKE_ARGS="-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=${CUDA_ARCHITECTURES}' in dockerfile
    )
    assert "-DBUILD_SHARED_LIBS=OFF" in dockerfile
    assert "-DCMAKE_POSITION_INDEPENDENT_CODE=ON" in dockerfile


def test_default_cuda_architectures_cover_every_card_we_deploy_on() -> None:
    """The arch list used to be the single value `89`, which is a silent CPU decode elsewhere.

    whisper.cpp does not error when asked for a GPU it has no kernel for — it logs
    `use gpu = 1` and runs on the CPU thread pool. So a card missing from this
    list is not a build failure, it is a 10x latency regression nothing reports.
    Both cards HOPE targets must stay in the default (TASK-985 M-51).
    """
    match = re.search(r'^ARG CUDA_ARCHITECTURES="([^"]+)"', _dockerfile_text(), re.MULTILINE)
    assert match, "the CUDA architecture list must be a build arg with a default"
    declared = match.group(1)

    assert "86-real" in declared, "sm_86 = A10G, the AWS plan's g5 instance"
    assert "89-real" in declared, "sm_89 = the RTX 2000 Ada on VM 200"


def test_pywhispercpp_verification_checks_native_dependencies_in_driverless_builder() -> None:
    dockerfile = _dockerfile_text()
    verification_start = dockerfile.index("# Build-time gate")
    verification = dockerfile[verification_start:]

    # TASK-1190: the extension is built as a wheel in the whisper-wheel stage and
    # checked unpacked there, before ml-builder installs it.
    extension_lookup = verification.index("find /tmp/whl")
    native_check = verification.index('ldd "$ext"')

    assert extension_lookup < native_check
    assert "libwhisper.so" in verification
    assert 'grep -qiE "libcudart|libcublas"' in verification
    assert "import _pywhispercpp" not in verification


def test_the_gate_also_checks_which_kernels_were_compiled_in() -> None:
    """`ldd` proves linkage; only cuobjdump proves the kernels match the deploy card."""
    verification = _dockerfile_text()

    assert "cuobjdump" in verification and "--list-elf" in verification, (
        "the build gate must inspect the embedded SASS images — an sm_89-only "
        "extension links perfectly on an sm_86 card and then decodes on the CPU."
    )


def test_the_source_build_cannot_be_served_from_uvs_cache() -> None:
    """uv keys a built wheel on the source, not on CMAKE_ARGS.

    Job 20337 (2026-09-19) ran this step in 8.5s — "Prepared 1 package in 13ms",
    no compiler — and installed an sm_89-only extension under a correct-looking
    `CMAKE_CUDA_ARCHITECTURES=86-real;89-real;89-virtual`. `--reinstall-package`
    reinstalls FROM the cache and `--refresh-package` was measured not to help, so
    the cache mount must be absent AND `--no-cache` passed.
    """
    dockerfile = _dockerfile_text()
    install_start = dockerfile.index('CMAKE_ARGS="-DGGML_CUDA=ON')
    install = dockerfile[install_start : dockerfile.index("# Build-time gate")]

    assert "--no-cache" in install
    # The RUN directive itself must carry no uv cache mount.
    run_start = dockerfile.rindex("RUN ", 0, install_start)
    assert "/root/.cache/uv" not in dockerfile[run_start:install_start]


def test_the_image_resolves_cuda_from_the_nvidia_wheels() -> None:
    """TASK-1190: no CUDA toolkit in the runtime image; libcudart/libcublas come
    from hope-torch-cu128's nvidia wheels via LD_LIBRARY_PATH. ml-builder must
    prove the installed extension resolves them there, or whisper.cpp would
    silently decode on the CPU."""
    dockerfile = _dockerfile_text()
    builder = dockerfile[dockerfile.index("AS ml-builder") : dockerfile.index("AS ml-runtime")]

    assert "COPY --from=whisper-wheel /wheels /wheels" in builder
    assert "ldd \"$ext\" | grep -E 'libcudart|libcublas'" in builder
    assert "not found" in builder
