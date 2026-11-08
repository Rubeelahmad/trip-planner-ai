# Go-live runbook: staging, production and CI/CD

Step by step, from buying the domain to a repeatable release. It uses the files in [deploy/](../deploy/) and [.github/workflows/](../.github/workflows/). Setting reference: [DEPLOYMENT.md](DEPLOYMENT.md). The files were written and syntax-checked but **not yet run on a server**: expect to fix small things on the first staging deploy, and treat staging as the place to find them.

## The plan in one picture

| | Staging | Production |
|---|---|---|
| Site | `staging.plantotravel.co` (password protected, `noindex`) | `plantotravel.co` (+ `www` redirects to it) |
| API | `api.staging.plantotravel.co` | `api.plantotravel.co` |
| Deploys | automatically when you push the `staging` branch and CI passes | when you push the `production` branch and CI passes, then you approve it |
| Payments / keys | Paddle **sandbox**, Duffel **test** key, test WhatsApp number | Paddle **live**, Duffel **live**, real WhatsApp |
| Data | its own database, Redis and uploads (throwaway) | its own database, Redis and uploads (backed up daily) |

Both run on **one VPS** to start (a 4 GB / 2 vCPU machine, around $10–25 a month, Ubuntu 24.04, for example Hetzner, DigitalOcean or Contabo). Each environment is its own Docker Compose project, so they share nothing but the machine. Move production to its own server when traffic needs it; nothing here changes except the DNS and the host in the GitHub secrets.

## Before you buy or deploy anything (compulsory)

- [ ] **The deploy pack is pushed to GitHub** (`deploy/`, `.github/workflows/`, the frontend Dockerfile change). The server clones the repo, so anything not pushed does not exist there.
- [ ] **CI is green on `master`** (Actions tab). CD deploys only after CI passes.
- [ ] **ARM compatibility checked.** Done on 2026-10-26: all 96 Python packages resolve as ARM64 wheels, the frontend lockfile has the ARM64 native binaries, and the base images are multi-arch. A full ARM image build was attempted on a Windows PC under emulation and stalled at the first `apt-get` step, so it proves nothing either way: the first staging deploy is the real ARM test.
- [ ] **An SSH key exists on your PC** and the Hetzner account has 2FA on.
- [ ] **Env files are planned, not improvised:** copy [deploy/env/staging.env.example](../deploy/env/staging.env.example) and [production.env.example](../deploy/env/production.env.example). Lines marked `CHANGE-FOR-PROD` are the only ones that differ, so going live later means filling in the production file, not redesigning anything.
- [ ] **`TRUSTED_HOSTS` includes `127.0.0.1,localhost`.** The deploy script and Docker health check call the API on them; without it every deploy looks unhealthy and rolls back.
- [ ] **Never reuse laptop secrets** (`.env`) on the server. Generate new ones.
- [ ] **A spend limit** is set at Groq/OpenAI, and you know staging uses test keys only (Duffel test, Paddle sandbox).
- [ ] **Backups plan:** `deploy/backup.sh` scheduled and one copy stored off the server before real data exists.
- [ ] **SEO guard:** staging is `noindex` (Caddy header) and `NEXT_PUBLIC_SITE_URL` is the staging URL, so it cannot be indexed. The in-app production-only rule is built before launch.

## Cheapest path from staging to production

1. **Start:** one Hetzner CAX11 (about $7.6 a month) runs both stacks; staging is stopped when not testing (`docker compose -p ptt-staging stop`).
2. **Go live:** fill in `production.env` from the template, run `./deploy/deploy.sh production`, point `plantotravel.co`, `www` and `api` at the same server. No new server is needed.
3. **When customers depend on it:** move production to its own server (same scripts, new IP in DNS and in the `VPS_HOST` secret) and keep the small one for staging. Change nothing else.

## Step 1. Buy the domain

1. Buy `plantotravel.co`. Turn on WHOIS privacy and auto-renew. Cloudflare Registrar sells at cost and gives you free DNS.
2. Use the registrar's DNS (or Cloudflare). Do the DNS records in step 3, once you have the server's IP.

## Step 2. Prepare the VPS

