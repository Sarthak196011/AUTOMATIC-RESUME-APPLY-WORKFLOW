# Resume Distributor — Separate n8n Network

A **self-contained automation stack** that lets you upload a resume once and apply to multiple job portals (LinkedIn, Indeed, Naukri, generic email) simultaneously via n8n workflows.

Completely isolated from any existing Foreman stack — its own Docker Compose network, n8n instance, and SQLite database.

---

## What's in this directory

```
resume-net/
├── docker-compose.yml          ← Isolated stack (nginx + backend + n8n)
├── .env.example                ← Copy to .env and fill in before starting
│
├── n8n-workflows/
│   ├── _error-handler.json     ← Import FIRST — shared safety net
│   ├── resume-orchestrator.json← Main entry: webhook → fan-out
│   ├── linkedin-apply.json     ← LinkedIn portal sub-workflow
│   ├── indeed-apply.json       ← Indeed portal sub-workflow
│   ├── naukri-apply.json       ← Naukri portal sub-workflow
│   └── email-apply.json        ← Generic email apply (Glassdoor, AngelList, etc.)
│
├── backend/
│   ├── index.js                ← Express API (uploads, status, callbacks)
│   ├── db.js                   ← SQLite schema + helpers
│   ├── package.json
│   └── Dockerfile
│
├── frontend/
│   └── index.html              ← Premium upload + live dashboard UI
│
└── infra/
    └── nginx.conf              ← Proxy config
```

---

## Quick Start

### 1. Prerequisites

- Docker Desktop (or Docker Engine + Compose v2)
- An n8n instance reachable at `http://resume-n8n:5678` (provided by this Compose stack)

### 2. Configure environment

```bash
cd resume-net
cp .env.example .env
```

Edit `.env` and fill in:

| Variable | Required | Description |
|---|---|---|
| `N8N_RESUME_SECRET` | ✅ Yes | HMAC secret shared between backend & n8n. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `N8N_ENCRYPTION_KEY` | ✅ Yes | n8n credential encryption key (base64). Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `OPENAI_API_KEY` | ✅ For email-apply | Used to generate tailored cover letters |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | ✅ For email-apply | Any SMTP provider — Gmail App Passwords work |
| `LINKEDIN_CLIENT_ID/SECRET` | Optional | Reference only — real config is inside n8n credentials |
| `NAUKRI_EMAIL/PASSWORD` | Optional | Reference only — set as n8n variables |

### 3. Start the stack

```bash
docker compose up -d
```

Services started:
- **resume-nginx** → `http://localhost:8080` (upload form + API proxy)
- **resume-backend** → internal only (`resume-internal` network)
- **resume-n8n** → internal only (editor proxied at `http://localhost:8080/n8n/`)

### 4. Import workflows into n8n

Open the n8n editor: `http://localhost:8080/n8n/`

**Import in this order:**

1. `n8n-workflows/_error-handler.json` — **import first**
2. `n8n-workflows/resume-orchestrator.json`
3. `n8n-workflows/linkedin-apply.json`
4. `n8n-workflows/indeed-apply.json`
5. `n8n-workflows/naukri-apply.json`
6. `n8n-workflows/email-apply.json`

For each workflow after import:
- Click **Settings (⚙️ top right) → Error Workflow → Resume Net — Shared Error Handler**
- **Activate** the workflow (toggle in top-right)

### 5. Set n8n Variables

In n8n: **Settings → Variables → Add Variable**

| Variable Name | Value |
|---|---|
| `N8N_VARIABLES_RESUME_SECRET` | Same value as `N8N_RESUME_SECRET` in `.env` |
| `N8N_VARIABLES_BACKEND_BASE` | `http://resume-backend:3001` |
| `N8N_VARIABLES_OPENAI_KEY` | Your OpenAI API key |
| `N8N_VARIABLES_SMTP_HOST` | Your SMTP host |
| `N8N_VARIABLES_SMTP_PORT` | 587 |
| `N8N_VARIABLES_SMTP_USER` | Your SMTP username |
| `N8N_VARIABLES_SMTP_PASS` | Your SMTP password |
| `N8N_VARIABLES_SMTP_FROM` | `Your Name <email@example.com>` |

