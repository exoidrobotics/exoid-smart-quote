# Apps Script backend

One file, `Exoid.gs`, pasted into the Apps Script editor of **your private Google Sheet** (Extensions › Apps Script).
Step-by-step instructions are in [`docs/HOW-TO-USE.md`](../docs/HOW-TO-USE.md).

| Section in `Exoid.gs` | What it does |
|---|---|
| 1. Request router | Web app entry (`doGet`, `doPost`). Every action except `login` checks the session token first; GET returns no data. |
| 2. Passwords and sessions | PBKDF2-SHA256 hashing (salt + iteration count in Script Properties), login, random session tokens (only a hash is kept), logout. |
| 3. Storage and actions | Reads and writes the Sheet: quotes (chunked JSON, 40,000 characters per cell), catalog, packages, settings, revisions, import/export. |
| 4. Owner tools and backups | The **Exoid** menu in the Sheet: set up tabs, add a user, change a password, daily backups, and the masked password dialog. Not reachable from the web. |

`appsscript.json` is optional (time zone and runtime); the web app access setting is chosen when you deploy.
No passwords, hashes, IDs or URLs are in these files. `npm test` runs them locally against a simulated Google environment.
