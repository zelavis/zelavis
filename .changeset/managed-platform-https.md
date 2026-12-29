---
"zelavis": patch
---

Managed Platform HTTPS now answers ACME HTTP-01 challenges at the public hostname and gives the installed Traefik service access to staged keys. Default Linux installations automatically renew active managed ACME certificates and reload them in Traefik.
