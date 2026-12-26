---
"zelavis": patch
---

Update Effect to 4.2.1. Schedules without a time zone now keep their local time when the clocks change.

Sagas on `db.workflowEngine` are safer to stop and replay:

- An interrupted saga stays interrupted after a restart. Before, its completed steps could be undone and the saga then run to the end.
- Shutting down no longer undoes the steps of a running saga, and each step is undone once however often the saga was replayed.
- A step cut off because the saga was woken runs again instead of failing the saga.
- Starting the same execution several times at once runs it once, and every saga waiting on the same child is woken.
- Dates and error classes in payloads and results come back as such after a restart, instead of as plain JSON.
- An interrupt no longer reverses a saga that finishes on its own.

Key/value namespaces have a new `keys` read, which lists every live key at one moment.
