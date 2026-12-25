---
"@mark1russell7/alerts": patch
---

An alert call can ask for the key 1 as the acknowledgment. The new switch `callAck` of the configuration turns it on for each channel with the new field `ackKey`. New exports: `ackPress`, `ackChannels`, `takesAckPress`, `ACK_PRESS_SYSTEM` and `ACK_PRESS_TEXT`.
