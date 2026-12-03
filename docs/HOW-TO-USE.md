# How to use Exoid Smart Quote

App: https://exoidrobotics.github.io/exoid-smart-quote/

## 1. One-time setup (about 15 minutes, only the owner can do this)

Your quotes, catalog, prices and bank details live in **a private Google Sheet in your Google account**. Nothing sensitive is in the public repo.

1. **Create the Sheet.** In Google Sheets create a blank spreadsheet called `Exoid Smart Quote data`. Do not share it with anyone.
2. **Add the script.** In the Sheet choose **Extensions › Apps Script**.
   - Delete the sample code in `Code.gs` and paste in the contents of [`apps-script/Code.gs`](../apps-script/Code.gs).
   - Click **+** next to *Files* › **Script** and add `Auth`, `Store` and `Setup` the same way, pasting [`Auth.gs`](../apps-script/Auth.gs), [`Store.gs`](../apps-script/Store.gs) and [`Setup.gs`](../apps-script/Setup.gs).
   - Click **+** › **HTML**, name it `SetupDialog`, and paste [`SetupDialog.html`](../apps-script/SetupDialog.html).
   - Open **Project Settings** (gear icon), tick **Show "appsscript.json" manifest file in editor**, go back to *Editor*, open `appsscript.json` and paste [`appsscript.json`](../apps-script/appsscript.json) over it.
   - Click **Save** (disk icon).
3. **Set your password.** Go back to the Sheet and reload the page. A new **Exoid** menu appears.
   - **Exoid › 1. Set up the sheets.** Google asks you to authorize the script (Advanced › Go to project › Allow). That is normal: it is your own script.
   - **Exoid › 2. Add a user or change a password.** Enter your user code, your name and a password of **at least 10 characters** (a long phrase is best). The password is hashed on the spot; it is never stored, shown or sent to anyone else.
4. **Deploy it.** In the Apps Script editor: **Deploy › New deployment › type: Web app.**
   - *Execute as:* **Me**. *Who has access:* **Anyone**.
   - Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).
   - "Anyone" only means the page can reach the script. Every request still needs a sign-in token, and nothing is returned without one.
5. **Send the URL to Claude** (or paste it into `js/config.js` as `API_URL`). The URL is not a secret. After that the site uses your Sheet instead of the demo.
6. **Turn on backups.** In the Sheet: **Exoid › Turn on daily backups.** A dated copy of the whole Sheet goes into your Drive folder *Exoid Smart Quote backups* every night; the newest 30 are kept.
7. **Load your data.** Open the site, sign in, and on the first-run screen choose `exoid-initial-data.json`. Everyone sees the same catalog and quotes from then on.
8. **Add your team.** For each person: **Exoid › 2. Add a user or change a password.** Give each their own code and password. **Exoid › 3** lists the codes, **Exoid › 4** removes one (they are signed out immediately).

### Check it is locked down (no password shared)

```bash
node tests/live-check.mjs https://script.google.com/macros/s/YOUR_ID/exec YOUR_USER_CODE
```

It tries to read data with no token, a made-up token and a wrong password (all must be refused), then asks for your password with hidden typing and checks that sign-in works and that a signed-out token stops working. The password is never printed or stored.

## 2. Making a quote (about 10 minutes)

1. **Quotes › + New quote.**
2. **Project:** client, project, who prepared it.
3. **Scope:** tick the systems in this job. They become the rows of the Bill of Quantities.
4. **Quantities:** one system at a time. Apply a package or add items from the catalog, then set quantities. Tick **Device** on products that count as a device; labor in *man-outlet* or *man-device* then follows their total. Mobilization lines can be multiplied by days.
5. **Pricing:** OCM and CP, a discount, or round the total down.
6. **Payment:** pick a schedule (it must total 100%).
7. **Review:** check the warnings, download the PDFs, then **Mark as sent**. That freezes what the client received. Further changes go into a new revision.

Prices already in a saved quote never change when the catalog changes.

## 3. Backup and restore

- **Automatic:** a dated copy of the Sheet every night in Drive (*Exoid Smart Quote backups*), and a copy before every import.
- **Manual:** **Exoid › Back up now** in the Sheet, or **Settings › Backup & import › Download backup** in the app (one JSON file with everything).
- **Restore from a Drive copy:** open the backup copy in Drive, then copy its tabs back, or use it as your new Sheet (redo steps 2 to 5 for the new Sheet).
- **Restore from a JSON backup:** **Settings › Backup & import › Choose JSON file.** Settings, catalog and packages in the file replace the current ones; quotes are added or updated.

## 4. Changing the password or adding people

**Exoid › 2. Add a user or change a password.** Using an existing code with a new password replaces the old password.
There is no lockout, so use a long password. A failed sign-in just waits about a second.

## 5. Updating the script (after Claude changes `apps-script/`)

Paste the new file contents over the old ones, then **Deploy › Manage deployments › pencil icon › Version: New version › Deploy.** The URL stays the same.

## 6. Updating the app

The app updates itself when changes are pushed to `main`. The top bar shows the build number. If it is old, press **Ctrl+Shift+R**.