### 6. Configure portal credentials (CONFIGURE ME nodes)

#### LinkedIn
1. Go to [LinkedIn Developer Apps](https://www.linkedin.com/developers/apps) → Create App
2. In n8n: **Credentials → New → LinkedIn OAuth2 API**
3. Set Client ID/Secret → Complete OAuth flow
4. Open `linkedin-apply.json` → find "Submit LinkedIn Application (CONFIGURE ME)" node → assign the credential

#### Indeed
1. Get your Indeed session cookie from browser DevTools (logged-in session)
2. In n8n: **Credentials → New → Header Auth** → Name: `indeed-session`, Header: `Cookie`, Value: `<your cookie string>`
3. Assign to the "Submit Indeed Application (CONFIGURE ME)" node

#### Naukri
1. In n8n **Variables**: add `N8N_VARIABLES_NAUKRI_EMAIL` and `N8N_VARIABLES_NAUKRI_PASS`
2. The login step handles session automatically

#### Email Apply (Gmail / SMTP)
1. In n8n: **Credentials → New → SMTP** → fill in your SMTP settings
2. Assign to "Send Application Email" node in `email-apply.json`
3. For Gmail: enable 2FA → create an [App Password](https://myaccount.google.com/apppasswords)

---

## Using the UI

Open `http://localhost:8080`

1. **Drag & drop** your resume PDF
2. Fill in your **profile** (name, email, headline, summary for AI cover letters)
3. **Add job URLs** — the portal is auto-detected from the URL
4. Click **Launch Applications**
5. Watch the **live dashboard** as each portal status updates in real-time

---

## Adding a New Portal

1. Create a new JSON workflow file in `n8n-workflows/` following the same pattern as `indeed-apply.json`
2. Use webhook path `resume-<portalname>`
3. Add the portal to the `portalRoutes` map in the **Route to Portal Sub-Workflow** node inside `resume-orchestrator.json`
4. Add an icon/name entry to `PORTAL_META` in `frontend/index.html`
5. Import the new workflow into n8n and activate it

---

## API Reference

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/apply` | Submit batch (multipart: `resume` file + `jobTargets` JSON + `applicantProfile` JSON) |
| `GET` | `/api/applications` | List recent batches |
| `GET` | `/api/applications/:batchId` | Get batch + portal statuses |
| `POST` | `/api/applications/:batchId/portal-callback` | n8n → backend callback (HMAC-signed) |
| `POST` | `/api/applications/:batchId/error` | n8n error handler → backend (HMAC-signed) |
| `GET` | `/api/health` | Health check |

---

## Testing Without n8n

You can test the backend independently:

```bash
# Start just the backend locally
cd backend
npm install
N8N_RESUME_SECRET="" node index.js

# Upload a resume
curl -X POST http://localhost:3001/api/apply \
  -F "resume=@/path/to/resume.pdf" \
  -F 'jobTargets=[{"portalId":"linkedin","jobUrl":"https://www.linkedin.com/jobs/view/1234","jobTitle":"Engineer","companyName":"Acme"}]' \
  -F 'applicantProfile={"name":"Jane Doe","email":"jane@example.com"}'

# Check status
curl http://localhost:3001/api/applications/<batchId>
```

---

## Security Notes

- n8n and the backend are on `resume-internal` — an `internal: true` Docker network. They cannot be reached from the internet even if a firewall rule is misconfigured.
- All n8n→backend callbacks are HMAC-SHA256 verified using `N8N_RESUME_SECRET` with a 5-minute clock-skew window.
- Resume files are stored in a Docker volume (`resume-uploads`), not in the container image.
- SMTP credentials and portal session tokens are stored inside n8n's own encrypted credential store, never in this codebase.

---

## ToS Notice

Automated job applications may violate the Terms of Service of some portals. Always:
- Use your **real credentials** (not scraped/shared accounts)
- Apply only to jobs you are **genuinely interested in**
- Review each portal's ToS before running in production
- LinkedIn's simpleJobApplications API requires [Partner Program approval](https://business.linkedin.com/talent-solutions/ats/api) for production scale

---

## Deployment Guide

Choose the option that fits your setup:

| Option | Best For | Cost |
|---|---|---|
| [Option A: Local Machine](#option-a-local-machine-docker-desktop) | Personal use, testing | Free |
| [Option B: Ubuntu VPS](#option-b-ubuntu-vps--cloud-server) | Always-on, shareable link | ~$5–10/mo |
| [Option C: Cloud PaaS](#option-c-cloud-paas-render--railway) | Simplest deployment | Free tier available |

---

### Option A: Local Machine (Docker Desktop)

**Prerequisites:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed and running.

```bash
# 1. Clone / copy the resume-net folder to your machine
cd resume-net

# 2. Create your .env file
cp .env.example .env
# Open .env in any text editor and fill in:
#   N8N_RESUME_SECRET  →  any long random string (32+ chars)
#   N8N_ENCRYPTION_KEY →  base64 random string
#   OPENAI_API_KEY     →  your OpenAI key (for cover letters)
#   SMTP_*             →  your email SMTP settings

# 3. Generate the two secret values (run in any terminal with Node.js):
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# Copy output → paste as N8N_RESUME_SECRET

node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# Copy output → paste as N8N_ENCRYPTION_KEY

# 4. Start all containers
docker compose up -d

# 5. Check they're running
docker compose ps
```

**Access:**
- 🌐 Upload Form: `http://localhost:8080`
- ⚙️ n8n Editor:  `http://localhost:8080/n8n/`

**Import workflows** (do this once after first start):
1. Open `http://localhost:8080/n8n/`
2. **Workflows → Import from File** → select each JSON in order:
   - `_error-handler.json` → **Activate**
   - `resume-orchestrator.json` → **Activate**
   - `linkedin-apply.json` → **Activate**
   - `indeed-apply.json` → **Activate**
   - `naukri-apply.json` → **Activate**
   - `email-apply.json` → **Activate**
3. For **each** workflow: Settings (⚙️) → Error Workflow → `Resume Net — Shared Error Handler`
4. Settings → Variables → add all `N8N_VARIABLES_*` entries (see [Set n8n Variables](#5-set-n8n-variables))

**Stop / restart:**
```bash
docker compose stop      # pause (keeps data)
docker compose start     # resume
docker compose down      # stop + remove containers (keeps volumes/data)
docker compose down -v   # ⚠️ WIPES all data including uploaded resumes
```

---

### Option B: Ubuntu VPS / Cloud Server

Tested on Ubuntu 22.04. Works on any Linux with Docker. Cheapest options: **DigitalOcean Droplet**, **Hetzner CX21**, **Linode**, **AWS Lightsail** (all ~$5–6/mo).

#### Step 1 — Provision a server

Minimum spec: **1 vCPU, 2 GB RAM, 20 GB disk**. Ubuntu 22.04 LTS recommended.

```bash
# SSH into your new server
ssh root@YOUR_SERVER_IP
```

#### Step 2 — Install Docker

```bash
# Update & install Docker Engine
apt-get update -y
apt-get install -y ca-certificates curl gnupg

install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
chmod a+r /etc/apt/keyrings/docker.gpg

echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | tee /etc/apt/sources.list.d/docker.list > /dev/null

apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin

# Verify
docker --version        # Docker version 25+
docker compose version  # Docker Compose version 2+
```

#### Step 3 — Upload your files

**From your Windows machine**, open PowerShell:
```powershell
# Copy the entire resume-net folder to the server
scp -r "C:\Users\sarthak\Downloads\foreman-backend_3\resume-net" root@YOUR_SERVER_IP:/opt/resume-net
```

Or use **WinSCP** / **FileZilla** with SFTP.

#### Step 4 — Configure & start

```bash
# On the server
cd /opt/resume-net

# Create your .env
cp .env.example .env
nano .env    # Fill in all values

# Start the stack (runs in background)
docker compose up -d --build

# Confirm running
docker compose ps
```

**Access at:** `http://YOUR_SERVER_IP:8080`

#### Step 5 — Add HTTPS with a domain name (recommended)

If you have a domain name (e.g. `resume.yourdomain.com`), point its **A record** to `YOUR_SERVER_IP`, then:

```bash
# Install Certbot
apt-get install -y certbot

# Get a free TLS certificate
certbot certonly --standalone \
  -d resume.yourdomain.com \
  --non-interactive --agree-tos \
  -m your@email.com \
  --pre-hook  "docker compose -f /opt/resume-net/docker-compose.yml stop resume-nginx" \
  --post-hook "docker compose -f /opt/resume-net/docker-compose.yml start resume-nginx"

# Copy certs to nginx tls folder
mkdir -p /opt/resume-net/infra/tls
cp /etc/letsencrypt/live/resume.yourdomain.com/fullchain.pem /opt/resume-net/infra/tls/
cp /etc/letsencrypt/live/resume.yourdomain.com/privkey.pem   /opt/resume-net/infra/tls/
```

Then update `docker-compose.yml` — change the nginx ports section to expose port 443:
```yaml
ports:
  - "80:80"
  - "443:443"
```

And update `infra/nginx.conf` to redirect HTTP→HTTPS:
```nginx
server {
    listen 80;
    server_name resume.yourdomain.com;
    return 301 https://$host$request_uri;
}
server {
    listen 443 ssl;
    server_name resume.yourdomain.com;
    ssl_certificate     /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    # ... rest of your existing location blocks
}
```

```bash
# Reload nginx
docker compose restart resume-nginx
```

**Access at:** `https://resume.yourdomain.com`

#### Step 6 — Auto-start on server reboot

Docker's `restart: unless-stopped` policy already handles this — containers restart automatically after `docker compose up -d` has been run once.

#### Step 7 — View logs

```bash
# All containers
docker compose logs -f

# Individual container
docker compose logs -f resume-backend
docker compose logs -f resume-n8n
docker compose logs -f resume-nginx

# Last 100 lines
docker compose logs --tail=100 resume-backend
```

---

### Option C: Cloud PaaS (Render / Railway)

For the **simplest deployment** with no server management. The trade-off is that n8n and the backend run as separate services (not on an internal Docker network).

#### Render.com (free tier available)

1. Push your `resume-net/` folder to a **GitHub repo**
2. Go to [render.com](https://render.com) → New → **Web Service**
3. Connect your GitHub repo → select the `backend/` folder as root
4. Build command: `npm install`
5. Start command: `node index.js`
6. Add all environment variables from `.env.example` in the Render dashboard
7. Deploy

For n8n on Render: New → **Web Service** → use image `n8nio/n8n:1.44.1`, set the same env vars.

> **Note:** On Render/Railway, replace `http://resume-backend:3001` and `http://resume-n8n:5678` with the actual public Render service URLs in your n8n Variables.

#### Railway.app

```bash
# Install Railway CLI
npm install -g @railway/cli
railway login

# Deploy backend
cd resume-net/backend
railway init
railway up

# Set environment variables
railway variables set N8N_RESUME_SECRET=your_secret OPENAI_API_KEY=sk-xxx ...
```

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `docker compose` not found | Use `docker-compose` (v1 CLI) or update Docker Desktop |
| n8n editor blank at `/n8n/` | Wait 30s after `docker compose up` — n8n takes time to boot |
| "Missing signature headers" on callback | `N8N_RESUME_SECRET` in `.env` doesn't match the n8n Variable value |
| Resume upload returns 413 | nginx `client_max_body_size` — already set to 12M in `infra/nginx.conf` |
| n8n workflow not triggering | Check the workflow is **Activated** (green toggle in n8n editor) |
| Email not sending | Verify SMTP credentials — Gmail requires an [App Password](https://myaccount.google.com/apppasswords), not your login password |
| `better-sqlite3` build error | The backend Dockerfile installs `python3 make g++` — ensure Docker build has internet access |

## Backup

```bash
# Backup SQLite DB (on your server)
cp /opt/resume-net/backend/data/resume.db \
   /opt/resume-net/backend/data/resume.db.bak.$(date +%Y%m%d)

# Backup n8n workflows & credentials (Docker volume)
docker run --rm \
  -v resume-net_resume-n8n-data:/data \
  -v $(pwd):/backup \
  alpine tar czf /backup/n8n-backup-$(date +%Y%m%d).tar.gz /data
```
