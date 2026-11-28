# SPDX-License-Identifier: GPL-3.0-or-later
"""A fake of meshtastic.serial_interface for the tests of the bridge. The test computer has no node, thus it fails."""


class SerialInterface:  # pylint: disable=too-few-public-methods
    def __init__(self, devPath=None, debugOut=None, noProto=False, connectNow=True, noNodes=False, timeout=300):  # pylint: disable=too-many-arguments,unused-argument
        raise OSError("no serial node")
