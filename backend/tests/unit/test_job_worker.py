import subprocess
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "backend/src"))
from neural_cartographer.jobs.store import JobStore
from neural_cartographer.jobs import worker


class JobWorkerTests(unittest.TestCase):
    def test_installed_model_adds_exact_revision_semantics_before_completion(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            store = JobStore(root / "jobs.sqlite")
            identifier, _ = store.create("a/b")
            model = root / "artifacts/models/heterogeneous-development/model.pt"
            model.parent.mkdir(parents=True)
            model.write_bytes(b"not loaded by this worker")
            manifests = root / "data/manifests"
            manifests.mkdir(parents=True)
            (manifests / "a__b.json").write_text(json.dumps({"revision": "a" * 40}))
            process = MagicMock()
            process.returncode = 0
            process.poll.return_value = 0
            process.communicate.return_value = ("", "")
            with (
                patch.object(worker, "STORE", store),
                patch.object(worker, "ROOT", root),
                patch.object(worker.subprocess, "Popen", return_value=process) as spawn,
            ):
                worker.run(identifier, "https://github.com/a/b", "a/b")
            self.assertEqual(spawn.call_count, 2)
            command = spawn.call_args_list[1].args[0]
            self.assertEqual(command[-2:], ["--revision", "a" * 40])
            self.assertNotIn("--download", command)
            value = store.get(identifier)
            self.assertEqual(value["status"], "processed")
            self.assertTrue(value["semantic_ready"])

    def test_cancellation_from_another_store_stops_the_owned_process(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            store = JobStore(root / "jobs.sqlite")
            identifier, _ = store.create("a/b")
            process = MagicMock()
            calls = 0

            def communicate(**kwargs):
                nonlocal calls
                calls += 1
                if calls == 1:
                    JobStore(store.path).cancel(identifier)
                    raise subprocess.TimeoutExpired(
                        "ingest",
                        2,
                        output=b'{"stage":"history","commits_scanned":1000,"queries":4}\n',
                    )
                return "", ""

            process.communicate.side_effect = communicate
            process.poll.return_value = 0
            with (
                patch.object(worker, "STORE", store),
                patch.object(worker, "ROOT", root),
                patch.object(worker.subprocess, "Popen", return_value=process),
                patch.object(worker, "stop_process_tree") as stop,
            ):
                worker.run(identifier, "https://github.com/a/b", "a/b")
            stop.assert_called_once_with(process)
            self.assertEqual(store.get(identifier)["status"], "cancelled")
            self.assertEqual(store.get(identifier)["progress"]["commits_scanned"], 1000)

    def test_quota_failure_records_error_and_stops_process(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            store = JobStore(root / "jobs.sqlite")
            identifier, _ = store.create("a/b")
            process = MagicMock()
            process.communicate.side_effect = [
                subprocess.TimeoutExpired("ingest", 2),
                ("", ""),
            ]
            process.poll.return_value = None
            with (
                patch.object(worker, "STORE", store),
                patch.object(worker, "ROOT", root),
                patch.object(worker, "MAX_REPOSITORY_BYTES", -1),
                patch.object(worker.subprocess, "Popen", return_value=process),
                patch.object(worker, "stop_process_tree") as stop,
            ):
                worker.run(identifier, "https://github.com/a/b", "a/b")
            stop.assert_called_once_with(process)
            value = store.get(identifier)
            self.assertEqual(value["status"], "failed")
            self.assertIn("limit", value["error"])

    def job(self, root, steps, model=False):
        """Run one job whose child processes are replaced by functions; returns its record."""
        store = JobStore(root / "jobs.sqlite")
        identifier, _ = store.create("a/b")
        if model:
            path = root / "artifacts/models/heterogeneous-development/model.pt"
            path.parent.mkdir(parents=True)
            path.write_bytes(b"x")
        self.commands = []

        def execute(_, arguments, *rest):
            self.commands.append(arguments)
            return steps.pop(0)()

        with (
            patch.object(worker, "STORE", store),
            patch.object(worker, "ROOT", root),
            patch.object(worker, "execute", execute),
        ):
            worker.run(identifier, "https://github.com/a/b", "a/b")
        return store.get(identifier)

    @staticmethod
    def ingested(root, python_files, split="submitted"):
        def step():
            raw = root / "data/raw/a__b/objects"
            raw.mkdir(parents=True)
            (raw / "pack").write_bytes(b"x")
            (raw / "pack").chmod(0o444)  # as Git leaves it
            out = root / "data/processed/a__b" / ("a" * 40)
            out.mkdir(parents=True)
            nodes = [{"kind": "file", "path": f"{i}.py"} for i in range(python_files)]
            (out / "graph.json").write_text(json.dumps({"nodes": nodes}))
            manifest = root / "data/manifests/a__b.json"
            manifest.parent.mkdir(parents=True, exist_ok=True)
            manifest.write_text(json.dumps({"repo": "a/b", "revision": "a" * 40, "split": split}))
            return True

        return step

    def test_repository_without_python_is_explained_and_leaves_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            value = self.job(root, [self.ingested(root, 0)], model=True)
            self.assertEqual(value["status"], "failed")
            self.assertTrue(value["error"].startswith("No Python files found"))
            self.assertEqual(len(self.commands), 1)
            self.assertFalse((root / "data/manifests/a__b.json").exists())
            self.assertFalse((root / "data/raw/a__b").exists())
            self.assertFalse((root / "data/processed/a__b").exists())

    def test_failed_download_is_plain_language_with_details_kept(self):
        def fail():
            raise RuntimeError("Traceback ...\nremote: Repository not found.\nfatal: ...")

        with tempfile.TemporaryDirectory() as folder:
            value = self.job(Path(folder), [fail])
            self.assertTrue(value["error"].startswith("Repository not found. Check"))
            self.assertNotIn("Traceback", value["error"])
            self.assertIn("Traceback", value["detail"])

    def test_missing_similarity_index_does_not_reject_the_repository(self):
        def fail():
            raise RuntimeError("encoder is not downloaded")

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            value = self.job(root, [self.ingested(root, 2), fail], model=True)
            self.assertEqual(value["status"], "processed")
            self.assertFalse(value["semantic_ready"])
            self.assertIn("Predictions still work", value["warning"])
            self.assertTrue((root / "data/manifests/a__b.json").exists())

    def test_study_repository_restores_by_name_and_keeps_its_record(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "configs").mkdir()
            (root / "configs/repositories.json").write_text('{"train": ["a/b"]}')
            manifest = root / "data/manifests/a__b.json"
            manifest.parent.mkdir(parents=True)
            original = json.dumps({"repo": "a/b", "revision": "a" * 40, "split": "train"})
            manifest.write_text(original)
            value = self.job(root, [self.ingested(root, 1)])
            self.assertEqual(value["status"], "processed")
            self.assertIn("--repo", self.commands[0])
            self.assertNotIn("--public-url", self.commands[0])
            self.assertEqual(manifest.read_text(), original)

    def test_failure_never_removes_what_was_already_there(self):
        def fail():
            raise RuntimeError("fatal: Could not resolve host: github.com")

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.ingested(root, 1, "train")()
            value = self.job(root, [fail])
            self.assertIn("internet connection", value["error"])
            self.assertTrue((root / "data/raw/a__b/objects/pack").exists())
            self.assertTrue((root / "data/manifests/a__b.json").exists())
