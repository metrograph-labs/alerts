# SPDX-License-Identifier: GPL-3.0-or-later
"""A fake of the module pubsub.pub for the tests of the bridge.

As PyPubSub, it keeps weak references to its listeners. Thus a test fails when the bridge does not keep its listeners.
"""

import threading
import weakref

_lock = threading.Lock()
_listeners = {}


def subscribe(listener, topic):
    ref = weakref.WeakMethod(listener) if hasattr(listener, "__self__") else weakref.ref(listener)
    with _lock:
        _listeners.setdefault(topic, []).append(ref)
    return listener, True


def sendMessage(topic, **kwargs):  # pylint: disable=invalid-name
    with _lock:
        refs = list(_listeners.get(topic, []))
    for ref in refs:
        listener = ref()
        if listener is not None:
            listener(**kwargs)
