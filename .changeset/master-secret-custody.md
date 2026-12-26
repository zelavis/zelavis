---
"zelavis": minor
---

Keep the master secret outside the data directory without any setup, export it for recovery and rotate it with `zelavis master-secret`. If you are locked out and have no working email, stop the Platform and run `zelavis recover-owner` on the server to set a new owner password.
