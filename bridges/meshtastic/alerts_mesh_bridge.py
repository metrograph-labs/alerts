#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""The two link programs of the mesh channel for a Meshtastic home node (AL-41-bridge).

The mesh channel of the alert system starts two programs (the section "The mesh link of a copy" of docs/CONTRACTS.md):

- `listen` operates until the runtime stops it. It holds the one connection to the home node, and it writes the text of
  each message of its channel on one line of stdout. It also opens the control socket for `send`.
- `send` gets the text of one frame as its last argument. It gives the text to `listen` through the control socket, and
  it exits with the code 0 when the home node has the text.

Only `listen` connects to the radio. Two connections to one serial port take the bytes of each other.

This file imports the Meshtastic library (GPL-3.0), thus it has the license GPL-3.0-or-later. The alert system (MIT)
starts it as a separate program, and it imports no code of this folder.

The exit codes: 0 is a pass, 1 is a failure, 2 is a bad argument. A message names no path, no host and no text.
"""

from __future__ import annotations

import argparse
import inspect
import os
import signal
import socket
import socketserver
import sys
import threading
from typing import Any, Callable, Optional, Sequence

EXIT_OK = 0
EXIT_FAIL = 1
EXIT_USAGE = 2

# The most bytes of one line on the control socket. A frame has 200 bytes or fewer (protocol.ts), and a Meshtastic text
# payload holds approximately 230 bytes.
MAX_TEXT_BYTES = 233

# The time limit of one exchange on the control socket, in seconds. The runtime stops `send` after 10 seconds.
CONTROL_TIMEOUT_S = 8.0

LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")


class UsageError(Exception):
    """A bad argument. Its message names no value."""


def warn(message: str) -> None:
    print(f"alerts-mesh-bridge: {message}", file=sys.stderr, flush=True)


# ----------------------------------------------------------------------------------------------------------------------
# The control endpoint: a socket file on POSIX, or a port on the loopback host (`127.0.0.1:PORT`).


def parse_control(value: str) -> tuple[str, Any]:
    """This function gives ("unix", path) or ("tcp", (host, port)) for the value of --control."""
    if value == "":
        raise UsageError("the control endpoint is empty")
    host, sep, port = value.rpartition(":")
    if sep and port.isdigit() and host != "":
        host = host.strip("[]")
        if host not in LOCAL_HOSTS:
            raise UsageError("the control port is not on the loopback host")
        number = int(port)
        if not 0 < number < 65536:
            raise UsageError("the control port is not between 1 and 65535")
        return ("tcp", (host, number))
    if not hasattr(socket, "AF_UNIX"):
        raise UsageError("this system has no socket files: give the control endpoint as 127.0.0.1:PORT")
    return ("unix", value)


def check_text(text: str) -> None:
    if text == "":
        raise UsageError("the text is empty")
    if "\n" in text or "\r" in text:
        raise UsageError("the text has a line end")
    if len(text.encode("utf-8")) > MAX_TEXT_BYTES:
        raise UsageError(f"the text has more than {MAX_TEXT_BYTES} bytes")


# ----------------------------------------------------------------------------------------------------------------------
# send


def send(control: str, text: str) -> int:
    kind, address = parse_control(control)
    check_text(text)
    family = socket.AF_UNIX if kind == "unix" else (socket.AF_INET6 if ":" in address[0] else socket.AF_INET)
    try:
        with socket.socket(family, socket.SOCK_STREAM) as sock:
            sock.settimeout(CONTROL_TIMEOUT_S)
            sock.connect(address)
            sock.sendall(text.encode("utf-8") + b"\n")
            sock.shutdown(socket.SHUT_WR)
            reply = b""
            while not reply.endswith(b"\n"):
                chunk = sock.recv(64)
                if not chunk:
                    break
                reply += chunk
    except OSError:
        warn("the program listen does not answer on the control endpoint")
        return EXIT_FAIL
    if reply.strip() == b"ok":
        return EXIT_OK
    warn("the home node did not take the text")
    return EXIT_FAIL


# ----------------------------------------------------------------------------------------------------------------------
# listen


def open_interface(radio_port: Optional[str], radio_host: Optional[str]) -> Any:
    """This function opens the one connection to the home node with the Meshtastic library."""
    if radio_host is not None:
        from meshtastic.tcp_interface import TCPInterface

        host, sep, port = radio_host.rpartition(":")
        if sep and port.isdigit() and host != "":
            return make(TCPInterface, host.strip("[]"), portNumber=int(port))
        return make(TCPInterface, radio_host)
    from meshtastic.serial_interface import SerialInterface

    return make(SerialInterface, radio_port)


def make(cls: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    # The node list is not necessary, and it makes the start slow. Older versions of the library do not know the option.
    try:
        if "noNodes" in inspect.signature(cls).parameters:
            kwargs["noNodes"] = True
    except (TypeError, ValueError):
        pass
    return cls(*args, **kwargs)


class Bridge:
    """The state of the program listen: the interface, the channel and the end of the program."""

    def __init__(self, interface: Any, channel: int, out: Any) -> None:
        self.interface = interface
        self.channel = channel
        self.out = out
        # One lock for the writes to the radio, and one for the lines of stdout.
        self.radio_lock = threading.Lock()
        self.out_lock = threading.Lock()
        self.ended = threading.Event()
        self.code = EXIT_OK

    def write(self, text: str) -> bool:
        with self.radio_lock:
            if self.ended.is_set():
                return False
            try:
                self.interface.sendText(text, channelIndex=self.channel)
                return True
            except Exception:  # pylint: disable=broad-except
                warn("the home node did not take a text")
                return False

    def on_text(self, packet: Any, interface: Any = None) -> None:  # pylint: disable=unused-argument
        if not isinstance(packet, dict):
            return
        if int(packet.get("channel", 0) or 0) != self.channel:
            return
        decoded = packet.get("decoded")
        text = decoded.get("text") if isinstance(decoded, dict) else None
        if not isinstance(text, str) or text == "" or "\n" in text or "\r" in text:
            return
        with self.out_lock:
            if self.ended.is_set():
                return
            try:
                self.out.write(text + "\n")
                self.out.flush()
            except (OSError, ValueError):
                self.end(EXIT_FAIL)

    def on_lost(self, interface: Any = None) -> None:  # pylint: disable=unused-argument
        warn("the connection to the home node is lost")
        self.end(EXIT_FAIL)

    def end(self, code: int) -> None:
        if not self.ended.is_set():
            self.code = code
            self.ended.set()


def control_server(kind: str, address: Any, bridge: Bridge) -> socketserver.BaseServer:
    class Handler(socketserver.StreamRequestHandler):
        timeout = CONTROL_TIMEOUT_S

        def handle(self) -> None:
            try:
                line = self.rfile.readline(MAX_TEXT_BYTES + 2)
                text = line.decode("utf-8").rstrip("\n")
                check_text(text)
            except (OSError, UnicodeDecodeError, UsageError):
                self.wfile.write(b"fail\n")
                return
            self.wfile.write(b"ok\n" if bridge.write(text) else b"fail\n")

    if kind == "unix":
        if os.path.exists(address):
            # An old socket file of a stopped listen. A live listen answers, thus a second listen does not start.
            probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                probe.connect(address)
                raise RuntimeError("another program listen holds the control endpoint")
            except OSError:
                os.unlink(address)
            finally:
                probe.close()
        previous = os.umask(0o177)
        try:
            server: socketserver.BaseServer = socketserver.ThreadingUnixStreamServer(address, Handler)
        finally:
            os.umask(previous)
        os.chmod(address, 0o600)
    else:
        class TCPServer(socketserver.ThreadingTCPServer):
            address_family = socket.AF_INET6 if ":" in address[0] else socket.AF_INET
            allow_reuse_address = False

        server = TCPServer(address, Handler)
    server.daemon_threads = True  # type: ignore[attr-defined]
    return server


def listen(radio_port: Optional[str], radio_host: Optional[str], channel: int, control: str) -> int:
    kind, address = parse_control(control)
    if not 0 <= channel <= 7:
        raise UsageError("the channel index is not between 0 and 7")
    from pubsub import pub

    try:
        interface = open_interface(radio_port, radio_host)
    except Exception:  # pylint: disable=broad-except
        warn("the connection to the home node did not open")
        return EXIT_FAIL
    bridge = Bridge(interface, channel, sys.stdout)
    # PyPubSub keeps weak references to its listeners. The bridge keeps the two methods alive until the end.
    listeners = (bridge.on_text, bridge.on_lost)
    pub.subscribe(listeners[0], "meshtastic.receive.text")
    pub.subscribe(listeners[1], "meshtastic.connection.lost")

    try:
        server = control_server(kind, address, bridge)
    except (OSError, RuntimeError):
        warn("the control endpoint did not open")
        close_quietly(interface)
        return EXIT_FAIL
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()

    def stop(_signum: int, _frame: Any) -> None:
        bridge.end(EXIT_OK)

    for name in ("SIGTERM", "SIGINT", "SIGHUP"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), stop)

    try:
        while not bridge.ended.wait(1.0):
            pass
    finally:
        server.shutdown()
        server.server_close()
        if kind == "unix":
            try:
                os.unlink(address)
            except OSError:
                pass
        close_quietly(interface)
    return bridge.code


def close_quietly(interface: Any) -> None:
    try:
        interface.close()
    except Exception:  # pylint: disable=broad-except
        pass


# ----------------------------------------------------------------------------------------------------------------------
# The arguments


class Parser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:  # type: ignore[override]
        raise UsageError("bad arguments")


def parse(argv: Sequence[str]) -> argparse.Namespace:
    parser = Parser(prog="alerts_mesh_bridge.py", description="The link programs of the mesh channel for a Meshtastic node.")
    commands = parser.add_subparsers(dest="command", required=True, parser_class=Parser)
    to_send = commands.add_parser("send", help="Give one text to the program listen.")
    to_send.add_argument("--control", required=True, help="The control endpoint: a socket file, or 127.0.0.1:PORT.")
    to_send.add_argument("text", help="The text of one frame. The runtime adds it as the last argument.")
    to_listen = commands.add_parser("listen", help="Hold the connection to the home node, and write each text on one line.")
    radio = to_listen.add_mutually_exclusive_group()
    radio.add_argument("--port", dest="radio_port", help="The serial device of the home node. The default finds one node.")
    radio.add_argument("--host", dest="radio_host", help="The host of a home node on the network, with an optional :PORT.")
    to_listen.add_argument("--channel", type=int, default=0, help="The channel index of the mesh channel. The default is 0.")
    to_listen.add_argument("--control", required=True, help="The control endpoint: a socket file, or 127.0.0.1:PORT.")
    return parser.parse_args(list(argv))


def main(argv: Sequence[str]) -> int:
    try:
        args = parse(argv)
        if args.command == "send":
            return send(args.control, args.text)
        return listen(args.radio_port, args.radio_host, args.channel, args.control)
    except UsageError as error:
        warn(str(error))
        return EXIT_USAGE


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
