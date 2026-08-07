import fs from "node:fs/promises";
import path from "node:path";
import { buildDiscoveryTarget } from "./tiktok-discovery-domain.mjs";

const inputPath = readArg("--input", "");
const keyword = readArg("--keyword", "");
const outputPathArg = readArg("--output", "");

if (!inputPath) {
  console.error("Usage: node tiktok-generic-score.mjs --input analysis-result.json [--keyword cat] [--output scored.json]");
  process.exit(1);
}

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 1) {
  return Number(Number(value || 0).toFixed(digits));
}

function avg(values) {
  const clean = values.filter(Number.isFinite);
  return clean.length ? clean.reduce((sum, value) => sum + value, 0) / clean.length : 0;
}

function engagementRate(video) {
  const plays = Math.max(Number(video.plays || 0), 1);
  return (Number(video.likes || 0) + Number(video.comments || 0) * 2 + Number(video.shares || 0) * 3 + Number(video.collects || 0) * 2) / plays;
}

function latestCreateTime(videos) {
  return Math.max(...videos.map((video) => Number(video.createTime || 0)), 0);
}

function recencyScore(days) {
  if (days <= 14) return 1;
  if (days <= 30) return 0.9;
  if (days <= 90) return 0.75;
  if (days <= 180) return 0.45;
  if (days <= 365) return 0.2;
  return 0.05;
}

function typeScore(type, mode) {
  if (mode === "amateur") {
    if (type === "amateur_personal") return 1;
    if (type === "professional_creator") return 0.65;
    if (type === "brand_or_shop") return 0.1;
    if (type === "repost_or_aggregation") return 0.15;
    return 0.45;
  }
  if (type === "professional_creator") return 1;
  if (type === "brand_or_shop") return 0.45;
  if (type === "amateur_personal") return 0.55;
  if (type === "repost_or_aggregation") return 0.2;
  return 0.5;
}

function riskScore(risk) {
  if (risk === "low") return 1;
  if (risk === "medium") return 0.65;
  if (risk === "high") return 0.2;
  return 0.75;
}

function targetRelevance(video, fallbackKeyword) {
  const analysis = video.visualAnalysis || {};
  if (typeof analysis.is_target_relevant === "boolean") {
    return analysis.is_target_relevant ? clamp(Number(analysis.target_relevance_confidence || 0.7)) : 0;
  }
  const compat = analysis.legacy_compat || analysis;
  if (/roblox/i.test(fallbackKeyword || "") && typeof compat.is_roblox_visual === "boolean") {
    return compat.is_roblox_visual ? clamp(Number(compat.roblox_confidence || 0.75)) : 0;
  }
  return 0.4;
}

function dominant(values, fallback = "unclear") {
  const counts = new Map();
  for (const value of values.filter(Boolean)) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || fallback;
}

function scoreAccount(account, target) {
  const videos = account.videos || [];
  const followers = Math.max(Number(account.followerCount || videos.find((video) => video.followers)?.followers || 0), 1);
  const views = videos.map((video) => Number(video.plays || 0));
  const ratios = views.map((plays) => plays / followers);
  const avgPlays = avg(views);
  const maxRatio = Math.max(...ratios, 0);
  const avgRatio = avg(ratios);
  const avgEngagement = avg(videos.map(engagementRate));
  const latest = latestCreateTime(videos);
  const now = Date.now() / 1000;
  const daysSinceLatest = latest ? Math.max(0, Math.floor((now - latest) / 86_400)) : 9999;
  const relevance = avg(videos.map((video) => targetRelevance(video, target.keyword)));
  const creatorType = dominant(videos.map((video) => video.visualAnalysis?.creator_type_signal));
  const brandSafety = avg(videos.map((video) => riskScore(video.visualAnalysis?.brand_safety_risk)));
  const commercialTrace = avg(videos.map((video) => (video.visualAnalysis?.has_product_or_brand_ui || video.visualAnalysis?.creator_type_signal === "brand_or_shop" ? 1 : 0)));
  const visualCoverage = videos.length ? videos.filter((video) => (video.frames || []).length > 0 && video.visualAnalysis).length / videos.length : 0;
  const recency = recencyScore(daysSinceLatest);

  const amateurParts = {
    targetRelevance: 25 * relevance,
    burstEfficiency: 20 * clamp(maxRatio / 5),
    authenticity: 20 * typeScore(creatorType, "amateur"),
    engagement: 15 * clamp(avgEngagement / 0.1),
    lowCommercialTrace: 10 * (1 - commercialTrace),
    recencyAndSafety: 10 * (0.55 * recency + 0.45 * brandSafety),
  };
  const professionalParts = {
    targetRelevance: 25 * relevance,
    scale: 15 * clamp(Math.log10(followers) / 6),
    viewEfficiency: 15 * clamp(avgRatio / 2),
    engagement: 15 * clamp(avgEngagement / 0.08),
    creatorMaturity: 15 * typeScore(creatorType, "professional"),
    recencyAndSafety: 15 * (0.5 * recency + 0.5 * brandSafety),
  };
  const sum = (parts) => Object.values(parts).reduce((total, value) => total + value, 0);
  const genericScore = 0.45 * sum(amateurParts) + 0.55 * sum(professionalParts);

  return {
    handle: account.handle,
    homepage: account.homepage,
    country: account.country,
    followers,
    sampledVideos: videos.length,
    visualCoverage: round(visualCoverage * 100, 0),
    latestVideoDate: latest ? new Date(latest * 1000).toISOString().slice(0, 10) : null,
    avgPlays: round(avgPlays, 0),
    maxViewFollowerRatio: round(maxRatio, 2),
    avgViewFollowerRatio: round(avgRatio, 2),
    weightedEngagementRate: round(avgEngagement * 100, 2),
    targetRelevance: round(relevance * 100, 0),
    creatorType,
    amateurViralScore: round(sum(amateurParts)),
    professionalCreatorScore: round(sum(professionalParts)),
    genericDiscoveryScore: round(genericScore),
    recommendation:
      genericScore >= 78 && relevance >= 0.65
        ? "keep"
        : genericScore >= 62 && relevance >= 0.45
          ? "review"
          : "reject",
    scoreParts: {
      amateur: Object.fromEntries(Object.entries(amateurParts).map(([key, value]) => [key, round(value)])),
      professional: Object.fromEntries(Object.entries(professionalParts).map(([key, value]) => [key, round(value)])),
    },
  };
}

const data = JSON.parse(await fs.readFile(inputPath, "utf8"));
const target = data.discoveryTarget || buildDiscoveryTarget({ keyword: keyword || data.keyword || "roblox", region: data.targetRegion || data.region || "" });
const accounts = (data.accounts || []).map((account) => scoreAccount(account, target)).sort((a, b) => b.genericDiscoveryScore - a.genericDiscoveryScore);
const report = {
  inputPath,
  generatedAt: new Date().toISOString(),
  discoveryTarget: target,
  accounts,
};
const outputPath = outputPathArg || path.join(path.dirname(inputPath), "generic-score-result.json");
await fs.writeFile(outputPath, JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({ outputPath, target, accounts }, null, 2));
