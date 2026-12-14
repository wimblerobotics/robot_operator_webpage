#!/usr/bin/env python3
# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Write web/src/demo/demoCatalog.json from config/demo_robot.yaml.

The web app's demo mode publishes this catalog as the simulated robot's
/operator/catalog. Run after changing demo_robot.yaml or catalog.py:

    python3 scripts/make_demo_catalog.py
"""

import json
from pathlib import Path
import sys

PACKAGE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PACKAGE))

from robot_operator.catalog import load_catalog  # noqa: E402

DEMO_CONFIG = PACKAGE / 'config' / 'demo_robot.yaml'
DEMO_CATALOG = PACKAGE / 'web' / 'src' / 'demo' / 'demoCatalog.json'


def demo_catalog_text() -> str:
    """Return the demo catalog JSON, pretty-printed."""
    return json.dumps(json.loads(load_catalog(str(DEMO_CONFIG)).to_json()), indent=1,
                      sort_keys=True) + '\n'


if __name__ == '__main__':
    DEMO_CATALOG.write_text(demo_catalog_text(), encoding='utf-8')
    print(f'wrote {DEMO_CATALOG}')
