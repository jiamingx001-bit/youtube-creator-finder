import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildDiscoveryTarget, formatDiscoveryTarget } from "./tiktok-discovery-domain.mjs";

const cwd = path.dirname(fileURLToPath(import.meta.url));
const tikHubToken = process.env.TIKHUB_KEY;
const foxApiKey = process.env.FOXCODE_API_KEY || process.env.OPENAI_API_KEY;
const foxBaseUrl = (process.env.FOXCODE_BASE_URL || "https://code.newcli.com/codex/v1").replace(/\/+$/, "");
const foxModel = process.env.FOXCODE_MODEL || "gpt-5.5";
const ffmpegPath =
  process.env.FFMPEG_PATH ||
  path.resolve(cwd, "..", "..", "backend", "node_modules", "ffmpeg-static", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const frameCacheDir = path.join(cwd, "outputs", "tiktok_frame_cache");

const handles = process.argv
  .slice(2)
  .filter((arg, index, argv) => {
    if (arg.startsWith("--")) return false;
    const previous = argv[index - 1];
    return !(previous && previous.startsWith("--"));
  })
  .flatMap((arg) => arg.split(","))
  .map((handle) => handle.trim())
  .filter(Boolean)
  .map((handle) => handle.replace(/^https?:\/\/(?:www\.)?tiktok\.com\/@/i, "").replace(/^@/, "").split(/[/?#]/)[0]);

const videosPerAccount = Number(readArg("--videos", "2"));
const framesPerVideo = Number(readArg("--frames", "3"));
const keyword = readArg("--keyword", process.env.TARGET_KEYWORD || "roblox");
const targetRegion = readArg("--region", process.env.TARGET_REGION || "");
const targetCategory = readArg("--category", process.env.TARGET_CATEGORY || "");
const discoveryTarget = buildDiscoveryTarget({ keyword, region: targetRegion, category: targetCategory });
const outputDir = path.join(cwd, "outputs", "tiktok_handle_visual_analysis", timestampSlug());

if (!handles.length) {
  console.error("Usage: node tiktok-handles-visual-analyze.mjs handle1 handle2 ...");
  process.exit(1);
}
if (!tikHubToken) {
  console.error("Missing TIKHUB_KEY.");
  process.exit(1);
}
if (!foxApiKey) {
  console.error("Missing FOXCODE_API_KEY or OPENAI_API_KEY.");
  process.exit(1);
}

await fs.access(ffmpegPath);
await fs.mkdir(outputDir, { recursive: true });
await fs.mkdir(frameCacheDir, { recursive: true });

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function timestampSlug() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function sanitizeName(value) {
  return String(value || "unknown").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      ...headers,
    },
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 1000) };
  }
  if (res.status >= 400 || json.code >= 400) {
    throw new Error(`HTTP ${res.status}, code ${json.code || ""}, ${json.message || json.detail?.message || json.raw || ""}`);
  }
  return json;
}

async function tikHub(pathname, params) {
  const url = new URL(`https://api.tikhub.io${pathname}`);
  for (const [key, value] of Object.entries(params || {})) url.searchParams.set(key, value);
  return fetchJson(url, { Authorization: `Bearer ${tikHubToken}` });
}

