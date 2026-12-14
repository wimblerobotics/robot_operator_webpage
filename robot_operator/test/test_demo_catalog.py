# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""The web demo's catalog matches config/demo_robot.yaml (run make_demo_catalog.py)."""

from pathlib import Path
import sys

PACKAGE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PACKAGE / 'scripts'))

from make_demo_catalog import DEMO_CATALOG, demo_catalog_text  # noqa: E402


def test_demo_catalog_is_up_to_date():
    assert DEMO_CATALOG.read_text(encoding='utf-8') == demo_catalog_text(), \
        'web/src/demo/demoCatalog.json is stale: run python3 scripts/make_demo_catalog.py'
