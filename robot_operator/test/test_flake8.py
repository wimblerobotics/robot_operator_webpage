# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Lint the package with ament's flake8 configuration."""

from ament_flake8.main import main_with_errors
import pytest


@pytest.mark.flake8
@pytest.mark.linter
def test_flake8() -> None:
    # web/ holds the npm tree (node_modules ships stray .py files).
    rc, errors = main_with_errors(argv=['--exclude', 'web'])
    assert rc == 0, \
        'Found %d code style errors / warnings:\n' % len(errors) + \
        '\n'.join(errors)