function toEpochSeconds(value) {
  if (value == null) return null;
  if (typeof value === "number") return value > 10_000_000_000 ? Math.floor(value / 1000) : value;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function normalizeAweme(item) {
  const a = item?.aweme_info || item;
  const author = a?.author || {};
  const stats = a?.statistics || a?.stats || {};
  const id = String(a?.aweme_id || a?.id || "");
  const username = author.unique_id || author.uniqueId || author.username || author.name;
  const createTime = toEpochSeconds(a?.create_time_utc || a?.create_time || a?.createTime);
  return {
    id,
    desc: String(a?.desc || a?.text || a?.caption || "").slice(0, 500),
    url: a?.share_url || a?.url || a?.webVideoUrl || (username && id ? `https://www.tiktok.com/@${username}/video/${id}` : null),
    createTime,
    createTimeIso: createTime ? new Date(createTime * 1000).toISOString() : null,
    author: username,
    nickname: author.nickname,
    followers: Number(author.follower_count || author.followerCount || author.stats?.followerCount || 0),
    plays: Number(stats.play_count || stats.playCount || stats.views || 0),
    likes: Number(stats.digg_count || stats.diggCount || stats.likeCount || 0),
    comments: Number(stats.comment_count || stats.commentCount || 0),
    shares: Number(stats.share_count || stats.shareCount || 0),
    collects: Number(stats.collect_count || stats.collectCount || 0),
  };
}

function isLikelyVideoUrl(url) {
  if (!url || !/^https?:\/\//.test(url)) return false;
  return !/[?&]mime_type=audio(?:_|%5F|%2F|\/)?/i.test(url) && !/\.m4a(?:[?#]|$)|\.mp3(?:[?#]|$)/i.test(url);
}

function urlList(obj) {
  if (Array.isArray(obj?.url_list)) return obj.url_list.filter(isLikelyVideoUrl);
  if (typeof obj?.url === "string" && isLikelyVideoUrl(obj.url)) return [obj.url];
  return [];
}

function pickStreamUrls(detail) {
  const video = detail.video || {};
  const sourceGroups = [
    ["video.play_addr", urlList(video.play_addr)],
    ["video.download_no_watermark_addr", urlList(video.download_no_watermark_addr)],
    ["video.download_addr", urlList(video.download_addr)],
    ...((video.bit_rate || []).map((bitrate, index) => [`video.bit_rate[${index}].play_addr`, urlList(bitrate.play_addr)])),
  ];
  const seen = new Set();
  const candidates = [];
  for (const [source, urls] of sourceGroups) {
    for (const url of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      candidates.push({ source, url });
    }
  }
  if (!candidates.length) throw new Error("No playable video URL found.");
  return candidates;
}

function durationSeconds(detail) {
  const raw = Number(detail.video?.duration || detail.duration || 0);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return raw > 1000 ? raw / 1000 : raw;
}

function frameTimes(duration, count) {
  if (!duration) return [1, 3, 5].slice(0, count);
  const pct = count === 1 ? [0.5] : count === 2 ? [0.25, 0.7] : [0.15, 0.5, 0.85];
  return pct.slice(0, count).map((p) => Number(Math.max(0.25, Math.min(duration - 0.25, duration * p)).toFixed(2)));
}

function fallbackFrameTimes(duration, primarySeconds) {
  const base = duration
    ? [0.08, 0.15, 0.25, 0.4, 0.5, 0.65, 0.8, 0.9].map((p) => Number(Math.max(0.25, Math.min(duration - 0.25, duration * p)).toFixed(2)))
    : [0.5, 1, 2, 3, 5, 8, 13];
  const seen = new Set();
  return [...primarySeconds, ...base].filter((seconds) => {
    const key = String(seconds);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function runFfmpeg(argsForFfmpeg) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, argsForFfmpeg, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
    });
  });
}

async function extractFrame(streamUrl, seconds, outputPath) {
  const common = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-user_agent",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  ];
  try {
    await runFfmpeg([...common, "-ss", String(seconds), "-i", streamUrl, "-frames:v", "1", "-q:v", "2", outputPath]);
  } catch {
    await runFfmpeg([...common, "-i", streamUrl, "-ss", String(seconds), "-frames:v", "1", "-q:v", "2", outputPath]);
  }
}

async function fileExists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.size > 0;
  } catch {
    return false;
  }
}

function frameFileName(videoId, seconds) {
  return `${sanitizeName(videoId)}_${String(seconds).replace(".", "p")}s.jpg`;
}

async function copyCachedFrame(cachePath, outputPath) {
  if (!(await fileExists(cachePath))) return false;
  await fs.copyFile(cachePath, outputPath);
  return true;
}

async function findHistoricalFrame(videoId, frameIndex) {
  const root = path.join(cwd, "outputs", "tiktok_handle_visual_analysis");
  try {
    const runs = await fs.readdir(root, { withFileTypes: true });
    const preferredPrefix = `frame_${String(frameIndex).padStart(2, "0")}`;
    for (const run of runs.sort((a, b) => b.name.localeCompare(a.name))) {
      if (!run.isDirectory()) continue;
      const runDir = path.join(root, run.name);
      if (path.resolve(runDir) === path.resolve(outputDir)) continue;
      const accounts = await fs.readdir(runDir, { withFileTypes: true }).catch(() => []);
      for (const account of accounts) {
        if (!account.isDirectory()) continue;
        const videoDir = path.join(runDir, account.name, sanitizeName(videoId));
        const files = await fs.readdir(videoDir, { withFileTypes: true }).catch(() => []);
        const jpgs = files
          .filter((file) => file.isFile() && /\.jpe?g$/i.test(file.name))
          .map((file) => path.join(videoDir, file.name));
        const preferred = jpgs.find((filePath) => path.basename(filePath).startsWith(preferredPrefix));
        if (preferred && (await fileExists(preferred))) return preferred;
        for (const fallback of jpgs) {
          if (await fileExists(fallback)) return fallback;
        }
      }
    }
  } catch {}
  return null;
}

