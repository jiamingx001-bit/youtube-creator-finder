import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { buildDiscoveryTarget } from "./tiktok-discovery-domain.mjs";

const keyword = process.argv[2] || "roblox";
const region = process.argv[3] || "US";
const outputAccountCount = Number(process.argv[4] || 10);
const lookbackDays = Number(process.env.TIKTOK_LOOKBACK_DAYS || 90);
const minFollowers = Number(process.env.TIKTOK_MIN_FOLLOWERS || 10_000);
const candidateEnrichLimit = Number(process.env.TIKTOK_CANDIDATE_ENRICH_LIMIT || 45);
const searchPages = Number(process.env.TIKTOK_SEARCH_PAGES || 8);
const videosPerAccount = Number(process.env.TIKTOK_VIDEOS_PER_ACCOUNT || 5);
const commentsPerVideo = Number(process.env.TIKTOK_COMMENTS_PER_VIDEO || 30);
const nowSeconds = Math.floor(Date.now() / 1000);
const token = process.env.TIKHUB_KEY;
const discoveryTarget = buildDiscoveryTarget({ keyword, region });

if (!token) {
  console.error("Missing TIKHUB_KEY.");
  process.exit(1);
}

function httpsJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    https
      .get(url, { headers: { ...headers, "accept-encoding": "identity" }, timeout: 60_000 }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          let json;
          try {
            json = JSON.parse(body);
          } catch (error) {
            json = { raw: body.slice(0, 1000), parseError: error.message };
          }
          resolve({ httpStatus: res.statusCode, ms: Date.now() - started, json });
        });
      })
      .on("error", reject);
  });
}

