# Vinayak Tiffin Service

Lunch ordering website for the office. Customers order tomorrow's lunch before the cutoff time; the admin sets the menu, sees orders and tracks cash.

- **Customer page:** `https://<username>.github.io/<repo>/`
- **Admin dashboard:** `https://<username>.github.io/<repo>/#admin` (default PIN **1234** — change it in Settings)

## Files

| File | What it is |
|---|---|
| `index.html` | Page layout (customer page + admin dashboard) |
| `style.css` | Design, mobile first |
| `script.js` | All the page logic. **Paste your Apps Script URL at the top.** |
| `Code.gs` | Google Sheets backend. Paste into Apps Script, not needed on GitHub. |

## Setup (one time, about 10 minutes)

### 1. Create the Google Sheet
1. Go to sheets.google.com → **Blank spreadsheet**. Name it **Vinayak Tiffin**.
2. Menu **Extensions → Apps Script**.
3. Delete the code there, paste all of `Code.gs`, tap **Save**.

### 2. Run setup once
1. In Apps Script, choose the function **setup** in the top bar and tap **Run**.
2. Google asks for permission → **Review permissions** → pick your account → **Advanced** → **Go to project (unsafe)** → **Allow**. (It's your own script, so this is safe.)
3. Back in the Sheet you'll see 3 tabs: **Menu**, **Orders**, **Settings**.

### 3. Publish it as a web app
1. In Apps Script: **Deploy → New deployment**.
2. Click the gear ⚙ → **Web app**.
3. Execute as: **Me**. Who has access: **Anyone**.
4. **Deploy** → copy the **Web app URL** (starts with `https://script.google.com/macros/s/…/exec`).

### 4. Connect the website
1. Open `script.js`, find `PASTE_YOUR_WEB_APP_URL_HERE` near the top, and replace it with the URL.
2. Upload / push the files to GitHub and turn on **Settings → Pages → main → /(root)**.

### 5. First use
1. Open `…/#admin`, log in with **1234**.
2. **Settings:** change the PIN and set the cutoff time.
3. **Menu:** pick tomorrow's date, add items and prices, **Save menu**.
4. Open the customer page and place a test order.

## If you change Code.gs later
**Deploy → Manage deployments → ✏ Edit → Version: New version → Deploy.** The URL stays the same.

## Rules built in
- Customers can only order for **tomorrow**, and only **before the cutoff time** today.
- One order per mobile number per day. Ordering again with the same number lets them **modify** or **cancel** until the cutoff.
- Cash only — admin taps **Mark paid** when cash is received.
- No OTP: anyone who knows a mobile number can see that number's orders.
