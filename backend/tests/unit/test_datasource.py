import pickle
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from neural_cartographer.v5 import datasource
from neural_cartographer.v5.dataset import RECORD_VERSION
from neural_cartographer.v5.features import NAMES


def record(seed, candidates, positives):
    return {
        "version": RECORD_VERSION,
        "repo": "o/r",
        "parent": "p" * 40,
        "commit": "c" * 40,
        "subject": "change",
        "stream": "train",
        "seed": seed,
        "candidates": candidates,
        "features": np.zeros((len(candidates), len(NAMES)), np.float32),
        "imports": np.asarray([[0], [1]], np.int32),
        "cochange": np.asarray([[0], [2]], np.int32),
        "cochange_weight": np.asarray([1.0], np.float32),
        "node_keys": [f"k{i}" for i in range(len(candidates) + 1)],
        "seed_changes": 3,
        "parent_time": 1_700_000_000,
        "unresolved_imports": 0,
        "labels": np.asarray([c in positives for c in candidates]),
        "positives": positives,
    }


class DataSourceTest(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        patcher = mock.patch.object(datasource, "CACHE", self.folder)
        patcher.start()
        self.addCleanup(patcher.stop)
        datasource._history_stats.cache_clear()
        datasource._record_stats.cache_clear()
        texts = mock.patch.object(datasource, "TextStore")
        store = texts.start()
        store.return_value.get.return_value = {"k0": "a.py\nimports: b"}
        self.addCleanup(texts.stop)
        embeddings = mock.patch.object(datasource, "_embeddings", return_value=(None, None))
        embeddings.start()
        self.addCleanup(embeddings.stop)

    def test_summary_without_caches(self):
        value = datasource.summary()
        self.assertEqual(value["totals"]["projects"], 25)
        self.assertEqual(value["totals"]["queries"], 0)
        self.assertEqual(len(value["features"]), len(NAMES))

    def test_example_reads_a_record(self):
        folder = self.folder / "records" / "o__r"
        folder.mkdir(parents=True)
        with (folder / f"{'c' * 40}-{RECORD_VERSION}.pkl").open("wb") as handle:
            pickle.dump(record("a.py", ["b.py", "c.py", "d.py"], ["b.py"]), handle)
        value = datasource.example("o/r", 5)
        self.assertEqual(value["index"], 0)
        self.assertEqual(value["positives"], ["b.py"])
        self.assertTrue(value["rows"][0]["label"])
        self.assertEqual(value["seed_summary"], "a.py\nimports: b")
        self.assertEqual({e["relation"] for e in value["edges"]}, {"imports", "cochange"})

    def test_example_without_records(self):
        with self.assertRaises(ValueError):
            datasource.example("o/missing")


if __name__ == "__main__":
    unittest.main()
