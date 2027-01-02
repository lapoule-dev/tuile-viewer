# SPDX-License-Identifier: MIT OR Apache-2.0
# Copyright (c) lapoule.dev
"""The one-engine check sees two engines, and passes one."""

import importlib.util
import pathlib
import unittest

_path = pathlib.Path(__file__).with_name("check-one-engine.py")
_spec = importlib.util.spec_from_file_location("check_one_engine", _path)
check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check)

ENGINE = "git+https://github.com/lapoule-dev/tuile?rev="


def graph(*packages):
    return {"packages": [{"name": name, "source": source} for name, source in packages]}


class OneEngine(unittest.TestCase):
    def test_one_engine_has_no_duplicate(self):
        metadata = graph(("tuile-core", ENGINE + "a"), ("tuile-viewer", None), ("glam", "x"), ("glam", "y"))
        self.assertEqual(check.duplicates(metadata), {})

    def test_a_second_engine_is_named_with_both_sources(self):
        metadata = graph(("tuile-core", ENGINE + "b"), ("tuile-core", ENGINE + "a"))
        self.assertEqual(check.duplicates(metadata), {"tuile-core": [ENGINE + "a", ENGINE + "b"]})


if __name__ == "__main__":
    unittest.main()