function toEpochSeconds(value) {
  if (value == null) return null;
  if (typeof value === "number") return value > 10_000_000_000 ? Math.floor(value / 1000) : value;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function normalizeAweme(item, provider = "TikHub") {
  const a = item?.aweme_info || item;
  const author = a?.author || {};
  const stats = a?.statistics || a?.stats || {};
  const id = String(a?.aweme_id || a?.id || "");
  const username = author.unique_id || author.uniqueId || author.username || author.name;
  const createTime = toEpochSeconds(a?.create_time_utc || a?.create_time || a?.createTime);
  return {
    provider,
    id,
    desc: String(a?.desc || a?.text || a?.caption || "").slice(0, 500),
    url: a?.share_url || a?.url || a?.webVideoUrl || (username && id ? `https://www.tiktok.com/@${username}/video/${id}` : null),
    createTime,
    createTimeIso: createTime ? new Date(createTime * 1000).toISOString() : null,
    author: username,
    nickname: author.nickname,
    authorId: String(author.uid || author.id || author.user_id || ""),
    secUid: author.sec_uid || author.secUid,
    followers: Number(author.follower_count || author.followerCount || author.stats?.followerCount || 0),
    plays: Number(stats.play_count || stats.playCount || stats.views || 0),
    likes: Number(stats.digg_count || stats.diggCount || stats.likeCount || 0),
    comments: Number(stats.comment_count || stats.commentCount || 0),
    shares: Number(stats.share_count || stats.shareCount || 0),
    collects: Number(stats.collect_count || stats.collectCount || 0),
  };
}

function normalizeComment(comment) {
  return {
    id: String(comment.cid || comment.comment_id || ""),
    text: comment.text,
    likes: comment.digg_count,
    replies: comment.reply_comment_total || comment.reply_comment_count,
    language: comment.comment_language,
    createTime: toEpochSeconds(comment.create_time),
    user: {
      username: comment.user?.unique_id,
      nickname: comment.user?.nickname,
      uid: String(comment.user?.uid || ""),
      secUid: comment.user?.sec_uid,
    },
  };
}

function dedupeByVideo(videos) {
  const map = new Map();
  for (const video of videos) {
    if (video?.id && !map.has(video.id)) map.set(video.id, video);
  }
  return [...map.values()];
}

function median(values) {
  const clean = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!clean.length) return 0;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

function avg(values) {
  const clean = values.filter(Number.isFinite);
  return clean.length ? clean.reduce((sum, value) => sum + value, 0) / clean.length : 0;
}

function engagementRate(video) {
  return (video.likes + video.comments * 2 + video.shares * 3 + video.collects * 2) / Math.max(video.plays, 1);
}

function keywordTerms(value) {
  const terms = String(value || "")
    .toLowerCase()
    .replace(/[#_.,，。:：;；!?！？()[\]{}"'`]/g, " ")
    .split(/\s+/)
    .filter((term) => term.length >= 2);
  return [...new Set(terms)];
}

function isTargetRelated(video) {
  const text = `${video.desc || ""} ${video.url || ""}`.toLowerCase();
  const terms = keywordTerms(keyword);
  if (!terms.length) return true;
  return terms.some((term) => text.includes(term));
}

function computeScore(creator, videos) {
  const allVideos = dedupeByVideo(videos).sort((a, b) => (b.createTime || 0) - (a.createTime || 0));
  const recent = allVideos.filter((video) => video.createTime && nowSeconds - video.createTime <= lookbackDays * 86_400);
  const latest = recent.slice(0, videosPerAccount);
  const targetRecent = recent.filter(isTargetRelated);
  const targetLatest = latest.filter(isTargetRelated);
  const basis = targetRecent.length >= 3 ? targetRecent.slice(0, videosPerAccount) : latest;
  const views = basis.map((video) => video.plays);
  const followers = Math.max(creator.followers || basis.find((video) => video.followers)?.followers || 0, 1);
  const medianViews = median(views);
  const avgViews = avg(views);
  const maxViews = views.length ? Math.max(...views) : 0;
  const minViews = views.length ? Math.min(...views) : 0;
  const medianViewFollowerRatio = medianViews / followers;
  const avgViewFollowerRatio = avgViews / followers;
  const avgEngagementRate = avg(basis.map(engagementRate));
  const shareCollectRate = avg(basis.map((video) => (video.shares + video.collects) / Math.max(video.plays, 1)));
  const stabilityScore = avgViews ? Math.min(1, medianViews / avgViews) : 0;
  const floorStability = maxViews ? minViews / maxViews : 0;
  const updateFrequencyScore = Math.min(1, recent.length / 8);
  const targetRelevanceRate = latest.length ? targetLatest.length / latest.length : 0;
  const score =
    25 * Math.min(1, medianViewFollowerRatio / 5) +
    20 * Math.min(1, avgViewFollowerRatio / 8) +
    20 * Math.min(1, avgEngagementRate / 0.12) +
    10 * Math.min(1, shareCollectRate / 0.04) +
    15 * stabilityScore +
    10 * updateFrequencyScore;

  return {
    author: creator.author,
    handle: creator.author,
    homepage: `https://www.tiktok.com/@${creator.author}`,
    nickname: creator.nickname,
    secUid: creator.secUid,
    followers,
    score,
    recentVideoCount: recent.length,
    targetRecentVideoCount: targetRecent.length,
    targetRelevanceRate,
    latest5: latest,
    basisVideos: basis,
    metrics: {
      medianViews,
      avgViews,
      minViews,
      maxViews,
      medianViewFollowerRatio,
      avgViewFollowerRatio,
      avgEngagementRate,
      shareCollectRate,
      stabilityScore,
      floorStability,
      updateFrequencyScore,
    },
  };
}

function creatorCandidates(videos) {
  const map = new Map();
  for (const video of videos) {
    if (!video.author || !video.secUid || video.followers <= minFollowers) continue;
    const ratio = video.plays / Math.max(video.followers, 1);
    const previous = map.get(video.author);
    if (!previous || ratio > previous.bestRatio) {
      map.set(video.author, {
        author: video.author,
        nickname: video.nickname,
        secUid: video.secUid,
        followers: video.followers,
        bestRatio: ratio,
        bestVideo: video,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.bestRatio - a.bestRatio).slice(0, candidateEnrichLimit);
}

async function tikHubSearch() {
  const all = [];
  let offset = 0;
  for (let page = 0; page < searchPages; page += 1) {
    const url = new URL("https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_video_search_result");
    url.searchParams.set("keyword", keyword);
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("count", "20");
    url.searchParams.set("sort_type", "0");
    url.searchParams.set("publish_time", String(lookbackDays));
    url.searchParams.set("region", region);
    const r = await httpsJson(url, { Authorization: `Bearer ${token}` });
    const raw = Array.isArray(r.json?.data?.search_item_list) ? r.json.data.search_item_list : [];
    all.push(...raw.map((item) => normalizeAweme(item)));
    const next = r.json?.data?.cursor;
    if (!next || r.httpStatus >= 400 || r.json?.code >= 400) break;
    offset = next;
  }
  return dedupeByVideo(all);
}

async function tikHubUserPosts(creator) {
  const url = new URL("https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_user_post_videos_v2");
  url.searchParams.set("sec_user_id", creator.secUid);
  url.searchParams.set("max_cursor", "0");
  url.searchParams.set("count", "12");
  const r = await httpsJson(url, { Authorization: `Bearer ${token}` });
  const raw = Array.isArray(r.json?.data?.aweme_list) ? r.json.data.aweme_list : [];
  return raw.map((item) => normalizeAweme(item));
}

async function tikHubUserCountry(username) {
  const url = new URL("https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_user_country_by_username");
  url.searchParams.set("username", username);
  const r = await httpsJson(url, { Authorization: `Bearer ${token}` });
  const data = r.json?.data || {};
  return {
    country: data.country || null,
    userId: data.user_id ? String(data.user_id) : null,
    error: r.httpStatus >= 400 || r.json?.code >= 400 ? { httpStatus: r.httpStatus, code: r.json?.code, message: r.json?.message } : null,
  };
}

async function tikHubComments(video) {
  const url = new URL("https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_video_comments");
  url.searchParams.set("aweme_id", video.id);
  url.searchParams.set("cursor", "0");
  url.searchParams.set("count", String(commentsPerVideo));
  const r = await httpsJson(url, { Authorization: `Bearer ${token}` });
  const data = r.json?.data || {};
  const raw = Array.isArray(data.comments) ? data.comments : [];
  return {
    comments: raw.slice(0, commentsPerVideo).map(normalizeComment),
    total: data.total,
    error: r.httpStatus >= 400 || r.json?.code >= 400 ? { httpStatus: r.httpStatus, code: r.json?.code, message: r.json?.message } : null,
  };
}

const started = Date.now();
const searchVideos = await tikHubSearch();
const candidates = creatorCandidates(searchVideos);
const enriched = [];

for (const candidate of candidates) {
  try {
    const [profileVideos, countryInfo] = await Promise.all([tikHubUserPosts(candidate), tikHubUserCountry(candidate.author)]);
    const account = computeScore(candidate, [candidate.bestVideo, ...profileVideos]);
    account.accountCountry = countryInfo.country;
    account.country = countryInfo.country;
    account.accountCountryError = countryInfo.error;
    account.qualifies =
      account.followers > minFollowers &&
      account.latest5.length >= Math.min(3, videosPerAccount) &&
      account.targetRelevanceRate >= 0.4 &&
      account.metrics.medianViewFollowerRatio >= 1.5 &&
      account.metrics.avgEngagementRate >= 0.03 &&
      account.metrics.stabilityScore >= 0.2;
    account.rejectReasons = [
      account.accountCountry && account.accountCountry !== region ? `accountCountry=${account.accountCountry}` : null,
      account.targetRelevanceRate < 0.4 ? `targetRelevance=${Math.round(account.targetRelevanceRate * 100)}%` : null,
      account.latest5.length < Math.min(3, videosPerAccount) ? `latestVideos=${account.latest5.length}` : null,
      account.metrics.medianViewFollowerRatio < 1.5 ? `medianV/F=${account.metrics.medianViewFollowerRatio.toFixed(2)}` : null,
      account.metrics.avgEngagementRate < 0.03 ? `engagement=${account.metrics.avgEngagementRate.toFixed(3)}` : null,
      account.metrics.stabilityScore < 0.2 ? `stability=${account.metrics.stabilityScore.toFixed(2)}` : null,
    ].filter(Boolean);
    enriched.push(account);
  } catch (error) {
    enriched.push({ author: candidate.author, handle: candidate.author, secUid: candidate.secUid, followers: candidate.followers, error: error.message });
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const selected = enriched
  .filter((account) => account.author && !account.error)
  .sort((a, b) => {
    if (Number(b.qualifies) !== Number(a.qualifies)) return Number(b.qualifies) - Number(a.qualifies);
    if (Number(b.accountCountry === region) !== Number(a.accountCountry === region)) return Number(b.accountCountry === region) - Number(a.accountCountry === region);
    if (b.targetRelevanceRate !== a.targetRelevanceRate) return b.targetRelevanceRate - a.targetRelevanceRate;
    return b.score - a.score;
  })
  .slice(0, outputAccountCount);

for (const account of selected) {
  account.commentBatches = [];
  for (const video of account.latest5.slice(0, videosPerAccount)) {
    try {
      const batch = await tikHubComments(video);
      account.commentBatches.push({
        videoId: video.id,
        videoUrl: video.url,
        videoDesc: video.desc,
        videoPlays: video.plays,
        isTargetRelated: isTargetRelated(video),
        commentsFetched: batch.comments.length,
        totalComments: batch.total,
        error: batch.error,
        comments: batch.comments,
      });
    } catch (error) {
      account.commentBatches.push({ videoId: video.id, videoUrl: video.url, error: error.message, commentsFetched: 0, comments: [] });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const outputDir = path.join("outputs", "tikhub_keyword_discovery");
fs.mkdirSync(outputDir, { recursive: true });
const outputFile = path.join(outputDir, `tikhub-${region.toLowerCase()}-${keyword}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
const report = {
  keyword,
  searchRegion: region,
  discoveryTarget,
  lookbackDays,
  provider: "TikHub",
  criteria: {
    outputAccountCount,
    minFollowers,
    videosPerAccount,
    commentsPerVideo,
    highPotentialSignals: [
      "keyword search market",
      "recent video supply",
      "views-to-followers efficiency",
      "weighted engagement rate",
      "view stability",
      "hot comments availability",
    ],
  },
  elapsedMs: Date.now() - started,
  searchVideoCount: searchVideos.length,
  candidateCount: candidates.length,
  enrichedAccountCount: enriched.filter((account) => !account.error).length,
  qualifiedCount: enriched.filter((account) => account.qualifies).length,
  accounts: selected,
  topEnrichedPreview: enriched.slice(0, 20).map((account) => ({
    author: account.author,
    homepage: account.homepage || (account.author ? `https://www.tiktok.com/@${account.author}` : ""),
    accountCountry: account.accountCountry,
    followers: account.followers,
    score: account.score,
    recentVideoCount: account.recentVideoCount,
    targetRelevanceRate: account.targetRelevanceRate,
    medianViewFollowerRatio: account.metrics?.medianViewFollowerRatio,
    avgEngagementRate: account.metrics?.avgEngagementRate,
    stabilityScore: account.metrics?.stabilityScore,
    qualifies: account.qualifies,
    rejectReasons: account.rejectReasons,
    error: account.error,
  })),
  testedAt: new Date().toISOString(),
};
fs.writeFileSync(outputFile, JSON.stringify(report, null, 2), "utf8");

console.log(
  JSON.stringify(
    {
      outputFile,
      provider: report.provider,
      searchRegion: report.searchRegion,
      searchVideoCount: report.searchVideoCount,
      candidateCount: report.candidateCount,
      enrichedAccountCount: report.enrichedAccountCount,
      qualifiedCount: report.qualifiedCount,
      returnedAccountCount: report.accounts.length,
      accounts: report.accounts.map((account) => ({
        author: account.author,
        handle: account.handle || account.author,
        homepage: account.homepage || `https://www.tiktok.com/@${account.author}`,
        country: account.country || account.accountCountry,
        followers: account.followers,
        score: Number(account.score?.toFixed(1)),
        qualifies: account.qualifies,
        targetRelevanceRate: Number(account.targetRelevanceRate?.toFixed(2)),
        medianViewFollowerRatio: Number(account.metrics?.medianViewFollowerRatio?.toFixed(2)),
        avgEngagementRate: Number(account.metrics?.avgEngagementRate?.toFixed(3)),
        stabilityScore: Number(account.metrics?.stabilityScore?.toFixed(2)),
        commentsFetched: account.commentBatches.reduce((sum, batch) => sum + (batch.commentsFetched || 0), 0),
        rejectReasons: account.rejectReasons,
      })),
    },
    null,
    2,
  ),
);