```bash
# from your PC: copy the setup script to the server and run it once as root
scp deploy/bootstrap.sh root@SERVER_IP:/root/
ssh root@SERVER_IP "bash /root/bootstrap.sh"
# then log in as the deploy user (root login by password is now off)
ssh deploy@SERVER_IP
git clone git@github.com:Rubeelahmad/trip-planner-ai.git /srv/plantotravel/app    # after adding the deploy key below
```

[bootstrap.sh](../deploy/bootstrap.sh) installs Docker and Caddy, creates the `deploy` user, turns on the firewall (only SSH, 80 and 443 are open; 5432, 6379, 8000 and 3000 stay closed), adds 2 GB of swap for the frontend build, disables password logins and creates `/srv/plantotravel`.

The repository is private, so give the server read access: create a **deploy key** (`ssh-keygen -t ed25519` on the server, add the public key in GitHub, Settings, Deploy keys, read-only) and clone with the `git@github.com:...` address.

## Step 3. DNS

Create these A records pointing to the server IP (add AAAA if you use IPv6):

`@`, `www`, `api`, `staging`, `api.staging`.

Wait until they resolve (`nslookup staging.plantotravel.co`). Caddy cannot get certificates before that.

## Step 4. The environment files (secrets never go in git)

Create `/srv/plantotravel/env/staging.env` and `/srv/plantotravel/env/production.env` (permissions `chmod 600`) by copying [deploy/env/staging.env.example](../deploy/env/staging.env.example) and [production.env.example](../deploy/env/production.env.example) and filling in the `CHANGE_ME` values. The table below explains the differences. Generate each secret with `openssl rand -hex 32`. **Use different secrets, passwords and keys for the two environments.**

| Setting | Staging | Production |
|---|---|---|
| `COMPOSE_PROJECT_NAME` | `ptt-staging` | `ptt-prod` |
| `BACKEND_PORT` / `FRONTEND_PORT` | `8100` / `3100` | `8000` / `3000` |
| `ENVIRONMENT` | `staging` | `production` |
| `NEXT_PUBLIC_API_URL` | `https://api.staging.plantotravel.co` | `https://api.plantotravel.co` |
| `NEXT_PUBLIC_SITE_URL` | `https://staging.plantotravel.co` | `https://plantotravel.co` |
| `FRONTEND_BASE_URL`, `PUBLIC_WEB_BASE_URL` | the staging site URL | the production site URL |
| `PUBLIC_API_BASE_URL`, `STORAGE_LOCAL_BASE_URL` | the staging API URL | the production API URL |
| `CORS_ALLOW_ORIGINS` | the staging site URL | `https://plantotravel.co,https://www.plantotravel.co` |
| `TRUSTED_HOSTS` | `api.staging.plantotravel.co` | `api.plantotravel.co` |
| `TRUST_PROXY_HEADERS` | `true` | `true` |
| `POSTGRES_USER` / `POSTGRES_DB` / `POSTGRES_PASSWORD` | `ptt` / `ptt_staging` / a long random value | `ptt` / `ptt_prod` / a different long random value |
| `JWT_SECRET`, `WHATSAPP_TOKEN_ENCRYPTION_KEY` | random | random, different |
| `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` | yours | yours (10+ characters, rotate after first login) |
| `PADDLE_ENVIRONMENT` and keys | `sandbox` | `production` ([PADDLE_GO_LIVE.md](PADDLE_GO_LIVE.md)) |
| `DUFFEL_API_KEY` | `duffel_test_...` | live key |
| `TRAVEL_PAYMENT_PROVIDER` | `sandbox` (to test the checkout without real money) | `none` until a payment arrangement is verified |
| `LEGACY_TOOLS_ENABLED` | `false` (staging should behave like production) | unset |
| `STORAGE_PROVIDER` | `local` (the `uploads` volume) | `s3` or the `uploads` volume with backups |
| `SMTP_*`, `EMAIL_*` | a test mailbox | the domain mailbox (SPF, DKIM, DMARC records) |
| `NEXT_PUBLIC_CONTACT_EMAIL` / `_PHONE` | optional | your real contact details |

Production start-up refuses to run with unsafe settings ([hardening.py](../app/platform/hardening.py)); read its error in the logs if the backend will not start. Staging uses `ENVIRONMENT=staging`, so those checks do not run there: review the staging file by hand against the production one.

### Adding or changing keys later

