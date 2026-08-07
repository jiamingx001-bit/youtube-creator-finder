# Local Development Setup

## Clone

```powershell
git clone https://github.com/jiamingx001-bit/youtube-creator-finder.git
cd youtube-creator-finder
Copy-Item .env.example .env
```

## Environment

Fill `.env` with local secrets. Do not commit `.env`.

Required for YouTube discovery:

```text
YOUTUBE_API_KEY=
```

Required for TikTok Discovery:

```text
TIKTOK_SCRIPT_ROOT=./scripts/tiktok
TIKHUB_KEY=
FOXCODE_API_KEY=
FOXCODE_BASE_URL=https://code.newcli.com/codex/v1
FOXCODE_MODEL=gpt-5.5
```

`TIKTOK_SCRIPT_ROOT` can be left as `./scripts/tiktok` after cloning. The TikTok runtime scripts are included in the repository.

## Install

```powershell
npm run install:all
npm run db:init
```

The backend installs `ffmpeg-static`, which is used by TikTok visual frame extraction.

## Verify

```powershell
npm run typecheck
npm test
npm run build
```

## Run

Terminal 1:

```powershell
npm run dev:backend
```

Terminal 2:

```powershell
npm run dev:frontend
```

Open:

```text
http://localhost:3000
```

Backend health:

```text
http://localhost:3011/health
http://localhost:3011/api/tiktok/health
```

