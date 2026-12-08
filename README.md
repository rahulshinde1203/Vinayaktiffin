# Vinayak Tiffin Service

Lunch ordering website for the office. Customers order tomorrow's lunch before the cutoff time; the admin sets the menu, sees orders and tracks cash.

Runs on your own Ubuntu server: **Nginx → Node.js (Express) → MySQL**.

## Files

| File | What it is |
|---|---|
| `index.html`, `style.css`, `script.js` | The website (customer page + admin dashboard at `#admin`) |
| `server/server.js` | API server: serves the website and `/api` |
| `server/schema.sql` | MySQL tables |
| `server/install.sh` | One-time setup: database, service, Nginx |
| `server/update.sh` | Pull new code from GitHub and restart |
| `server/.env` | Database password etc. Created by install.sh, never committed |

## Install (one time)

Needs Ubuntu with **Nginx, MySQL 8 (or MariaDB 10.5+) and Node.js 18+** already installed.

```bash
sudo git clone -b ubuntu-mysql https://github.com/rahulshinde1203/Vinayaktiffin.git /var/www/vinayaktiffin
cd /var/www/vinayaktiffin && sudo bash server/install.sh
```

The script:
1. Creates the MySQL database `vinayak_tiffin` and user `vinayak` with a random password.
2. Writes `server/.env` and installs Node packages.
3. Runs the app as a system service `vinayak-tiffin` on port 3107 (starts on boot, restarts if it crashes).
4. Points Nginx at it — port **80**, or **8080** if other websites already use this Nginx.

At the end it prints the address, e.g. `http://YOUR_SERVER_IP` and `http://YOUR_SERVER_IP/#admin` (PIN **1234** — change it in Settings).

## Update after code changes

```bash
cd /var/www/vinayaktiffin && sudo bash server/update.sh
```

## Useful commands

| What | Command |
|---|---|
| Is it running? | `sudo systemctl status vinayak-tiffin` |
| See errors | `sudo journalctl -u vinayak-tiffin -n 50` |
| Restart | `sudo systemctl restart vinayak-tiffin` |
| Open the database | `sudo mysql vinayak_tiffin` |
| Backup | `sudo mysqldump vinayak_tiffin > tiffin-backup-$(date +%F).sql` |
| Forgot admin PIN | `sudo mysql vinayak_tiffin -e "DELETE FROM settings WHERE k='pin_hash'" && sudo systemctl restart vinayak-tiffin` (PIN goes back to 1234) |

## Rules built in
- Customers can only order for **tomorrow**, and only **before the cutoff time** today (India time).
- One order per mobile number per day; they can **modify** or **cancel** until the cutoff.
- Cash only — admin taps **Mark paid** when cash is received.
- Admin needs the PIN; 10 wrong PINs lock admin for 15 minutes.
- No OTP: anyone who knows a mobile number can see that number's orders.

## Adding a domain later
Point the domain's A record at the server IP, change `server_name _;` in `/etc/nginx/sites-available/vinayak-tiffin` to your domain, then run `sudo certbot --nginx -d yourdomain.com` for free HTTPS.
