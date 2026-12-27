---
"zelavis": patch
---

Stopping the Platform while it moves a Project after a failover now waits for that step. Before, the new standby could still be prepared and written to disk after the Platform had reported itself closed.
