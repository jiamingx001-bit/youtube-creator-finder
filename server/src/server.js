const http = require("http");

const PORT = process.env.PORT ? Number(process.env.PORT) : 8787;

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error("Body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function normalizeViews(views) {
  if (!Number.isFinite(views) || views <= 0) return 0;
  const logv = Math.log10(views + 1);
  return clamp((logv / 7) * 100, 0, 100);
}

function computeScores(query, video) {
  const title = (video.title || "").toLowerCase();
  const q = (query || "").toLowerCase().trim();
  const words = q ? q.split(/\s+/).filter(Boolean) : [];

  let keywordMatch = 0;
  for (const w of words) {
    if (title.includes(w)) keywordMatch += 1;
  }

  const relevance = words.length ? (keywordMatch / words.length) * 100 : 30;
  const popularity = normalizeViews(Number(video.views) || 0);

  const ageDays = Number(video.ageDays) || 99999;
  const freshness = clamp(100 - ageDays * 0.5, 0, 100);

  const durationSec = Number(video.durationSec) || 0;
  const durationMin = durationSec / 60;
  const durationFitness = durationMin <= 20 ? 100 : clamp(100 - (durationMin - 20) * 3, 0, 100);

  const competitionScore = clamp(popularity * 0.7 + relevance * 0.3, 0, 100);
  const opportunityScore = clamp(relevance * 0.35 + freshness * 0.25 + durationFitness * 0.2 + (100 - competitionScore) * 0.2, 0, 100);

  return {
    opportunityScore: Number(opportunityScore.toFixed(2)),
    competitionScore: Number(competitionScore.toFixed(2)),
    breakdown: {
      relevance: Number(relevance.toFixed(2)),
      freshness: Number(freshness.toFixed(2)),
      durationFitness: Number(durationFitness.toFixed(2)),
      popularity: Number(popularity.toFixed(2))
    }
  };
}

async function handler(req, res) {
  const { method, url } = req;

  if (method === "OPTIONS") {
    return sendJson(res, 200, { ok: true });
  }

  if (method === "GET" && url === "/health") {
    return sendJson(res, 200, {
      ok: true,
      service: "yt-filter-mvp-api",
      date: new Date().toISOString()
    });
  }

  if (method === "POST" && url === "/enrich") {
    try {
      const body = await parseBody(req);
      const query = body.query || "";
      const videos = Array.isArray(body.videos) ? body.videos : [];

      const items = videos.map((video) => {
        const scores = computeScores(query, video);
        return {
          videoId: video.videoId,
          ...scores
        };
      });

      return sendJson(res, 200, {
        ok: true,
        query,
        count: items.length,
        items
      });
    } catch (err) {
      return sendJson(res, 400, {
        ok: false,
        error: err.message || "Bad Request"
      });
    }
  }

  return sendJson(res, 404, { ok: false, error: "Not Found" });
}

const server = http.createServer((req, res) => {
  handler(req, res).catch((err) => {
    sendJson(res, 500, { ok: false, error: err.message || "Internal Error" });
  });
});

server.listen(PORT, () => {
  console.log(`[yt-filter-mvp-api] Listening on http://localhost:${PORT}`);
});