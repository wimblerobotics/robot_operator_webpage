# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
"""Pick the address the web page and foxglove_bridge listen on.

`auto` binds to this machine's address inside the configured subnet (for
example the home Wi-Fi), not to every interface (a robot computer often also
has docker0, a USB Ethernet link or a VPN). Without an address in the subnet
it falls back to loopback, which fails safe: nothing outside the machine can
connect.
"""

from __future__ import annotations

import ipaddress
import json
import subprocess

LOOPBACK = '127.0.0.1'


def host_ipv4_addresses() -> list[str]:
    """Return this machine's IPv4 addresses (from `ip -j -4 addr`)."""
    try:
        out = subprocess.run(['ip', '-j', '-4', 'addr', 'show'], capture_output=True,
                             text=True, check=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [a['local'] for iface in json.loads(out or '[]')
            for a in iface.get('addr_info', []) if 'local' in a]


def resolve_bind_address(address: str, subnet: str,
                         addresses: list[str] | None = None) -> tuple[str, str | None]:
    """Return (address to bind, warning or None).

    Args:
        address: 'auto', or an explicit address that is returned unchanged.
        subnet: subnet searched when address is 'auto', e.g. 192.168.1.0/24.
        addresses: candidate addresses (default: this machine's).
    """
    if address != 'auto':
        return address, None
    net = ipaddress.ip_network(subnet, strict=False)
    if addresses is None:
        addresses = host_ipv4_addresses()
    for a in addresses:
        if ipaddress.ip_address(a) in net:
            return a, None
    return LOOPBACK, (f'no address in {subnet} (have {addresses}); the bridge listens '
                      f'on {LOOPBACK} only. Pass address:=<ip> to override.')