async function extractFrameWithFallbacks({ videoId, frameIndex, streams, secondsCandidates, outputPath }) {
  const errors = [];
  for (const seconds of secondsCandidates) {
    const cachePath = path.join(frameCacheDir, sanitizeName(videoId), frameFileName(videoId, seconds));
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    if (await copyCachedFrame(cachePath, outputPath)) {
      return { seconds, source: "cache", cachePath, errors };
    }

    const historicalFrame = await findHistoricalFrame(videoId, frameIndex);
    if (historicalFrame) {
      await fs.copyFile(historicalFrame, outputPath);
      await fs.copyFile(historicalFrame, cachePath);
      return { seconds, source: "history", cachePath, historicalFrame, errors };
    }

    for (const stream of streams) {
      try {
        await extractFrame(stream.url, seconds, outputPath);
        if (!(await fileExists(outputPath))) throw new Error("ffmpeg finished without producing a non-empty frame.");
        await fs.copyFile(outputPath, cachePath);
        return { seconds, source: stream.source, cachePath, errors };
      } catch (error) {
        errors.push({
          seconds,
          source: stream.source,
          message: String(error.message || error).slice(0, 500),
        });
      }
    }
  }
  const last = errors.at(-1)?.message || "No frame extracted.";
  throw new Error(last);
}

function mediaType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

async function imageDataUrl(filePath) {
  const bytes = await fs.readFile(filePath);
  return `data:${mediaType(filePath)};base64,${bytes.toString("base64")}`;
}

function extractOutputText(response) {
  if (typeof response.output_text === "string") return response.output_text;
  const chunks = [];
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (typeof content.text === "string") chunks.push(content.text);
      if (typeof content.output_text === "string") chunks.push(content.output_text);
    }
  }
  return chunks.join("\n").trim();
}

function parseJsonLoose(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {}
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {}
  }
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(trimmed.slice(first, last + 1));
    } catch {}
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function responses(payload, options = {}) {
  const attempts = options.attempts || 3;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(`${foxBaseUrl}/responses`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${foxApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(180_000),
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
      if (!res.ok || json.error) {
        throw new Error(`Responses API failed: HTTP ${res.status}, ${json.error?.message || json.message || json.raw || text.slice(0, 500)}`);
      }
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(1000 * attempt);
    }
  }
  throw lastError;
}

async function analyzeVideo(account, video, frames) {
  const targetBrief = formatDiscoveryTarget(discoveryTarget);
  const content = [
    {
      type: "input_text",
      text:
        "You are analyzing sampled frames from one TikTok video for keyword-driven creator discovery and brand promotion screening.\n" +
        "Return ONLY valid JSON. Do not use markdown. Adapt the evaluation to the target keyword. Focus on visible evidence, captions, and account context; do not trust hashtags alone.\n\n" +
        "Discovery target:\n" +
        targetBrief +
        "\n\n" +
        "Required JSON fields:\n" +
        "{\n" +
        '  "is_target_relevant": boolean,\n' +
        '  "target_relevance_confidence": number,\n' +
        '  "target_evidence_type": string[],\n' +
        '  "scene_or_topic_guess": string,\n' +
        '  "content_format": "gameplay" | "pet_daily" | "tutorial" | "review" | "roleplay" | "meme" | "music_video" | "product_demo" | "app_demo" | "lifestyle" | "edit" | "non_target" | "unknown",\n' +
        '  "creator_type_signal": "amateur_personal" | "professional_creator" | "brand_or_shop" | "repost_or_aggregation" | "unclear",\n' +
        '  "production_quality": "raw" | "simple_edit" | "polished_template" | "professional" | "unclear",\n' +
        '  "has_facecam_or_real_person": boolean,\n' +
        '  "has_target_visual_subject": boolean,\n' +
        '  "has_product_or_brand_ui": boolean,\n' +
        '  "on_screen_language": string,\n' +
        '  "brand_safety_risk": "low" | "medium" | "high" | "unclear",\n' +
        '  "promotion_fit_for_target_keyword": "strong" | "medium" | "weak" | "reject",\n' +
        '  "visual_summary_zh": string,\n' +
        '  "evidence_zh": string[],\n' +
        '  "mismatch_or_risk_zh": string[],\n' +
        '  "recommended_use": "keep" | "review" | "reject",\n' +
        '  "legacy_compat": { "is_roblox_visual": boolean, "is_game_visual": boolean, "roblox_confidence": number, "promotion_fit_for_roblox_game": "strong" | "medium" | "weak" | "reject" }\n' +
        "}\n\n" +
        `Account: ${account.handle}\n` +
        `Homepage: https://www.tiktok.com/@${account.handle}\n` +
        `Account country: ${account.country || ""}\n` +
        `Video URL: ${video.url || ""}\n` +
        `Video description: ${video.desc || ""}\n` +
        `Plays: ${video.plays || ""}\n`,
    },
  ];

  for (const frame of frames) {
    content.push({ type: "input_text", text: `Frame ${frame.index}, sampled at ${frame.seconds}s:` });
    content.push({ type: "input_image", image_url: await imageDataUrl(frame.path) });
  }

  const json = await responses({
    model: foxModel,
    input: [{ role: "user", content }],
    max_output_tokens: 1400,
  });
  const rawText = extractOutputText(json);
  return { rawText, parsed: parseJsonLoose(rawText), responseId: json.id || null };
}

