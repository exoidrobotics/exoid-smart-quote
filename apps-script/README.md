# Apps Script backend

Five files, pasted into the Apps Script editor of **your private Google Sheet**. Step-by-step instructions are in
[`docs/HOW-TO-USE.md`](../docs/HOW-TO-USE.md).

| File | What it is |
|---|---|
| `Code.gs` | Web app entry (`doGet`, `doPost`) and the router. Every action except `login` checks the session token first. |
| `Auth.gs` | PBKDF2-SHA256 password hashing (salt + iteration count, in Script Properties), login, sessions, logout. |
| `Store.gs` | Reads and writes the Sheet: quotes (chunked JSON, 40,000 characters per cell), catalog, packages, settings, revisions, import/export. |
| `Setup.gs` | The **Exoid** menu in the Sheet: set up tabs, add a user, change a password, backups. Not reachable from the web. |
| `SetupDialog.html` | The password dialog (masked input). |
| `appsscript.json` | Manifest: runs as you, web app open to anyone with the link (every action still needs a sign-in token). |

No passwords, hashes, IDs or URLs are in these files. Run `npm test` in the repo root to test them locally against a simulated Google environment.