Never paste keys into a chat or edit the file by hand with `sed`. [deploy/set_env_keys.py](../deploy/set_env_keys.py) merges `KEY: value` pairs (JSON on stdin) into an env file, keeps a timestamped backup, keeps mode 600 and prints only the key names:

```bash
echo '{"GROQ_API_KEY": "gsk_..."}' | python3 /srv/plantotravel/app/deploy/set_env_keys.py /srv/plantotravel/env/staging.env
cd /srv/plantotravel/app && ENV_FILE=/srv/plantotravel/env/staging.env docker compose --env-file /srv/plantotravel/env/staging.env -f deploy/docker-compose.prod.yml up -d --force-recreate backend
```

To prove a key works, call its provider from inside the container (Groq `GET /openai/v1/models`, Duffel `GET /places/suggestions`, Paddle `GET /event-types`) and look at the HTTP status: 200 is good, 401 or 403 means the key is wrong or of the wrong kind. Staging must only ever hold **test** keys (`duffel_test_...`, Paddle sandbox `pdl_sdbx_...` and a `test_...` client token).

## Step 5. Caddy (HTTPS and routing)

```bash
caddy hash-password          # type a staging password, copy the output
sudo cp /srv/plantotravel/app/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile    # put the hash in REPLACE_WITH_CADDY_HASH and your email at the top
sudo systemctl reload caddy
```

Caddy gets and renews the certificates automatically. The staging site asks for a username and password; the staging API does not, because WhatsApp and Paddle sandbox webhooks must reach it. Staging also sends `X-Robots-Tag: noindex`, so search engines stay away from it (indexing is allowed only on `plantotravel.co`, per the saved SEO plan).

## Step 6. First deploy by hand (staging first)

```bash
cd /srv/plantotravel/app
./deploy/deploy.sh staging origin/master
```

It builds the images, starts the stack, waits for `/health`, and rolls back to the previous version if the new one does not come up. Then check `https://api.staging.plantotravel.co/health`, open `https://staging.plantotravel.co`, log in as the Super Admin and do a full test: an agency signup, a trip search, a sandbox booking and a refund. Fix what you find **here**, not in production.

When staging is right, deploy production the same way (`./deploy/deploy.sh production origin/master`) and repeat a shorter check with real settings.

## Step 7. CI/CD

**CI** ([ci.yml](../.github/workflows/ci.yml)) runs on every pull request and every push to `master`: backend tests (against a real Postgres and Redis), the docs check, then `tsc`, `eslint` and a production build of the frontend. A red CI means do not merge.

**CD** ([deploy.yml](../.github/workflows/deploy.yml)):
- **Staging:** deploys by itself when you push the `staging` branch and CI passes (CI runs at the start of the deploy, on exactly that commit).
- **Production:** deploys when you push the `production` branch and CI passes, after you approve it.

The branches: `dev-rubeel` (your development branch; pushes run CI only), `staging`, `production`, and `master`, which always holds the production codebase.

One-time setup in GitHub (Settings):
1. **Secrets and variables, Actions:** `VPS_HOST` (server IP), `VPS_USER` (`deploy`), `VPS_SSH_KEY` (a private key whose public half is in `/home/deploy/.ssh/authorized_keys`; make a new key for this, not your own).
2. **Environments:** create `staging` and `production`. On `production` add **Required reviewers** (yourself), so nothing reaches customers without a click.
3. **Branches, branch protection for `master`:** require the CI checks to pass and a pull request before merging.

The daily flow:

```bash
# 1. work and commit on dev-rubeel, push it (CI runs, nothing is deployed)
git push origin dev-rubeel

# 2. to test on staging: merge dev-rubeel into staging and push, staging updates itself
git checkout staging && git merge --ff-only dev-rubeel && git push origin staging && git checkout dev-rubeel

# 3. once it is verified on staging: release it, then approve the production run in GitHub, Actions
git checkout production && git merge --ff-only staging && git push origin production

# 4. after production is live: master becomes the production codebase
git checkout master && git merge --ff-only production && git push origin master && git checkout dev-rubeel
```

Fast-forward merges (`--ff-only`) mean each environment runs exactly the commits that were tested before it. If a merge refuses, someone committed on that branch directly: fix that first instead of forcing it. Create `staging` once from `dev-rubeel`, and create `production` only from the commit you verified on staging and only after `production.env` exists on the server (`git branch production staging && git push origin production`). Protect `staging`, `production` and `master` in GitHub (Settings, Branches): no direct pushes except by this flow, CI checks must pass.

