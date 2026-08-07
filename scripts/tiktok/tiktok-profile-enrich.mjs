import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cwd = path.dirname(fileURLToPath(import.meta.url));
const tikHubToken = process.env.TIKHUB_KEY;
const inputPath = readArg("--input", "");
const outputArg = readArg("--output", "");
const maxAccounts = Number(readArg("--limit", "200"));

if (!tikHubToken) {
  console.error("Missing TIKHUB_KEY.");
  process.exit(1);
}

const handles = dedupe([...(await handlesFromInput(inputPath)), ...handlesFromArgs()]).slice(0, maxAccounts);

if (!handles.length) {
  console.error("Usage: node tiktok-profile-enrich.mjs handle1 handle2 ... [--input result.json] [--limit 100]");
  process.exit(1);
}

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function handlesFromArgs() {
  return process.argv
    .slice(2)
    .filter((arg, index, argv) => {
      if (arg.startsWith("--")) return false;
      const previous = argv[index - 1];
      return !(previous && previous.startsWith("--"));
    })
    .flatMap((arg) => arg.split(","))
    .map(cleanHandle)
    .filter(Boolean);
}

async function handlesFromInput(filePath) {
  if (!filePath) return [];
  const json = JSON.parse(await fs.readFile(filePath, "utf8"));
  const accounts = json.accounts || json.finalAccounts || json.providers?.flatMap((provider) => provider.accounts || []) || [];
  return accounts
    .map((account) => account.handle || account.author || account.username || account.uniqueId || account.profile?.uniqueId)
    .map(cleanHandle)
    .filter(Boolean);
}