async function analyzeAccountSummary(account) {
  const targetBrief = formatDiscoveryTarget(discoveryTarget);
  const compactVideos = account.videos.map((video) => ({
    videoId: video.id,
    url: video.url,
    desc: video.desc,
    plays: video.plays,
    analysis: video.visualAnalysis,
  }));
  const json = await responses({
    model: foxModel,
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text:
              "Summarize this TikTok account for keyword-driven creator discovery and brand promotion screening. Return ONLY valid JSON.\n" +
              "Adapt the assessment to the target keyword and region. Do not use Roblox/game assumptions unless the keyword profile says so.\n\n" +
              "Discovery target:\n" +
              targetBrief +
              "\n\n" +
              "Required fields: account_classification, overall_fit_for_target_keyword, target_relevance_level, main_content_scene_zh, why_zh, mismatch_risks_zh, brand_safety_risks_zh, suggested_action_zh.\n\n" +
              JSON.stringify(
                {
                  handle: account.handle,
                  country: account.country,
                  followerCount: account.followerCount,
                  discoveryTarget,
                  recentVideos: compactVideos,
                },
                null,
                2,
              ),
          },
        ],
      },
    ],
    max_output_tokens: 1000,
  });
  const rawText = extractOutputText(json);
  return { rawText, parsed: parseJsonLoose(rawText), responseId: json.id || null };
}

const result = {
  handles,
  keyword,
  targetRegion,
  discoveryTarget,
  videosPerAccount,
  framesPerVideo,
  outputDir,
  model: foxModel,
  generatedAt: new Date().toISOString(),
  accounts: [],
};

