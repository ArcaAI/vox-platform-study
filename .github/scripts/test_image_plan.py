"""Tests for image-plan.py (TASK-1182). Run: python3 -m unittest discover -s .github/scripts"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("image_plan", Path(__file__).with_name("image-plan.py"))
ip = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ip)

SERVICES = [
    {"name": "hope-python-base", "tagPrefixes": ["NLP", "TEXT"], "dockerfile": "base/Dockerfile",
     "paths": ["base/**"], "pythonBase": False},
    {"name": "api", "tagPrefixes": ["API"], "dockerfile": "apps/api/Dockerfile",
     "paths": ["apps/api/**", "packages/shared/**"], "pythonBase": False},
    {"name": "nlp", "tagPrefixes": ["NLP"], "dockerfile": "apps/nlp/Dockerfile",
     "paths": ["apps/nlp/**"], "pythonBase": True},
    {"name": "text", "tagPrefixes": ["TEXT"], "dockerfile": "apps/text/Dockerfile",
     "paths": ["apps/text/**"], "pythonBase": True},
]
FILES = ["base/Dockerfile", "apps/api/Dockerfile", "apps/api/main.ts", "packages/shared/x.ts",
         "apps/nlp/Dockerfile", "apps/nlp/app.py", "apps/text/Dockerfile", "apps/text/app.py",
         "docs/readme.md"]


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout.strip()


class Repo:
    def __init__(self, services: list[dict] = SERVICES, files: list[str] = FILES) -> None:
        self.dir = tempfile.TemporaryDirectory()
        os.chdir(self.dir.name)
        run("git", "init", "-q")
        run("git", "config", "user.email", "t@example.com")
        run("git", "config", "user.name", "t")
        Path(".github").mkdir()
        Path(ip.MANIFEST).write_text(json.dumps({"services": services}))
        for f in files:
            Path(f).parent.mkdir(parents=True, exist_ok=True)
            Path(f).write_text(f"{f} v1\n")
        self.base = self.commit("initial")

    def commit(self, message: str) -> str:
        run("git", "add", "-A")
        run("git", "commit", "-qm", message)
        return run("git", "rev-parse", "HEAD")

    def edit(self, path: str) -> str:
        Path(path).write_text(Path(path).read_text() + "change\n")
        return self.commit(f"edit {path}")


class ImagePlanTest(unittest.TestCase):
    def setUp(self) -> None:
        self.cwd = os.getcwd()
        self.repo = Repo()

    def tearDown(self) -> None:
        os.chdir(self.cwd)
        self.repo.dir.cleanup()

    def plan(self, base: str | None = None, have=lambda ref: False, **env: str) -> dict:
        services = json.loads(Path(ip.MANIFEST).read_text())["services"]
        hashes = ip.compute_hashes(services, ip.tracked_files())
        changed = ip.changed_since(self.repo.base if base is None else base, services)
        return ip.plan(env, services, hashes, changed, have=have)

    @staticmethod
    def names(result: dict) -> list[str]:
        return [s["name"] for s in result["build"]]

    def test_hash_is_stable_and_follows_sources(self) -> None:
        before = self.plan(MODE="pr")["images"]
        self.assertEqual(before, self.plan(MODE="pr")["images"])
        self.repo.edit("apps/api/main.ts")
        after = self.plan(MODE="pr")["images"]
        self.assertNotEqual(before["api"], after["api"])
        self.assertEqual(before["nlp"], after["nlp"])

    def test_base_change_changes_every_python_image_hash(self) -> None:
        before = self.plan(MODE="pr")["images"]
        self.repo.edit("base/Dockerfile")
        after = self.plan(MODE="pr")["images"]
        for name in ("hope-python-base", "nlp", "text"):
            self.assertNotEqual(before[name], after[name], name)
        self.assertEqual(before["api"], after["api"])

    def test_pr_builds_only_the_changed_image(self) -> None:
        self.repo.edit("packages/shared/x.ts")
        self.assertEqual(self.names(self.plan(MODE="pr")), ["api"])

    def test_docs_only_change_builds_nothing(self) -> None:
        self.repo.edit("docs/readme.md")
        result = self.plan(MODE="pr")
        self.assertEqual(result["build"], [])
        self.assertFalse(result["base"]["needed"])

    def test_base_change_rebuilds_python_images(self) -> None:
        self.repo.edit("base/Dockerfile")
        result = self.plan(MODE="push")
        self.assertEqual(self.names(result), ["nlp", "text"])
        self.assertTrue(result["base"]["needed"])
        self.assertFalse(result["base"]["build"], "without a registry each job builds the base itself")

    def test_manifest_entry_change_counts_as_a_change(self) -> None:
        services = json.loads(Path(ip.MANIFEST).read_text())["services"]
        services[1]["target"] = "runtime"
        Path(ip.MANIFEST).write_text(json.dumps({"services": services}))
        self.repo.commit("api target")
        self.assertEqual(self.names(self.plan(MODE="pr")), ["api"])

    def test_no_diff_base_builds_everything(self) -> None:
        self.assertEqual(self.names(self.plan(base="", MODE="pr")), ["api", "nlp", "text"])

    def test_push_with_registry_builds_only_missing_images(self) -> None:
        hashes = self.plan(MODE="pr")["images"]
        present = {f"r/x/{n}:src-{h}" for n, h in hashes.items() if n != "text"}
        result = self.plan(MODE="push", IMAGE_PREFIX="r/x", have=lambda ref: ref in present)
        self.assertEqual(self.names(result), ["text"])
        self.assertTrue(result["base"]["needed"])
        self.assertFalse(result["base"]["build"], "base already in the registry")

    def test_push_with_registry_builds_a_missing_base_first(self) -> None:
        hashes = self.plan(MODE="pr")["images"]
        present = {f"r/x/api:src-{hashes['api']}"}
        result = self.plan(MODE="push", IMAGE_PREFIX="r/x", have=lambda ref: ref in present)
        self.assertEqual(self.names(result), ["nlp", "text"])
        self.assertTrue(result["base"]["build"])

    def test_push_with_everything_present_builds_nothing(self) -> None:
        result = self.plan(MODE="push", IMAGE_PREFIX="r/x", have=lambda ref: True)
        self.assertEqual(result["build"], [])
        self.assertFalse(result["base"]["build"])

    def test_tag_selects_by_prefix_and_all(self) -> None:
        self.assertEqual(self.plan(MODE="tag", TAG="NLP-1.2.0")["selected"], ["hope-python-base", "nlp"])
        self.assertEqual(self.plan(MODE="tag", TAG="ALL-1.2.0")["selected"],
                         ["hope-python-base", "api", "nlp", "text"])

    def test_tag_with_registry_promotes_present_images_without_building(self) -> None:
        result = self.plan(MODE="tag", TAG="API-2.0.0", IMAGE_PREFIX="r/x", have=lambda ref: True)
        self.assertEqual(result["build"], [])
        self.assertEqual(result["selected"], ["api"])

    def test_manual_list_forces_and_rejects_unknown_names(self) -> None:
        result = self.plan(MODE="manual", SELECT="api", IMAGE_PREFIX="r/x", have=lambda ref: True)
        self.assertEqual(self.names(result), ["api"])
        with self.assertRaises(SystemExit):
            self.plan(MODE="manual", SELECT="api,nope")


# TASK-1190: hope-torch-cu128 is a second-level base. It builds FROM
# hope-python-base, and GPU images build FROM it (`torchBase` names the build arg).
TORCH_SERVICES = SERVICES + [
    {"name": "hope-torch-cu128", "tagPrefixes": ["NLP"], "dockerfile": "torch/Dockerfile",
     "paths": ["torch/**"], "pythonBase": True},
    {"name": "gpu", "tagPrefixes": ["NLP"], "dockerfile": "apps/gpu/Dockerfile",
     "paths": ["apps/gpu/**"], "pythonBase": False, "torchBase": "TORCH_BASE_IMAGE"},
]
TORCH_FILES = FILES + ["torch/Dockerfile", "apps/gpu/Dockerfile"]


class TorchBaseTest(unittest.TestCase):
    plan = ImagePlanTest.plan
    names = staticmethod(ImagePlanTest.names)
    tearDown = ImagePlanTest.tearDown

    def setUp(self) -> None:
        self.cwd = os.getcwd()
        self.repo = Repo(TORCH_SERVICES, TORCH_FILES)

    def test_torch_base_change_rebuilds_only_its_consumers(self) -> None:
        self.repo.edit("torch/Dockerfile")
        result = self.plan(MODE="pr")
        self.assertEqual(self.names(result), ["gpu"])
        self.assertTrue(result["torch"]["needed"])

    def test_python_base_change_reaches_torch_consumers(self) -> None:
        before = self.plan(MODE="pr")["images"]
        self.repo.edit("base/Dockerfile")
        result = self.plan(MODE="pr")
        self.assertEqual(self.names(result), ["nlp", "text", "gpu"])
        self.assertNotEqual(before["gpu"], result["images"]["gpu"])
        self.assertNotEqual(before["hope-torch-cu128"], result["images"]["hope-torch-cu128"])

    def test_torch_base_is_never_a_deliverable(self) -> None:
        self.assertNotIn("hope-torch-cu128", self.names(self.plan(base="", MODE="pr")))

    def test_push_with_registry_builds_a_missing_torch_base_and_reuses_python_base(self) -> None:
        hashes = self.plan(MODE="pr")["images"]
        present = {f"r/x/{n}:src-{h}" for n, h in hashes.items() if n not in ("gpu", "hope-torch-cu128")}
        result = self.plan(MODE="push", IMAGE_PREFIX="r/x", have=lambda ref: ref in present)
        self.assertEqual(self.names(result), ["gpu"])
        self.assertTrue(result["torch"]["build"])
        self.assertTrue(result["base"]["needed"], "the torch base builds FROM the python base")
        self.assertFalse(result["base"]["build"], "python base already in the registry")

    def test_without_registry_each_job_builds_the_torch_base_locally(self) -> None:
        result = self.plan(base="", MODE="pr")
        self.assertTrue(result["torch"]["needed"])
        self.assertFalse(result["torch"]["build"])


if __name__ == "__main__":
    unittest.main()
