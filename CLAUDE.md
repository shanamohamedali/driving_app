# Povaam (driver booking app)

Brand: **Povaam**, tagline "Let's go" (Malayalam for "let's go"). The logo is drawn in `scripts/make-icons.mjs`; run `node scripts/make-icons.mjs` after changing it.

On-demand acting drivers for Kerala. A driver drives the customer's own car, booked by the hour. This is an npm workspaces monorepo:

- `apps/api`: Fastify and node:sqlite, run directly by Node 24+.
- `apps/customer`, `apps/driver`, `apps/admin`: React PWAs.
- `apps/web`: the public website.
- `packages/shared`.

See README.md for how it works.

- Commit or push only when the user asks.
- The GitHub repo is public. Never commit `.env`, `.db` files, `deploy.md`, server addresses, passwords or keys.

## Deployment

The app runs on a shared course server used by about 15 students. **The server address and login are in `deploy.md` in the project root, which is kept out of git.** The user has other apps on this server: `tuition` runs on port 4000, and port 4001 is kept for `quickbill`. Never touch them.

| | |
|---|---|
| App name | `driverbooking` |
| Port | 4002 (127.0.0.1 only) |
| Address | https://driverbooking-shaanamohamedali.dhilber.in |
| Code | `~/apps/driverbooking/` (git clone of this repo) |
| Database | `~/data/driverbooking/driverbooking.db` |
| Backups | `~/data/driverbooking/backups/` (cron at 21:35 UTC, keeps 14 days) |
| Settings and secrets | `~/.config/driverbooking.env` (chmod 600) |
| Service | `~/.config/systemd/user/driverbooking.service` (copy of `deploy/driverbooking.service`) |

The API serves the website at `/`, the apps at `/app/`, `/driver/` and `/admin/`, and itself at `/api/` (see `apps/api/src/frontends.ts`). The Vite production builds use those base paths.

These settings go in `~/.config/driverbooking.env`: `PORT=4002`, `HOST=127.0.0.1`, `NODE_ENV=production`, `DB_PATH`, `GOOGLE_CLIENT_ID` and `ADMIN_EMAILS`. For password reset emails, also `MAIL_TRANSPORT=smtp`, `SMTP_USER` (the Gmail address) and `SMTP_PASS` (a Gmail app password). The user puts `SMTP_PASS` in themselves; never ask for it or print it. Never set `DEV_LOGIN` there: the API refuses to start with it on in production.

**To update** after pushing to GitHub, run this from the user's computer. The address is in `deploy.md`.

```
ssh <user>@<server> "bash ~/apps/driverbooking/deploy/deploy.sh"
```

That script runs `git pull`, `npm ci`, `npm run build` and `systemctl --user restart driverbooking`, then checks `/api/health`. To see the logs, run `journalctl --user -u driverbooking -n 50 --no-pager`.

**Server rules:**

1. No sudo or root. Never run `sudo`, `apt` or `npm install -g`. If something needs root, stop and tell the user to ask the instructor.
2. Stay inside the home folder. Never read, change, stop or kill anything you didn't create. Other students' apps, and the user's other apps, run on this server.
3. Listen on 127.0.0.1 only, on a port from 4000–4099. Never use 0.0.0.0, and never a port outside this range, including for test runs.
4. Don't touch the web server, firewall or DNS.
5. Keep secrets out of git and out of this file. They go only in `~/.config/driverbooking.env`.
6. Keep the app running with `systemctl --user`, not pm2, nohup, screen or `&`.
7. Commands over ssh must be non-interactive. To create a file on the server, write it locally and copy it with `scp`. Don't use heredocs inside `ssh "..."`.
