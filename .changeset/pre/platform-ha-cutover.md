---
"zelavis": minor
---

Move a Platform onto replicated storage with `zelavis ha cutover`. It checks the copy before switching and returns to the original data if any step fails. Example Pacemaker and DRBD configuration for a second Platform server is in the repository under `distribution/ha`. You set up and test that failover yourself.
