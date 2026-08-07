# YouTube Creator Finder

A local-first creator discovery workspace for finding high-potential YouTube channels and TikTok accounts whose recent content overperforms their existing audience size.

The project is designed for partnership, outreach, and creator research. It favors relative performance signals such as views-to-followers/subscribers ratio, engagement rate, comment quality, posting activity, content relevance, and brand-safety signals instead of ranking creators by absolute views alone.

## What It Does

- Searches recent YouTube videos by keyword through the YouTube Data API.
- Enriches YouTube videos with views, likes, comments, channel title, subscribers, channel country, and channel avatar.
- Computes deterministic YouTube `pre_score` using fixed formulas documented in `AGENTS.md`.
- Filters and shortlists promising YouTube creators in the default 3k-50k subscriber range.
- Provides a single-channel YouTube creator analysis module under `博主分析`.
- Includes an early TikTok Discovery module powered by TikHub and FoxCode for keyword-based high-potential account discovery.
- Shows a polished Chinese dashboard with sortable results, filters, metric explanations, result previews, and detail panels.
- Exports shortlisted YouTube results to XLSX.
- Can be deployed as a fixed Cloudflare Pages frontend that proxies to a local backend through Cloudflare Tunnel.

## YouTube Discovery Pipeline

```text
keyword
  -> YouTube search.list
  -> videos.list metrics
  -> channels.list metrics
  -> deterministic pre_score
  -> shortlist
  -> dashboard
  -> XLSX export
```

## YouTube Creator Analysis

The app includes a single-creator analysis module:

```text
channel URL / @handle / channel ID
  -> resolve channel metadata
  -> read uploads playlist
  -> fetch recent videos from the last N days
  -> enrich video metrics
  -> compute per-video performance score
  -> aggregate creator analysis score
```

Supported inputs:

```text
https://www.youtube.com/@creator
https://www.youtube.com/channel/UC...
@creator
UC...
```

The frontend exposes this under `博主分析`.

## TikTok Discovery

The app also includes an early TikTok high-potential account discovery module under `TikTok Discovery`.

Current implemented capabilities:

- Searches TikTok by keyword and region through TikHub.
- Enriches selected accounts with profile country, follower count, video count, bio link, public email signals, and brand-safety flags.
- Extracts frames from recent TikTok videos and sends them to FoxCode for visual content analysis.
- Scores accounts with both amateur-viral and professional-creator standards.
- Shows TikTok runtime health, task history, result previews, profile links, and output file paths in the dashboard.

Current product status:

- The current UI still exposes the underlying staged workflow: search, profile enrichment, visual analysis, and scoring.
- The next product iteration should turn those stages into a single automatic pipeline: keyword search -> profile enrichment -> recent video/comment analysis -> visual recognition -> scoring -> final shortlist.
- Latest PRD: `docs/tiktok-discovery-prd.md`.
- Local setup notes: `docs/local-development.md`.

TikTok runtime scripts are versioned in:

```text
scripts/tiktok/
```

## Repository Structure

```text
backend/              Node.js + TypeScript backend, SQLite persistence, scoring, export
frontend/             React + TypeScript dashboard and Cloudflare Pages Functions
cloudflare/           Cloudflare deployment notes and optional Worker proxy template
scripts/              Local startup and tunnel automation scripts
scripts/tiktok/       TikHub/FoxCode TikTok discovery runtime scripts
docs/                 Architecture, product notes, PRDs, and local setup docs
AGENTS.md             Product rules and mandatory scoring formulas
.env.example          Environment variable template
启动YT挖掘.bat        Windows helper for starting backend and frontend
```

## Requirements

- Node.js 22+
- npm
- YouTube Data API key for YouTube discovery
- Optional for TikTok Discovery: TikHub key and FoxCode-compatible API key
- Optional: Cloudflare account and `cloudflared` for team access

## Quick Start

For a teammate who just cloned the repository:

```powershell
git clone https://github.com/jiamingx001-bit/youtube-creator-finder.git
cd youtube-creator-finder
Copy-Item .env.example .env
```

Fill in `YOUTUBE_API_KEY` inside `.env`. For TikTok Discovery, also fill in `TIKHUB_KEY` and `FOXCODE_API_KEY`.

Then run:

```powershell
npm run install:all
npm run db:init
npm run typecheck
npm test
npm run build
```

Start the app in two terminals:

Terminal 1:

```powershell
npm run dev:backend
```

