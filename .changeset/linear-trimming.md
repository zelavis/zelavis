---
"zelavis": patch
"@zelavis/ui": patch
---

Answer requests with very long runs of `/` or `.` in the path or Host header at once. Trimming them took quadratic time, so a single 15 KB request, sent without signing in, held the whole process for a third of a second.