**Rolling back:** the deploy script rolls back by itself if the new version is unhealthy. To go back later, run the Deploy workflow by hand (Actions, Deploy, Run workflow) with target `production` and ref set to the old tag, for example `v1.0.0`. Database changes are additive (`IF NOT EXISTS`), so older code keeps working with the newer schema.

## Step 8. Backups, monitoring and routine

```bash
crontab -e      # daily database backups at 03:00
0 3 * * * /srv/plantotravel/app/deploy/backup.sh production >> /srv/backups/backup.log 2>&1
30 3 * * * /srv/plantotravel/app/deploy/backup.sh staging >> /srv/backups/backup.log 2>&1
```

- **Test a restore once** into a scratch database ([DEPLOYMENT.md](DEPLOYMENT.md), section 8). An untested backup is not a backup. Copy backups off the server (for example an S3 or Backblaze bucket with `rclone`).
- **Uptime:** add a free monitor (UptimeRobot or Better Stack) on `https://api.plantotravel.co/health` and the home page, alerting your email or phone.
- **Errors:** `docker compose -p ptt-prod logs -f backend`. Add Sentry later if you want error alerts.
- **Updates:** run `sudo apt upgrade` monthly and reboot when asked; enable unattended security upgrades.
- **Single backend instance only** ([DEPLOYMENT.md](DEPLOYMENT.md), section 9). Do not scale the backend to several containers yet.

## Step 9. Third-party settings that need the real domain

- **Paddle:** approve the domain in Checkout settings and set the webhook to `https://api.plantotravel.co/api/paddle/webhook` ([PADDLE_GO_LIVE.md](PADDLE_GO_LIVE.md)). A second sandbox destination points to the staging API.
- **WhatsApp (Meta):** webhook `https://api.plantotravel.co/api/whatsapp/webhook`; use a test number against staging.
- **Email:** SPF, DKIM, DMARC records, then a real test to Gmail and Outlook.
- **Google Search Console:** verify `plantotravel.co` only (not staging) and submit `https://plantotravel.co/sitemap.xml`.
- **Legal pages:** Terms, Privacy and Refund pages linked from the footer (Paddle requires them before approving the domain).

### Webhooks and keys by environment

| What | Staging | Production |
|---|---|---|
| WhatsApp callback URL (Meta, WhatsApp, Configuration) | `https://api.staging.plantotravel.co/api/whatsapp/webhook` | `https://api.plantotravel.co/api/whatsapp/webhook` |
| WhatsApp verify token | the value of `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in that environment's env file (read it on the server, never paste it into chat) | a different value |
| WhatsApp per-agency credentials | entered in the dashboard (Super Admin, agency, WhatsApp): phone number id, access token, optional app secret. Encrypted with `WHATSAPP_TOKEN_ENCRYPTION_KEY` | same, with the real number |
| Paddle notification destination | `https://api.staging.plantotravel.co/api/paddle/webhook` (sandbox account; events `transaction.completed`, `transaction.paid`, `transaction.payment_failed`, `adjustment.updated`), secret into `PADDLE_WEBHOOK_SECRET` | `https://api.plantotravel.co/api/paddle/webhook` (live account) |
| Duffel | test key, no webhook needed | live key |
| Email | optional (a test sender) | SMTP with SPF, DKIM, DMARC |

Meta gives a free test phone number (and a 24-hour test token) in the app's *WhatsApp, API setup* page: enough to try the whole conversation on staging. A real number needs business verification (slow: start it early).

## Before telling anyone it is live

- [ ] The SEO work from the saved plan (indexing only on `plantotravel.co`, `noindex` on staging and private pages) is done.
- [ ] Everything in [DEPLOYMENT.md](DEPLOYMENT.md), section 10 and [PADDLE_GO_LIVE.md](PADDLE_GO_LIVE.md) is ticked.
- [ ] Live travel checkout stays off (`TRAVEL_PAYMENT_PROVIDER=none`) until the payment arrangement is verified ([TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)).
- [ ] A backup exists and a restore was tested; monitoring alerts reach you.
- [ ] No ngrok or Cloudflare quick tunnel anywhere in the path; the old `.env` secrets used on your laptop are **not** reused on the server.
