---
"zelavis": patch
"@zelavis/ui": patch
---

Keep dashboard work going when the short-lived access token expires. File uploads, Assistant messages, service pages and API Explorer calls now renew the session and send the request again, and the Database page no longer asks a signed-in person to sign in.