function cleanHandle(value) {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\/(?:www\.)?tiktok\.com\/@/i, "")
    .replace(/^@/, "")
    .split(/[/?#]/)[0];
}

function dedupe(values) {
  return [...new Set(values.filter(Boolean))];
}

function timestampSlug() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function toNumber(value) {
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function findUrls(text) {
  return dedupe(String(text || "").match(/https?:\/\/[^\s"'<>]+/gi) || []);
}

function findEmails(text) {
  return dedupe(String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
}

function classifyUrl(url) {
  const lower = String(url || "").toLowerCase();
  if (lower.includes("instagram.com")) return "instagram";
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "youtube";
  if (lower.includes("linktr.ee") || lower.includes("beacons.ai") || lower.includes("bio.site") || lower.includes("lit.link")) return "link_in_bio";
  if (lower.includes("wa.me") || lower.includes("whatsapp.com")) return "whatsapp";
  if (lower.includes("discord.gg") || lower.includes("discord.com")) return "discord";
  if (lower.includes("x.com") || lower.includes("twitter.com")) return "x_twitter";
  if (lower.includes("twitch.tv")) return "twitch";
  if (lower.includes("t.me") || lower.includes("telegram.me")) return "telegram";
  return "website";
}

function extractContacts({ handle, signature, bioLink }) {
  const bioUrl = typeof bioLink?.link === "string" ? bioLink.link : "";
  const text = [handle, signature, bioUrl].filter(Boolean).join("\n");
  const urls = dedupe([...findUrls(text), bioUrl].filter(Boolean));
  const emails = findEmails(text);
  const lower = text.toLowerCase();
  const contactIntent =
    emails.length > 0 ||
    /\b(business|booking|collab|collaboration|contact|inquir|pr|sponsor|partnership|仕事|案件|依頼|合作|商务)\b/i.test(text);
  return {
    emails,
    urls: urls.map((url) => ({ url, type: classifyUrl(url) })),
    hasEmail: emails.length > 0,
    hasBioLink: Boolean(bioUrl),
    hasContactIntent: contactIntent,
    contactKeywords: {
      business: /\b(business|booking|collab|collaboration|partnership|sponsor)\b/i.test(text),
      agency: /\b(manager|management|agency|mcn)\b/i.test(text),
      shop: /\b(shop|store|buy|order|coupon|discount)\b/i.test(text),
      riskyTrading: /\b(robux|rbx|bobux|bloxfi|account sale|top ?up|transfer|jajan|crypto|forex|casino|betting|loan)\b/i.test(lower),
    },
  };
}

function profileRiskFlags({ handle, user, stats, contacts }) {
  const signature = [handle, user.signature, user.bioLink?.link].filter(Boolean).join("\n");
  const lower = signature.toLowerCase();
  const flags = [];
  if (user.privateAccount || user.secret) flags.push("private_or_secret_account");
  if (!signature.trim()) flags.push("empty_bio");
  if (!contacts.hasEmail && !contacts.hasBioLink && !contacts.hasContactIntent) flags.push("no_public_contact_entry");
  if (user.ttSeller || user.commerceUserInfo?.commerceUser) flags.push("commerce_or_seller_account");
  if (contacts.contactKeywords.riskyTrading) flags.push("risky_trading_or_gray_market_terms");
  if (/\b(adult|onlyfans|casino|betting|forex|crypto|loan|nude|porn)\b/i.test(lower)) flags.push("sensitive_or_regulated_terms");
  if (toNumber(stats.followerCount) > 0 && toNumber(stats.videoCount) === 0) flags.push("followers_without_public_videos");
  return flags;
}

function brandSafetyScore(flags) {
  let score = 85;
  if (flags.includes("private_or_secret_account")) score -= 25;
  if (flags.includes("empty_bio")) score -= 8;
  if (flags.includes("no_public_contact_entry")) score -= 5;
  if (flags.includes("commerce_or_seller_account")) score -= 8;
  if (flags.includes("risky_trading_or_gray_market_terms")) score -= 35;
  if (flags.includes("sensitive_or_regulated_terms")) score -= 35;
  if (flags.includes("followers_without_public_videos")) score -= 15;
  return Math.max(0, Math.min(100, score));
}

async function fetchJson(pathname, params = {}, attempts = 2) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const url = new URL(`https://api.tikhub.io${pathname}`);
      for (const [key, value] of Object.entries(params)) {
        if (value != null && value !== "") url.searchParams.set(key, value);
      }
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${tikHubToken}`,
          "User-Agent": "Mozilla/5.0",
        },
        signal: AbortSignal.timeout(60_000),
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text.slice(0, 1000) };
      }
      if (res.status >= 400 || json.code >= 400 || json.detail?.code >= 400) {
        throw new Error(`HTTP ${res.status}, code ${json.code || json.detail?.code || ""}, ${json.message || json.detail?.message || json.raw || ""}`);
      }
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  throw lastError;
}

function normalizeProfile({ handle, countryData, webProfile, appProfile }) {
  const webUser = webProfile?.data?.userInfo?.user || {};
  const webStats = webProfile?.data?.userInfo?.stats || {};
  const appUser = appProfile?.data?.user || {};
  const user = {
    id: webUser.id || appUser.uid || appUser.id || countryData?.user_id || null,
    secUid: webUser.secUid || appUser.sec_uid || countryData?.sec_user_id || null,
    uniqueId: webUser.uniqueId || appUser.unique_id || handle,
    nickname: webUser.nickname || appUser.nickname || "",
    signature: webUser.signature || appUser.signature || "",
    avatar: webUser.avatarMedium || webUser.avatarLarger || appUser.avatar_medium?.url_list?.[0] || "",
    verified: Boolean(webUser.verified || appUser.verification_type > 0),
    privateAccount: Boolean(webUser.privateAccount || appUser.secret),
    secret: Boolean(webUser.secret || appUser.secret),
    language: webUser.language || appUser.language || "",
    bioLink: webUser.bioLink || appUser.bio_url || null,
    commerceUserInfo: webUser.commerceUserInfo || {},
    ttSeller: Boolean(webUser.ttSeller || appUser.tt_seller),
    createTime: webUser.createTime || appUser.create_time || null,
  };
  const stats = {
    followerCount: toNumber(webStats.followerCount || appUser.follower_count),
    followingCount: toNumber(webStats.followingCount || appUser.following_count),
    heartCount: toNumber(webStats.heartCount || webStats.heart || appUser.total_favorited),
    videoCount: toNumber(webStats.videoCount || appUser.aweme_count),
    diggCount: toNumber(webStats.diggCount || appUser.total_favorited),
  };
  const contacts = extractContacts({ handle, signature: user.signature, bioLink: user.bioLink });
  const flags = profileRiskFlags({ handle, user, stats, contacts });
  return {
    handle,
    homepage: `https://www.tiktok.com/@${handle}`,
    country: countryData?.country || null,
    user,
    stats,
    contacts,
    brandSafety: {
      profileScore: brandSafetyScore(flags),
      flags,
      level: flags.some((flag) => flag.includes("risky") || flag.includes("sensitive"))
        ? "high_risk"
        : flags.length
          ? "review"
          : "low_risk",
    },
  };
}

async function enrichHandle(handle) {
  const account = { handle, homepage: `https://www.tiktok.com/@${handle}` };
  try {
    const countryJson = await fetchJson("/api/v1/tiktok/app/v3/fetch_user_country_by_username", { username: handle });
    const countryData = countryJson.data || {};
    let webProfile = null;
    let appProfile = null;
    try {
      webProfile = await fetchJson("/api/v1/tiktok/web/fetch_user_profile", { uniqueId: handle });
    } catch (error) {
      account.webProfileError = error.message;
    }
    try {
      appProfile = await fetchJson("/api/v1/tiktok/app/v3/handler_user_profile", {
        unique_id: handle,
        user_id: countryData.user_id,
        sec_user_id: countryData.sec_user_id,
      });
    } catch (error) {
      account.appProfileError = error.message;
    }
    return { ...account, ...normalizeProfile({ handle, countryData, webProfile, appProfile }) };
  } catch (error) {
    return { ...account, error: error.message };
  }
}

const outputDir = path.join(cwd, "outputs", "tiktok_profile_enrichment", timestampSlug());
await fs.mkdir(outputDir, { recursive: true });
const result = {
  handles,
  generatedAt: new Date().toISOString(),
  outputDir,
  accounts: [],
};

for (const handle of handles) {
  const enriched = await enrichHandle(handle);
  result.accounts.push(enriched);
  await fs.writeFile(path.join(outputDir, "profile-enrichment-result.json"), JSON.stringify(result, null, 2), "utf8");
  await new Promise((resolve) => setTimeout(resolve, 300));
}

const outputPath = outputArg || path.join(outputDir, "profile-enrichment-result.json");
await fs.writeFile(outputPath, JSON.stringify(result, null, 2), "utf8");

console.log(
  JSON.stringify(
    {
      outputPath,
      accounts: result.accounts.map((account) => ({
        handle: account.handle,
        country: account.country,
        followers: account.stats?.followerCount,
        videos: account.stats?.videoCount,
        hasEmail: account.contacts?.hasEmail,
        hasBioLink: account.contacts?.hasBioLink,
        urlTypes: account.contacts?.urls?.map((item) => item.type),
        brandSafety: account.brandSafety,
        error: account.error,
      })),
    },
    null,
    2,
  ),
);
