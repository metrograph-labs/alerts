# The Meshtastic bridge of the mesh channel

This folder holds the two link programs of the mesh channel for a Meshtastic home node (AL-41-bridge). The section "The mesh link of a copy" of `docs/CONTRACTS.md` tells the contract of the two programs.

## License

- `alerts_mesh_bridge.py` imports the Meshtastic library. The library has the license GPL-3.0.
- Thus this folder has the license GPL-3.0-or-later (`LICENSE`). The other code of this repository has the license MIT.
- The runtime starts the bridge as a separate program. No package of this repository imports a file of this folder.

## Install

1. Install the Python version that the Meshtastic library needs on the computer of the home node.
2. Install the library with `pip install meshtastic`.
3. Connect the home node to the computer with USB. A node on the network is also correct.

## The two programs

- `listen` holds the one connection to the home node. It writes the text of each message of its channel on one line of its output.
- `send` gives the text of one frame to `listen` through the control endpoint. It exits with the code 0 when the home node has the text.
- Only `listen` connects to the radio, because two connections to one serial port take the bytes of each other.
- When `listen` does not operate, `send` exits with the code 1. The channel sends the frame again later.
- When the connection to the node stops, `listen` exits with the code 1. The worker `mesh` starts it again after its backoff.
- A stop of the runtime ends `listen` with the code 0.

## The arguments

- `--control`: the control endpoint. Give the same value to the two programs.
- `--port`: the serial device of the home node, for `listen`. Without `--port` and `--host`, the library finds one node.
- `--host`: the host of a node on the network, for `listen`, with an optional port. The default port is 4403.
- `--channel`: the index of the channel of the bed node, from 0 to 7, for `listen`. The default is 0.
- `listen` writes only the texts of that channel, and it writes no text with a line end.

The runtime adds the frame as the last argument of `send`. An example of the field `mesh` of `copy.json`:

```json
{
  "mesh": {
    "node": "bed-node",
    "send": ["python3", "/opt/alerts/bridges/meshtastic/alerts_mesh_bridge.py", "send", "--control", "/run/alerts/mesh.sock"],
    "listen": ["python3", "/opt/alerts/bridges/meshtastic/alerts_mesh_bridge.py", "listen", "--port", "/dev/ttyUSB0", "--channel", "1", "--control", "/run/alerts/mesh.sock"]
  }
}
```

## The control endpoint

- On Linux and macOS, the endpoint is a socket file. `listen` makes the file with the mode `600`, thus only its owner can open it.
- On Windows, the endpoint is a port on the loopback host, for example `127.0.0.1:4404`. Each program of that computer can open the port.
- `listen` refuses an endpoint that a different `listen` holds. It removes an old socket file of a stopped `listen`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The program did its work. |
| 1 | A failure: no `listen`, no connection to the node, or the node did not take the text. |
| 2 | A bad argument. |

A message of the bridge names no path, no host and no text.

## Tests

- `packages/channel-mesh/src/bridge.test.ts` starts the bridge with a fake of the Meshtastic library (`test/fake`).
- The fake connects to a fake radio in the test. The fake radio carries each text to and from the simulated bed node.
- The tests need Python. In CI, a missing Python is a failure.
- A bench test with real radios comes next (AL-41-bench).