for (const handle of handles) {
  const accountDir = path.join(outputDir, sanitizeName(handle));
  await fs.mkdir(accountDir, { recursive: true });
  const account = {
    handle,
    homepage: `https://www.tiktok.com/@${handle}`,
    videos: [],
  };
  result.accounts.push(account);

  try {
    const countryJson = await tikHub("/api/v1/tiktok/app/v3/fetch_user_country_by_username", { username: handle });
    const countryData = countryJson.data || {};
    account.country = countryData.country || null;
    account.userId = countryData.user_id ? String(countryData.user_id) : null;
    account.secUserId = countryData.sec_user_id || null;
    if (!account.secUserId) throw new Error("No sec_user_id returned for username.");

    const postsJson = await tikHub("/api/v1/tiktok/app/v3/fetch_user_post_videos_v2", {
      sec_user_id: account.secUserId,
      max_cursor: "0",
      count: String(Math.max(6, videosPerAccount)),
    });
    const rawPosts = Array.isArray(postsJson.data?.aweme_list) ? postsJson.data.aweme_list : [];
    const posts = rawPosts.map(normalizeAweme).filter((video) => video.id).slice(0, videosPerAccount);
    account.followerCount = posts.find((video) => video.followers)?.followers || null;

    for (const video of posts) {
      const videoDir = path.join(accountDir, video.id);
      await fs.mkdir(videoDir, { recursive: true });
      const videoEntry = {
        ...video,
        frames: [],
      };
      account.videos.push(videoEntry);

      try {
        const detailJson = await tikHub("/api/v1/tiktok/app/v3/fetch_one_video", { aweme_id: video.id });
        const detail = detailJson.data?.aweme_detail || detailJson.data || {};
        const streams = pickStreamUrls(detail);
        const duration = durationSeconds(detail);
        videoEntry.streamSources = streams.map((stream) => stream.source);
        videoEntry.durationSeconds = duration;
        videoEntry.frameErrors = [];

        const primaryTimes = frameTimes(duration, framesPerVideo);
        const usedTimes = new Set();
        for (let index = 0; index < framesPerVideo; index += 1) {
          const preferred = primaryTimes[index] ?? primaryTimes.at(-1) ?? 1;
          const secondsCandidates = fallbackFrameTimes(duration, [preferred]).filter((seconds) => !usedTimes.has(String(seconds)));
          const framePath = path.join(videoDir, `frame_${String(index + 1).padStart(2, "0")}.jpg`);
          try {
            const extracted = await extractFrameWithFallbacks({
              videoId: video.id,
              frameIndex: index + 1,
              streams,
              secondsCandidates,
              outputPath: framePath,
            });
            usedTimes.add(String(extracted.seconds));
            const stat = await fs.stat(framePath);
            videoEntry.frames.push({
              index: index + 1,
              seconds: extracted.seconds,
              path: framePath,
              bytes: stat.size,
              source: extracted.source,
              cachePath: extracted.cachePath,
            });
            if (extracted.errors.length) videoEntry.frameErrors.push(...extracted.errors);
          } catch (error) {
            videoEntry.frameErrors.push({
              index: index + 1,
              message: String(error.message || error).slice(0, 500),
            });
          }
        }

        if (!videoEntry.frames.length) throw new Error(videoEntry.frameErrors.at(-1)?.message || "No frames extracted.");
        const analysis = await analyzeVideo(account, videoEntry, videoEntry.frames);
        videoEntry.visualAnalysis = analysis.parsed;
        videoEntry.visualRawText = analysis.rawText;
        videoEntry.visualResponseId = analysis.responseId;
      } catch (error) {
        videoEntry.error = error.message;
      }

      await fs.writeFile(path.join(outputDir, "analysis-result.json"), JSON.stringify(result, null, 2), "utf8");
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    try {
      const summary = await analyzeAccountSummary(account);
      account.accountSummary = summary.parsed;
      account.accountSummaryRawText = summary.rawText;
      account.accountSummaryResponseId = summary.responseId;
    } catch (error) {
      account.accountSummaryError = error.message;
    }
  } catch (error) {
    account.error = error.message;
  }

  await fs.writeFile(path.join(outputDir, "analysis-result.json"), JSON.stringify(result, null, 2), "utf8");
}

const outputPath = path.join(outputDir, "analysis-result.json");
await fs.writeFile(outputPath, JSON.stringify(result, null, 2), "utf8");

console.log(
  JSON.stringify(
    {
      outputPath,
      outputDir,
      accounts: result.accounts.map((account) => ({
        handle: account.handle,
        country: account.country,
        followerCount: account.followerCount,
        accountSummary: account.accountSummary,
        videos: account.videos.map((video) => ({
          id: video.id,
          plays: video.plays,
          frameCount: video.frames?.length || 0,
          isTargetRelevant: video.visualAnalysis?.is_target_relevant,
          targetConfidence: video.visualAnalysis?.target_relevance_confidence,
          targetFit: video.visualAnalysis?.promotion_fit_for_target_keyword,
          isRoblox: video.visualAnalysis?.legacy_compat?.is_roblox_visual ?? video.visualAnalysis?.is_roblox_visual,
          isGame: video.visualAnalysis?.legacy_compat?.is_game_visual ?? video.visualAnalysis?.is_game_visual,
          creatorType: video.visualAnalysis?.creator_type_signal,
          contentFormat: video.visualAnalysis?.content_format,
          promotionFit: video.visualAnalysis?.promotion_fit_for_target_keyword ?? video.visualAnalysis?.legacy_compat?.promotion_fit_for_roblox_game,
          frameSources: [...new Set((video.frames || []).map((frame) => frame.source))],
          frameErrorCount: video.frameErrors?.length || 0,
          error: video.error,
        })),
        error: account.error,
      })),
    },
    null,
    2,
  ),
);
