```json
{ "id": "CONSTRAINT-ENVIRONMENTS", "kind": "constraint", "title": "Agents never touch production data or credentials", "confidence": "verified", "provenance": "INITIAL-AUDIT SF-016; software-factory/src/security/environment.ts", "version": 1, "tags": ["security", "database", "environment", "production"], "updated": "2026-12-28" }
```
The developer's root `.env` currently points `DATABASE_URL` at the production
Hostinger MySQL. The factory never loads that file and refuses to start if
application credentials (DATABASE_URL, JWT secrets, RESEND_API_KEY, …) are in
its environment. Browser agents may only open origins in SF_ALLOWED_ORIGINS
(local / preview). Test data is synthetic.
