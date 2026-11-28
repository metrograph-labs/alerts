# SPDX-License-Identifier: GPL-3.0-or-later
"""A fake of meshtastic.tcp_interface for the tests of the bridge.

The fake connects to the fake radio of the test, and it uses one JSON object on each line:

- `sendText` writes {"text": ..., "channel": ...}. This is a text from the home node to the mesh.
- Each line from the fake radio is a MeshPacket dictionary. The fake publishes it on `meshtastic.receive.text`.
- The end of the connection publishes `meshtastic.connection.lost`, as the library does.
"""

import json
import socket
import threading

from pubsub import pub

DEFAULT_TCP_PORT = 4403


class TCPInterface:  # pylint: disable=too-few-public-methods
    def __init__(self, hostname, debugOut=None, noProto=False, connectNow=True, portNumber=DEFAULT_TCP_PORT, noNodes=False, timeout=300):  # pylint: disable=too-many-arguments,unused-argument
        self.no_nodes = noNodes
        self._closed = False
        self._sock = socket.create_connection((hostname, portNumber), timeout=5)
        self._sock.settimeout(None)
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._reader.start()

    def _read(self):
        buffer = b""
        while True:
            try:
                chunk = self._sock.recv(4096)
            except OSError:
                chunk = b""
            if not chunk:
                break
            buffer += chunk
            while b"\n" in buffer:
                line, buffer = buffer.split(b"\n", 1)
                if line.strip():
                    pub.sendMessage("meshtastic.receive.text", packet=json.loads(line), interface=self)
        if not self._closed:
            pub.sendMessage("meshtastic.connection.lost", interface=self)

    def sendText(self, text, destinationId="^all", wantAck=False, wantResponse=False, onResponse=None, channelIndex=0, **kwargs):  # pylint: disable=invalid-name,too-many-arguments,unused-argument
        line = json.dumps({"text": text, "channel": channelIndex, "noNodes": self.no_nodes}) + "\n"
        self._sock.sendall(line.encode("utf-8"))
        return {"id": 1}

    def close(self):
        self._closed = True
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._sock.close()
