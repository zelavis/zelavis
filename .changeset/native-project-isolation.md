---
"zelavis": patch
"@zelavis/ui": patch
---

New bundled Zelavis Apps now prefer Firecracker on a qualified host, then Hardened Linux, then standard process execution. Existing Projects keep their stored isolation mode through a Platform update. Compatible process-mode Apps can opt into a scheduled Firecracker migration with verification before cutover.
