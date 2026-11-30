# The CAP messages with no info block

The tests of AL-251 use these made-up messages. The sender, the identifiers and the times are not real. The zone code `TXZ251` has the form of a public zone of Texas.

- `advisory.xml` is a tsunami advisory with one info block.
- `update.xml` is an update with no info block. It references the advisory and one earlier message.
- `cancel.xml` is a cancel with no info block. It references the advisory.
- `alert.xml` is an alert with no info block and no reference.

CAP 1.2 permits a message with no info block. On 2026-11-30 a tsunami center sent an update of this form.