Terminal 2:

```powershell
npm run dev:frontend
```

Then open:

```text
http://localhost:3000
```

On Windows, you can also use:

```text
启动YT挖掘.bat
```

## Environment

Copy `.env.example` to `.env` in the project root or configure equivalent environment variables:

```text
PORT=3011
YOUTUBE_API_KEY=
APP_BASE_URL=http://localhost:3000
YOUTUBE_DAILY_QUOTA_LIMIT=10000
DEFAULT_SUB_MIN=3000
DEFAULT_SUB_MAX=50000
DEFAULT_MAX_CANDIDATES=200
DEFAULT_LOOKBACK_DAYS=30
PLAYWRIGHT_HEADLESS=false
EXPORT_DIR=./data/exports
TIKTOK_SCRIPT_ROOT=./scripts/tiktok
TIKHUB_KEY=
FOXCODE_API_KEY=
FOXCODE_BASE_URL=https://code.newcli.com/codex/v1
FOXCODE_MODEL=gpt-5.5
```

Do not commit `.env`, `.env.local`, SQLite databases, generated exports, TikTok output files, or API keys.

## Local Backend

```powershell
npm run install:all
npm run db:init
npm run dev:backend
```

Default backend health checks:

```text
http://localhost:3011/health
http://localhost:3011/api/tiktok/health
```

## Local Frontend

```powershell
npm run dev:frontend
```

Open the Vite `Local:` URL shown in the terminal, usually:

```text
http://localhost:3000
```

For local development, `frontend/.env.local` can point to:

```env
VITE_API_BASE_URL=http://localhost:3011
```

## Cloudflare Pages Deployment

Recommended no-domain setup:

```text
Cloudflare Pages fixed frontend
  -> Pages Function /api/* proxy
  -> current quick Tunnel URL
  -> local backend on http://localhost:3011
```

Pages settings:

```text
Root directory: frontend
Build command: npm run build
Output directory: dist
Environment variable: VITE_API_BASE_URL=/api
Secret: BACKEND_BASE_URL=https://your-current-tunnel.trycloudflare.com
```

See `cloudflare/README.md` for deployment details.

## API Flow: YouTube Discovery

```powershell
$job = Invoke-RestMethod "http://localhost:3011/api/jobs" -Method Post -ContentType "application/json" -Body '{"keyword":"iphone accessories","lookback_days":30,"subscriber_min":3000,"subscriber_max":50000,"max_candidates":20,"shortlist_size":10,"minimum_pre_score":55}'
Invoke-RestMethod "http://localhost:3011/api/jobs/$($job.job.id)/run-search" -Method Post
Invoke-RestMethod "http://localhost:3011/api/jobs/$($job.job.id)/run-enrichment" -Method Post
Invoke-RestMethod "http://localhost:3011/api/jobs/$($job.job.id)/run-pre-score" -Method Post
Invoke-RestMethod "http://localhost:3011/api/jobs/$($job.job.id)/run-shortlist" -Method Post
Invoke-RestMethod "http://localhost:3011/api/jobs/$($job.job.id)"
```

## API Flow: TikTok Discovery Tasks

```powershell
Invoke-RestMethod "http://localhost:3011/api/tiktok/health"

$search = Invoke-RestMethod "http://localhost:3011/api/tiktok/search" -Method Post -ContentType "application/json" -Body '{"keyword":"cat","region":"US","limit":5}'
Invoke-RestMethod "http://localhost:3011/api/tiktok/jobs/$($search.job.id)"

$profile = Invoke-RestMethod "http://localhost:3011/api/tiktok/profile-enrich" -Method Post -ContentType "application/json" -Body '{"handles":["cat_tv_tiktok"],"limit":1}'
Invoke-RestMethod "http://localhost:3011/api/tiktok/jobs/$($profile.job.id)"
```

## Scoring

YouTube scoring formulas are mandatory product rules and live in `AGENTS.md`.

Important principles:

- Do not let absolute views dominate ranking.
- Prefer creators whose videos overperform relative to their audience size.
- Keep formula changes covered by tests.

TikTok scoring and next-stage product logic are documented in `docs/tiktok-discovery-prd.md`.

## Tests

Backend:

```powershell
cd backend
npm run typecheck
npm test
```

Frontend:

```powershell
cd frontend
npm run typecheck
npm run build
```

Repository-level checks:

```powershell
npm run typecheck
npm test
npm run build
```
