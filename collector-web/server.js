const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { Config, QuoteContext, ContentContext, Period, AdjustType, TradeSessions, NaiveDate } = require("longbridge");

const PORT = Number(process.env.COLLECTOR_PORT || 8899);
const PUBLIC_DIR = path.join(__dirname, "public");
let longbridgeContextsPromise = null;
if (!process.env.LONGBRIDGE_PRINT_QUOTE_PACKAGES) {
  process.env.LONGBRIDGE_PRINT_QUOTE_PACKAGES = "false";
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": contentType });
  res.end(text);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 2_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function toInt(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toNum(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function isoDurationToSeconds(isoDuration) {
  if (!isoDuration || typeof isoDuration !== "string") return "";
  const m = isoDuration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return "";
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const s = Number(m[3] || 0);
  return h * 3600 + min * 60 + s;
}

function formatDurationZh(totalSeconds) {
  const n = Number(totalSeconds);
  if (!Number.isFinite(n) || n < 0) return "";
  const sec = Math.floor(n);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}\u5c0f\u65f6${m}\u5206${s}\u79d2`;
  if (m > 0) return `${m}\u5206${s}\u79d2`;
  return `${s}\u79d2`;
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function toCsv(rows, columns) {
  const header = columns.map(csvEscape).join(",");
  const lines = rows.map((row) => columns.map((c) => csvEscape(row[c])).join(","));
  return [header, ...lines].join("\n");
}

function decodeXmlEntities(s) {
  if (!s) return "";
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#x2F;/gi, "/")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function cleanupNarrativeText(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/www\.\S+/g, " ")
    .replace(/\b(?:discord|telegram|tiktok|instagram|twitter|x\.com|facebook|patreon|boosty|vk|funpay|ggsell|support code)\b/gi, " ")
    .replace(/\b(?:profile|stream|streams|trial|subscribe|follow|support|bonus|free trial|promo code|creator code|wishlist)\b/gi, " ")
    .replace(/\b(?:download|join|check out|use code|link in bio|all links|socials|sponsor|sponsored|affiliate)\b/gi, " ")
    .replace(/\b(?:мой telegram|мой discord|ссылка в описании|поддержать канал|промокод|реферальная ссылка)\b/gi, " ")
    .replace(/[#@][\p{L}\p{N}_-]+/gu, " ")
    .replace(/[■□▪▫•★☆◆◇🔸🔹🔥]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isNoisyUnit(unit) {
  const lower = String(unit || "").toLowerCase();
  if (!lower) return true;
  if (/patreon|boosty|promo code|affiliate|sponsor|socials|link in bio|all links/i.test(lower)) return true;
  if (/^(https?:\/\/|www\.)/i.test(lower)) return true;
  if (/(discord|telegram|support|follow|subscribe|trial|profile|stream|стрим|поддержать|бесплатн)/i.test(lower)) return true;
  const colonCount = (lower.match(/:/g) || []).length;
  if (colonCount >= 3) return true;
  return false;
}

function parseXmlAttr(attrText, name) {
  const re = new RegExp(`${name}="([^"]*)"`);
  const m = attrText.match(re);
  return m ? decodeXmlEntities(m[1]) : "";
}

function chooseTrack(tracks) {
  if (!tracks.length) return null;
  const preferred = ["zh-Hans", "zh-Hant", "zh-CN", "zh-TW", "zh", "en"];
  const scored = tracks.map((t) => {
    const lang = (t.lang_code || "").toLowerCase();
    let pref = 999;
    for (let i = 0; i < preferred.length; i += 1) {
      if (lang === preferred[i].toLowerCase() || lang.startsWith(`${preferred[i].toLowerCase()}-`)) {
        pref = i;
        break;
      }
    }
    const asrPenalty = t.kind === "asr" ? 1 : 0;
    return { t, pref, asrPenalty };
  });

  scored.sort((a, b) => {
    if (a.pref !== b.pref) return a.pref - b.pref;
    return a.asrPenalty - b.asrPenalty;
  });
  return scored[0].t;
}

async function fetchTranscriptText(videoId) {
  const listUrl = `https://www.youtube.com/api/timedtext?type=list&v=${encodeURIComponent(videoId)}`;
  const listRes = await fetch(listUrl);
  if (!listRes.ok) return "";
  const listXml = await listRes.text();

  const tracks = [];
  const trackRe = /<track\b([^>]*)\/>/g;
  let m;
  while ((m = trackRe.exec(listXml)) !== null) {
    const attrs = m[1] || "";
    tracks.push({
      lang_code: parseXmlAttr(attrs, "lang_code"),
      kind: parseXmlAttr(attrs, "kind"),
      name: parseXmlAttr(attrs, "name")
    });
  }
  const chosen = chooseTrack(tracks);
  if (!chosen || !chosen.lang_code) return "";

  const tUrl = new URL("https://www.youtube.com/api/timedtext");
  tUrl.searchParams.set("v", videoId);
  tUrl.searchParams.set("lang", chosen.lang_code);
  if (chosen.name) tUrl.searchParams.set("name", chosen.name);
  if (chosen.kind) tUrl.searchParams.set("kind", chosen.kind);

  const txtRes = await fetch(tUrl.toString());
  if (!txtRes.ok) return "";
  const xml = await txtRes.text();

  const parts = [];
  const textRe = /<text\b[^>]*>([\s\S]*?)<\/text>/g;
  let tm;
  while ((tm = textRe.exec(xml)) !== null) {
    const line = decodeXmlEntities(tm[1] || "")
      .replace(/\n+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (line) parts.push(line);
  }

  return parts.join(" ").trim();
}

function summarizeTranscript(text) {
  if (!text) return "\u65e0\u6cd5\u603b\u7ed3";
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "\u65e0\u6cd5\u603b\u7ed3";

  const segments = clean.split(/(?<=[\u3002\uff01\uff1f.!?])/).map((s) => s.trim()).filter(Boolean);
  const picked = [];
  let len = 0;
  for (const s of segments) {
    if (s.length < 8) continue;
    if (len + s.length > 220) break;
    picked.push(s);
    len += s.length;
    if (picked.length >= 3) break;
  }

  const summary = picked.length ? picked.join(" ") : clean.slice(0, 220);
  return summary || "\u65e0\u6cd5\u603b\u7ed3";
}

function stripUrls(text) {
  return String(text || "").replace(/https?:\/\/\S+/g, " ").replace(/www\.\S+/g, " ");
}

function removePromoLines(text) {
  return String(text || "")
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => {
      const lower = line.toLowerCase();
      if (isNoisyUnit(lower)) return false;
      if (/(https?:\/\/|www\.)/i.test(lower)) return false;
      if (
        /\b(?:discord|telegram|instagram|twitter|x\.com|patreon|boosty|sponsor|affiliate|promo code|creator code|wishlist|follow me|join my)\b/i.test(
          lower
        )
      ) {
        return false;
      }
      if (/^[#@]/.test(lower)) return false;
      return true;
    })
    .join("\n");
}

function splitSummaryUnits(text) {
  const clean = cleanupNarrativeText(removePromoLines(stripUrls(text)));
  if (!clean) return [];
  return clean
    .split(/(?<=[\u3002\uff01\uff1f.!?])\s+|(?<=;)\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 10 && !/^(discord|support|subscribe|follow)\b/i.test(s) && !isNoisyUnit(s));
}

function pickRepresentativeUnits(text, terms, limit = 2) {
  const units = splitSummaryUnits(text);
  if (!units.length) return [];

  const scored = units.map((unit) => {
    const lower = unit.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (lower.includes(String(term).toLowerCase())) score += 1;
    }
    if (/[?？]/.test(unit)) score += 0.5;
    if (unit.length > 180) score -= 0.25;
    return { unit, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .map((x) => x.unit)
    .filter((unit, idx, arr) => arr.indexOf(unit) === idx)
    .slice(0, limit);
}

function shortenUnit(unit, limit = 70) {
  const clean = cleanupNarrativeText(unit);
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 3)}...`;
}

function pickDistinctUnits(units, limit = 2) {
  const out = [];
  for (const unit of units) {
    const clean = cleanupNarrativeText(unit);
    if (!clean || out.includes(clean)) continue;
    if (out.some((picked) => picked.includes(clean) || clean.includes(picked))) continue;
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function titleToTopic(title) {
  const clean = cleanupNarrativeText(String(title || "").replace(/[|｜【】\[\]()]/g, " "));
  return clean.slice(0, 90);
}

function topTerms(text, limit = 6) {
  const stop = new Set([
    "the",
    "and",
    "for",
    "you",
    "that",
    "this",
    "with",
    "from",
    "are",
    "was",
    "have",
    "your",
    "video",
    "youtube",
    "roblox",
    "\u8fd9\u4e2a",
    "\u4e00\u4e2a",
    "\u89c6\u9891",
    "\u4eca\u5929",
    "\u91cc\u9762"
  ]);
  const words = stripUrls(text)
    .toLowerCase()
    .match(/[\p{Script=Han}]{2,}|[a-z0-9][a-z0-9_-]{2,}/gu) || [];
  const counts = new Map();
  for (const w of words) {
    if (stop.has(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([w]) => w);
}

function compactSummary(sourceText, prefix, fallback = "\u65e0\u6cd5\u603b\u7ed3") {
  const clean = cleanupNarrativeText(sourceText);
  if (!clean) return fallback;

  const terms = topTerms(clean, 5);
  const units = splitSummaryUnits(clean).slice(0, 2);
  const topic = terms.length ? `\u4e3b\u8981\u56f4\u7ed5\uff1a${terms.join("\u3001")}\u3002` : "";
  const detail = units.length ? `\u6838\u5fc3\u4fe1\u606f\uff1a${units.join(" ")}` : clean.slice(0, 180);
  return `${prefix}${topic}${detail}`.slice(0, 320);
}

function extractChaptersFromDescription(description) {
  if (!description) return [];
  const lines = description.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const chapters = [];
  const re = /^((?:\d{1,2}:)?\d{1,2}:\d{2})\s+(.+)$/;
  for (const line of lines) {
    const m = line.match(re);
    if (m) chapters.push(`${m[1]} ${m[2]}`);
  }
  return chapters.slice(0, 20);
}

function collectSummaryEvidence(...groups) {
  return groups.flat().map((x) => cleanupNarrativeText(x)).filter(Boolean);
}

function findIntentUnits(units, patterns, limit = 2) {
  return pickDistinctUnits(
    units.filter((unit) => patterns.some((re) => re.test(unit))),
    limit
  );
}

function summarizeComments(commentThreads) {
  if (!Array.isArray(commentThreads) || commentThreads.length === 0) return "无法总结";

  const topLevelTexts = collectSummaryEvidence(commentThreads.map((thread) => thread.text));
  const replyTexts = collectSummaryEvidence(
    commentThreads.flatMap((thread) => (thread.replies || []).map((reply) => reply.text))
  );
  const creatorReplies = collectSummaryEvidence(
    commentThreads.flatMap((thread) => (thread.replies || []).filter((reply) => reply.isCreator).map((reply) => reply.text))
  );
  if (!topLevelTexts.length && !replyTexts.length) return "无法总结";

  const mergedTopLevel = topLevelTexts.join(" ");
  const terms = topTerms(`${mergedTopLevel} ${replyTexts.join(" ")}`, 6);
  const discussionUnits = pickDistinctUnits(pickRepresentativeUnits(mergedTopLevel, terms, 4), 2);
  const questionUnits = pickDistinctUnits(topLevelTexts.filter((text) => /[?？]/.test(text)), 2);
  const creatorReplyUnits = pickDistinctUnits(
    creatorReplies.length ? pickRepresentativeUnits(creatorReplies.join(" "), topTerms(creatorReplies.join(" "), 4), 2) : [],
    2
  );
  const concernTerms = terms.slice(2, 5).join("、");
  const discussTerms = terms.slice(0, 2).join("、");
  const questionRatio = topLevelTexts.length
    ? topLevelTexts.filter((text) => /[?？]/.test(text)).length / topLevelTexts.length
    : 0;
  const tone = questionRatio >= 0.35 ? "整体以提问、排错和求助为主。" : "整体更像是用后反馈、经验补充和观点讨论。";
  const discussSentence = discussionUnits.length
    ? `典型讨论集中在${shortenUnit(discussionUnits[0], 100)}${discussionUnits[1] ? `，也会延伸到${shortenUnit(discussionUnits[1], 90)}` : ""}。`
    : `评论主要围绕${discussTerms || "视频主题"}展开。`;
  const concernSentence = `大家最关心的是${concernTerms || discussTerms || "操作细节和效果"}这类问题。`;
  const questionSentence = questionUnits.length
    ? `比较集中的提问包括${shortenUnit(questionUnits[0], 100)}${questionUnits[1] ? `，以及${shortenUnit(questionUnits[1], 80)}` : ""}。`
    : "明确的提问不算多，更多是在补充体验或表达态度。";
  const replySentence = creatorReplyUnits.length
    ? `能确认的博主回复主要在回应${shortenUnit(creatorReplyUnits[0], 95)}${creatorReplyUnits[1] ? `，也提到${shortenUnit(creatorReplyUnits[1], 80)}` : ""}。`
    : "这批扩展评论里没有观察到可确认的博主集中回复。";
  return `评论区总结：${discussSentence}${concernSentence}${tone}${questionSentence}${replySentence}`.slice(0, 520);
}

function summarizeVideoWithSources({ title, description, transcript, chapters }) {
  const cleanTitle = cleanupNarrativeText(title);
  const cleanDescription = cleanupNarrativeText(removePromoLines(description));
  const chapterText = Array.isArray(chapters) ? chapters.join(" ") : "";
  const transcriptText = cleanupNarrativeText(transcript);
  const base = [cleanTitle, transcriptText, cleanupNarrativeText(chapterText), cleanDescription].filter(Boolean).join(" ");
  if (!base) return "无法总结";

  const terms = topTerms(base, 8);
  if (!terms.length) return compactSummary(base, "视频概括：");

  const processTopic = terms.slice(2, 5).join("、");
  const emphasisTopic = terms.slice(5, 8).join("、");
  const transcriptUnits = pickDistinctUnits(pickRepresentativeUnits(transcriptText, terms, 4), 3);
  const chapterUnits = pickDistinctUnits(pickRepresentativeUnits(cleanupNarrativeText(chapterText), terms, 3), 2);
  const descriptionUnits = pickDistinctUnits(pickRepresentativeUnits(cleanDescription, terms, 3), 2);
  const processUnits = pickDistinctUnits(
    [
      ...findIntentUnits(transcriptUnits, [/\b(?:show|showing|demo|demonstrate|walkthrough|test|build|setup|compare|using|install|fix)\b/i, /(?:演示|展示|实测|步骤|过程|安装|设置|对比|排查|制作|搭建)/]),
      ...findIntentUnits(chapterUnits, [/.+/]),
      ...findIntentUnits(descriptionUnits, [/\b(?:show|demo|guide|how to|walkthrough)\b/i, /(?:演示|教程|步骤|方法|流程)/])
    ],
    2
  );
  const emphasisUnits = pickDistinctUnits(
    [
      ...findIntentUnits(transcriptUnits, [/\b(?:important|note|warning|avoid|should|must|tip|mistake|problem|issue|result)\b/i, /(?:注意|重点|不要|建议|提醒|风险|问题|结果|区别|坑)/]),
      ...findIntentUnits(descriptionUnits, [/\b(?:important|warning|tips?)\b/i, /(?:注意|重点|建议|提醒)/]),
      ...chapterUnits
    ],
    2
  );
  const explainWhat = titleToTopic(cleanTitle) || `${terms.slice(0, 2).join("、") || "主题"}相关的内容`;
  const showProcess = processUnits[0]
    ? shortenUnit(processUnits[0], 110)
    : `${processTopic || terms.slice(0, 2).join("、") || "操作"}相关的使用和操作过程`;
  const emphasizeWhat = emphasisUnits[0]
    ? shortenUnit(emphasisUnits[0], 110)
    : `${emphasisTopic || processTopic || terms.slice(0, 2).join("、") || "核心要点"}相关的注意点和结果`;
  const chapterHint = Array.isArray(chapters) && chapters.length
    ? `结构上还结合了${chapters.slice(0, 2).join("、")}这类章节线索。`
    : "";
  const transcriptHint = transcript
    ? "总结主要依据标题、字幕、简介和章节信息。"
    : "未获取到字幕，总结主要依据标题、简介和章节信息。";
  return `视频概括：这个视频主要在讲${explainWhat}。博主重点演示了${showProcess}。内容里反复强调的是${emphasizeWhat}。${chapterHint}${transcriptHint}`.slice(0, 520);
}

function parseAuthorChannelId(snippet) {
  return snippet?.authorChannelId?.value || snippet?.authorChannelId || "";
}

async function fetchCommentReplies(apiKey, parentId, limit = 20) {
  const out = [];
  let pageToken = "";

  while (out.length < limit) {
    const pageSize = Math.min(100, limit - out.length);
    const data = await youtubeApi(apiKey, "comments", {
      part: "snippet",
      parentId,
      textFormat: "plainText",
      maxResults: pageSize,
      pageToken: pageToken || undefined
    });

    const rows = (data.items || [])
      .map((item) => {
        const snippet = item?.snippet || {};
        return {
          id: item?.id || "",
          text: String(snippet.textDisplay || "").replace(/\s+/g, " ").trim(),
          authorChannelId: parseAuthorChannelId(snippet)
        };
      })
      .filter((row) => row.text);

    out.push(...rows);
    pageToken = data.nextPageToken || "";
    if (!pageToken || rows.length === 0) break;
  }

  return out.slice(0, limit);
}

async function fetchTopComments(apiKey, videoId, videoChannelId, limit = 50) {
  const out = [];
  let pageToken = "";

  while (out.length < limit) {
    const pageSize = Math.min(100, limit - out.length);
    const data = await youtubeApi(apiKey, "commentThreads", {
      part: "snippet,replies",
      videoId,
      order: "relevance",
      textFormat: "plainText",
      maxResults: pageSize,
      pageToken: pageToken || undefined
    });

    const rows = [];
    for (const item of data.items || []) {
      const threadSnippet = item?.snippet || {};
      const topLevel = item?.snippet?.topLevelComment?.snippet || {};
      const topLevelCommentId = item?.snippet?.topLevelComment?.id || "";
      const topText = String(topLevel.textDisplay || "").replace(/\s+/g, " ").trim();
      if (!topText) continue;

      let replies = (item?.replies?.comments || [])
        .map((reply) => {
          const snippet = reply?.snippet || {};
          const authorChannelId = parseAuthorChannelId(snippet);
          return {
            id: reply?.id || "",
            text: String(snippet.textDisplay || "").replace(/\s+/g, " ").trim(),
            authorChannelId,
            isCreator: Boolean(videoChannelId) && authorChannelId === videoChannelId
          };
        })
        .filter((reply) => reply.text);

      const totalReplyCount = toInt(threadSnippet.totalReplyCount, 0);
      if (topLevelCommentId && totalReplyCount > replies.length) {
        try {
          const extraReplies = await fetchCommentReplies(apiKey, topLevelCommentId, Math.min(20, totalReplyCount));
          replies = extraReplies.map((reply) => ({
            ...reply,
            isCreator: Boolean(videoChannelId) && reply.authorChannelId === videoChannelId
          }));
        } catch {
          // Keep inline replies when expanded fetch fails.
        }
      }

      rows.push({
        id: item?.id || "",
        text: topText,
        authorChannelId: parseAuthorChannelId(topLevel),
        replies,
        totalReplyCount
      });
    }

    out.push(...rows);
    pageToken = data.nextPageToken || "";
    if (!pageToken || rows.length === 0) break;
  }

  return out.slice(0, limit);
}

async function mapLimit(arr, limit, fn) {
  const results = new Array(arr.length);
  let idx = 0;

  async function worker() {
    while (true) {
      const cur = idx;
      idx += 1;
      if (cur >= arr.length) return;
      results[cur] = await fn(arr[cur], cur);
    }
  }

  const workers = [];
  const n = Math.min(limit, Math.max(arr.length, 1));
  for (let i = 0; i < n; i += 1) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function getBooleanFlag(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const lower = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(lower)) return true;
  if (["0", "false", "no", "off"].includes(lower)) return false;
  return fallback;
}

function getCommentLimit(value, fallback = 50) {
  return Math.min(Math.max(toInt(value, fallback), 0), 100);
}

function defaultVideoSummary() {
  return "未生成摘要";
}

function defaultCommentSummary() {
  return "未生成评论摘要";
}

function getPublishedAfter(rangeKey) {
  const now = new Date();
  let d;
  if (rangeKey === "today") {
    d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  } else if (rangeKey === "week") {
    const day = now.getDay();
    const diffToMonday = day === 0 ? 6 : day - 1;
    d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
  } else if (rangeKey === "month") {
    d = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  } else if (rangeKey === "year") {
    d = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
  } else {
    return "";
  }
  return d.toISOString();
}

function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toNaiveDate(date) {
  return new NaiveDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function toMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

async function getLongbridgeContexts() {
  if (!longbridgeContextsPromise) {
    longbridgeContextsPromise = (async () => {
      const config = Config.fromApikeyEnv();
      const [quote, content] = await Promise.all([QuoteContext.new(config), ContentContext.new(config)]);
      return { quote, content };
    })().catch((error) => {
      longbridgeContextsPromise = null;
      throw error;
    });
  }
  return longbridgeContextsPromise;
}

function normalizeCode(raw) {
  const value = String(raw || "").trim().toUpperCase();
  if (!value) return "";
  if (/^[A-Z0-9._-]+\.(HK|US|SH|SZ|SG)$/.test(value)) return value;
  if (/^(HK|US|SH|SZ|SG)\.[A-Z0-9._-]+$/.test(value)) {
    const [market, ticker] = value.split(".");
    return `${ticker}.${market}`;
  }
  if (/^[A-Z]{1,5}$/.test(value)) return `${value}.US`;
  if (/^\d{5}$/.test(value)) return `${value}.HK`;
  if (/^\d{6}$/.test(value)) {
    if (value.startsWith("6")) return `${value}.SH`;
    return `${value}.SZ`;
  }
  return value;
}

function deriveNewsKeyword(code, snapshot) {
  if (snapshot?.name) return snapshot.name;
  const normalized = normalizeCode(code);
  return normalized.includes(".") ? normalized.split(".")[0] : normalized;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function ema(values, period) {
  if (!Array.isArray(values) || !values.length) return [];
  const multiplier = 2 / (period + 1);
  const result = [];
  let prev = Number(values[0]) || 0;
  result.push(prev);
  for (let i = 1; i < values.length; i += 1) {
    const current = Number(values[i]) || 0;
    prev = (current - prev) * multiplier + prev;
    result.push(prev);
  }
  return result;
}

function sma(values, period) {
  const result = [];
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += Number(values[i]) || 0;
    if (i >= period) sum -= Number(values[i - period]) || 0;
    result.push(i >= period - 1 ? sum / period : null);
  }
  return result;
}

function computeMacd(closePrices) {
  const ema12 = ema(closePrices, 12);
  const ema26 = ema(closePrices, 26);
  const dif = closePrices.map((_, idx) => ema12[idx] - ema26[idx]);
  const dea = ema(dif, 9);
  const histogram = dif.map((value, idx) => (value - dea[idx]) * 2);
  return closePrices.map((_, idx) => ({
    dif: Number(dif[idx].toFixed(4)),
    dea: Number(dea[idx].toFixed(4)),
    histogram: Number(histogram[idx].toFixed(4))
  }));
}

function computeRsi(closePrices, period = 14) {
  const gains = [0];
  const losses = [0];
  for (let i = 1; i < closePrices.length; i += 1) {
    const diff = (Number(closePrices[i]) || 0) - (Number(closePrices[i - 1]) || 0);
    gains.push(Math.max(diff, 0));
    losses.push(Math.max(-diff, 0));
  }

  const result = [];
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 0; i < closePrices.length; i += 1) {
    if (i < period) {
      avgGain += gains[i] || 0;
      avgLoss += losses[i] || 0;
      result.push(null);
      continue;
    }

    if (i === period) {
      avgGain /= period;
      avgLoss /= period;
    } else {
      avgGain = ((avgGain * (period - 1)) + (gains[i] || 0)) / period;
      avgLoss = ((avgLoss * (period - 1)) + (losses[i] || 0)) / period;
    }

    if (avgLoss === 0) {
      result.push(100);
      continue;
    }

    const rs = avgGain / avgLoss;
    result.push(Number((100 - 100 / (1 + rs)).toFixed(2)));
  }

  return result;
}

function computeKdj(kline, period = 9) {
  const result = [];
  let prevK = 50;
  let prevD = 50;

  for (let i = 0; i < kline.length; i += 1) {
    const start = Math.max(0, i - period + 1);
    const window = kline.slice(start, i + 1);
    const highest = Math.max(...window.map((item) => Number(item.high) || 0));
    const lowest = Math.min(...window.map((item) => Number(item.low) || 0));
    const close = Number(kline[i].close) || 0;
    const rsv = highest === lowest ? 50 : ((close - lowest) / (highest - lowest)) * 100;
    const k = (2 / 3) * prevK + (1 / 3) * rsv;
    const d = (2 / 3) * prevD + (1 / 3) * k;
    const j = 3 * k - 2 * d;
    prevK = k;
    prevD = d;
    result.push({
      k: Number(k.toFixed(2)),
      d: Number(d.toFixed(2)),
      j: Number(j.toFixed(2))
    });
  }

  return result;
}

function buildIndicators(kline) {
  const closes = kline.map((item) => Number(item.close) || 0);
  const macd = computeMacd(closes);
  const rsi = computeRsi(closes, 14);
  const kdj = computeKdj(kline, 9);
  return kline.map((item, idx) => ({
    time: item.time,
    macd: macd[idx],
    rsi: rsi[idx] === null ? null : Number(rsi[idx].toFixed(2)),
    kdj: kdj[idx]
  }));
}

function buildPriceStatus(snapshot, kline) {
  const lastPrice = Number(snapshot?.last_price) || 0;
  const prevClose = Number(snapshot?.prev_close) || 0;
  const changePct = prevClose ? ((lastPrice - prevClose) / prevClose) * 100 : 0;
  const highs = kline.map((item) => Number(item.high) || 0).filter(Boolean);
  const lows = kline.map((item) => Number(item.low) || 0).filter(Boolean);
  const closes = kline.map((item) => Number(item.close) || 0).filter(Boolean);
  if (!lastPrice || !highs.length || !lows.length || !closes.length) {
    return {
      changePct: Number(changePct.toFixed(2)),
      yearHigh: 0,
      yearLow: 0,
      distanceToHigh: null,
      distanceToLow: null,
      regime: "实时行情暂不可用",
      summary: "当前还没有拿到有效的行情/K线数据，价格状态暂时无法判断。"
    };
  }
  const yearHigh = highs.length ? Math.max(...highs) : lastPrice;
  const yearLow = lows.length ? Math.min(...lows) : lastPrice;
  const distanceToHigh = yearHigh ? ((yearHigh - lastPrice) / yearHigh) * 100 : 0;
  const distanceToLow = yearLow ? ((lastPrice - yearLow) / yearLow) * 100 : 0;
  const ma20 = sma(closes, 20).at(-1);
  const ma60 = sma(closes, 60).at(-1);
  let regime = "区间整理";

  if (lastPrice && yearHigh && distanceToHigh <= 5) regime = "接近年内高位";
  else if (lastPrice && yearLow && distanceToLow <= 5) regime = "接近年内低位";
  else if (ma20 && ma60 && lastPrice > ma20 && ma20 > ma60) regime = "中期趋势偏强";
  else if (ma20 && ma60 && lastPrice < ma20 && ma20 < ma60) regime = "中期趋势偏弱";

  return {
    changePct: Number(changePct.toFixed(2)),
    yearHigh: Number(yearHigh.toFixed(2)),
    yearLow: Number(yearLow.toFixed(2)),
    distanceToHigh: Number(distanceToHigh.toFixed(2)),
    distanceToLow: Number(distanceToLow.toFixed(2)),
    regime,
    summary:
      changePct >= 2
        ? "当前价格状态偏强，日内表现活跃。"
        : changePct <= -2
        ? "当前价格状态偏弱，短线承压。"
        : `当前价格处于${regime}，等待新的方向选择。`
  };
}

function getLookbackSlice(kline, days) {
  return kline.slice(Math.max(0, kline.length - days));
}

function classifySentiment(feedItems) {
  const bullishHints = ["看多", "上涨", "突破", "买入", "乐观", "利好", "反弹", "bull", "breakout", "upside", "strong"];
  const bearishHints = ["看空", "下跌", "卖出", "悲观", "利空", "风险", "bear", "drop", "weak", "panic", "overvalued"];
  let bullish = 0;
  let bearish = 0;
  let neutral = 0;

  const topOpinions = [];
  for (const item of feedItems) {
    const text = `${item.title || ""} ${item.desc || item.description || ""}`.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    const bullScore = bullishHints.reduce((sum, hint) => sum + (lower.includes(hint) ? 1 : 0), 0);
    const bearScore = bearishHints.reduce((sum, hint) => sum + (lower.includes(hint) ? 1 : 0), 0);
    if (bullScore > bearScore) bullish += 1;
    else if (bearScore > bullScore) bearish += 1;
    else neutral += 1;
    if (topOpinions.length < 5) {
      topOpinions.push({
        text: text.slice(0, 120),
        publishedAt: normalizePublishTime(item.publish_time || item.publishedAt || "")
      });
    }
  }

  const total = bullish + bearish + neutral || 1;
  const bullPct = Math.round((bullish / total) * 100);
  const bearPct = Math.round((bearish / total) * 100);
  const neutralPct = Math.round((neutral / total) * 100);

  let label = "分歧较大";
  if (bullPct >= 55) label = "偏乐观";
  else if (bearPct >= 45) label = "偏谨慎";

  return {
    bullish,
    bearish,
    neutral,
    bullPct,
    bearPct,
    neutralPct,
    label,
    topOpinions
  };
}

function buildFearGreed(sentiment, priceStatus, capitalFlow) {
  const recentNet = (capitalFlow || []).slice(-5).reduce((sum, item) => sum + toMoney(item.inflow || item.in_flow || item.main_in_flow || 0), 0);
  const fear = clamp(
    sentiment.bearPct * 0.45 +
      Math.max(0, -priceStatus.changePct) * 8 +
      (recentNet < 0 ? 12 : -6) +
      (priceStatus.distanceToLow < 8 ? 10 : 0),
    0,
    100
  );

  return {
    score: Number(fear.toFixed(1)),
    label: fear >= 70 ? "偏恐慌" : fear >= 45 ? "分歧较大" : "相对稳定"
  };
}

function buildCapitalSummary(distribution, capitalFlow) {
  const recent = (capitalFlow || []).slice(-5);
  const netSeries = recent.map((item) => ({
    time: item.capital_flow_item_time || item.last_valid_time || item.update_time || "",
    value: toMoney(item.main_in_flow || item.in_flow || 0)
  }));
  const latestNet = netSeries.at(-1)?.value || 0;
  const bucketSummary = [
    { key: "super", label: "特大单", inflow: toMoney(distribution.capital_in_super), outflow: toMoney(distribution.capital_out_super) },
    { key: "big", label: "大单", inflow: toMoney(distribution.capital_in_big), outflow: toMoney(distribution.capital_out_big) },
    { key: "mid", label: "中单", inflow: toMoney(distribution.capital_in_mid), outflow: toMoney(distribution.capital_out_mid) },
    { key: "small", label: "小单", inflow: toMoney(distribution.capital_in_small), outflow: toMoney(distribution.capital_out_small) }
  ].map((item) => ({ ...item, net: Number((item.inflow - item.outflow).toFixed(2)) }));

  const dominant = [...bucketSummary].sort((a, b) => Math.abs(b.net) - Math.abs(a.net))[0];
  return {
    latestNet: Number(latestNet.toFixed(2)),
    trendLabel: latestNet > 0 ? "近端资金偏流入" : latestNet < 0 ? "近端资金偏流出" : "近端资金平衡",
    buckets: bucketSummary,
    series: netSeries,
    dominant
  };
}

function normalizePublishTime(value) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (Number.isFinite(n)) {
    const ms = n > 1e12 ? n : n * 1000;
    return new Date(ms).toISOString();
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function buildTodayEvents(newsItems) {
  const today = formatDate(new Date());
  return newsItems
    .map((item) => ({
      title: item.title || "",
      publishTime: normalizePublishTime(item.publish_time),
      url: item.url || ""
    }))
    .filter((item) => item.publishTime && formatDate(new Date(item.publishTime)) === today)
    .slice(0, 8)
    .sort((a, b) => new Date(b.publishTime) - new Date(a.publishTime));
}

function buildWatchPoints({ priceStatus, sentiment, capital, digest, todayEvents, indicators }) {
  const points = [];
  if (priceStatus.distanceToHigh <= 5) points.push("股价已接近年内高位，关注是否继续放量突破还是高位震荡。");
  if (priceStatus.distanceToLow <= 5) points.push("股价靠近年内低位，关注是否出现止跌信号和资金回流。");
  if (sentiment.label === "分歧较大") points.push("社区观点分化明显，下一步要观察情绪是否向单边收敛。");
  if (capital.dominant?.net > 0) points.push(`当前${capital.dominant.label}净流入更明显，留意后续 1-3 个交易日是否延续。`);
  if (capital.dominant?.net < 0) points.push(`当前${capital.dominant.label}净流出更明显，注意短线抛压是否继续释放。`);
  if ((todayEvents || []).length) points.push("今天已有新事件落地，留意明天开盘后的价格反馈和成交量变化。");
  if (digest.direction === "neutral") points.push("新闻层面暂未形成明确单边结论，重点观察后续是否出现新的增量信息。");
  const latestIndicator = indicators.at(-1);
  if (latestIndicator?.rsi !== null && latestIndicator?.rsi >= 70) points.push("RSI 已进入偏高区，关注短线是否出现技术性降温。");
  if (latestIndicator?.rsi !== null && latestIndicator?.rsi <= 30) points.push("RSI 已进入偏低区，关注是否出现超跌反弹。");
  return points.slice(0, 5);
}

async function runFutuScript(scriptPath, args) {
  return execFileJson(PYTHON_BIN, [scriptPath, ...args], { cwd: path.dirname(scriptPath) });
}

async function fetchSnapshot(code) {
  const script = path.join(FUTU_SKILL_DIR, "quote", "get_snapshot.py");
  const payload = await runFutuScript(script, [code, "--json"]);
  return payload?.data?.[0] || null;
}

async function fetchKline(code) {
  const script = path.join(FUTU_SKILL_DIR, "quote", "get_kline.py");
  const today = new Date();
  const start = new Date(today);
  start.setFullYear(today.getFullYear() - 1);
  const payload = await runFutuScript(script, [code, "--ktype", "1d", "--start", formatDate(start), "--end", formatDate(today), "--num", "365", "--json"]);
  return Array.isArray(payload?.data) ? payload.data : [];
}

async function fetchCapitalFlow(code) {
  const script = path.join(FUTU_SKILL_DIR, "quote", "get_capital_flow.py");
  const payload = await runFutuScript(script, [code, "--period-type", "2", "--json"]);
  return Array.isArray(payload?.data) ? payload.data : [];
}

async function fetchCapitalDistribution(code) {
  const script = path.join(FUTU_SKILL_DIR, "quote", "get_capital_distribution.py");
  const payload = await runFutuScript(script, [code, "--json"]);
  return payload || {};
}

async function fetchNewsSearch(keyword, size = 10, newsType = 1) {
  const url = new URL("https://ai-news-search.futunn.com/news_search");
  url.searchParams.set("keyword", keyword);
  url.searchParams.set("size", String(size));
  url.searchParams.set("news_type", String(newsType));
  url.searchParams.set("sort_type", "2");
  url.searchParams.set("lang", "zh-CN");
  const res = await fetch(url, {
    headers: { "User-Agent": "futu-news-search/0.0.2 (Skill)" }
  });
  const payload = await res.json();
  if (!res.ok || payload?.code !== 0) throw new Error(payload?.message || "News API error");
  return Array.isArray(payload?.data) ? payload.data : [];
}

async function fetchStockFeed(keyword, size = 30) {
  const url = new URL("https://ai-news-search.futunn.com/stock_feed");
  url.searchParams.set("keyword", keyword);
  url.searchParams.set("size", String(size));
  const res = await fetch(url, {
    headers: { "User-Agent": "futu-comment-sentiment/0.0.2 (Skill)" }
  });
  const payload = await res.json();
  if (!res.ok || payload?.code !== 0) throw new Error(payload?.message || "Stock feed API error");
  return Array.isArray(payload?.data) ? payload.data : [];
}

function buildDigestFromNews(keyword, newsItems) {
  const items = (newsItems || []).slice(0, 5);
  if (!items.length) {
    return {
      title: `${keyword} 个股解读`,
      direction: "neutral",
      conclusion: "当前没有抓到足够的新资讯，暂时无法形成有效的个股解读。",
      signals: ["等待更多新的公告、研报或新闻催化。"],
      evidence: []
    };
  }

  const joined = items.map((item) => item.title || "").join(" ").toLowerCase();
  const positiveWords = ["增长", "回购", "创新高", "合作", "上调", "利好", "beat", "surge", "buyback", "upgrade"];
  const negativeWords = ["下调", "裁员", "调查", "诉讼", "风险", "下滑", "miss", "warning", "lawsuit", "drop"];
  const positiveScore = positiveWords.reduce((sum, word) => sum + (joined.includes(word) ? 1 : 0), 0);
  const negativeScore = negativeWords.reduce((sum, word) => sum + (joined.includes(word) ? 1 : 0), 0);
  const direction = positiveScore > negativeScore ? "bullish" : negativeScore > positiveScore ? "bearish" : "neutral";

  return {
    title: `${keyword} 个股解读`,
    direction,
    conclusion:
      direction === "bullish"
        ? "最新信息整体偏积极，市场对后续业绩或催化的预期正在改善。"
        : direction === "bearish"
        ? "最新信息整体偏谨慎，短期更需要确认风险是否持续发酵。"
        : "最新信息偏中性，更多像是增量更新，暂未形成明确单边叙事。",
    signals: items.slice(0, 4).map((item) => item.title || "").filter(Boolean),
    evidence: items.slice(0, 3).map((item) => ({
      title: item.title || "",
      url: item.url || "",
      publishTime: normalizePublishTime(item.publish_time)
    }))
  };
}

function buildCapitalSummary(distribution, capitalFlow) {
  const recent = (capitalFlow || []).slice(-5);
  const netSeries = recent.map((item) => ({
    time: item.capital_flow_item_time || item.last_valid_time || item.update_time || item.timestamp || "",
    value: toMoney(item.inflow || item.main_in_flow || item.in_flow || 0)
  }));
  const latestNet = netSeries.at(-1)?.value || 0;
  const capitalIn = distribution?.capitalIn || {};
  const capitalOut = distribution?.capitalOut || {};
  const bucketSummary = [
    { key: "super", label: "特大单", inflow: toMoney(distribution?.capital_in_super), outflow: toMoney(distribution?.capital_out_super) },
    { key: "big", label: "大单", inflow: toMoney(capitalIn.large || distribution?.capital_in_big), outflow: toMoney(capitalOut.large || distribution?.capital_out_big) },
    { key: "mid", label: "中单", inflow: toMoney(capitalIn.medium || distribution?.capital_in_mid), outflow: toMoney(capitalOut.medium || distribution?.capital_out_mid) },
    { key: "small", label: "小单", inflow: toMoney(capitalIn.small || distribution?.capital_in_small), outflow: toMoney(capitalOut.small || distribution?.capital_out_small) }
  ].map((item) => ({ ...item, net: Number((item.inflow - item.outflow).toFixed(2)) }));

  const dominant = [...bucketSummary].sort((a, b) => Math.abs(b.net) - Math.abs(a.net))[0];
  return {
    latestNet: Number(latestNet.toFixed(2)),
    trendLabel: latestNet > 0 ? "近端资金偏流入" : latestNet < 0 ? "近端资金偏流出" : "近端资金平衡",
    buckets: bucketSummary.filter((item) => item.inflow !== 0 || item.outflow !== 0 || item.key === "super"),
    series: netSeries,
    dominant
  };
}

function buildTodayEvents(newsItems) {
  const today = formatDate(new Date());
  return newsItems
    .map((item) => ({
      title: item.title || "",
      publishTime: normalizePublishTime(item.publish_time || item.publishedAt),
      url: item.url || ""
    }))
    .filter((item) => item.publishTime && formatDate(new Date(item.publishTime)) === today)
    .slice(0, 8)
    .sort((a, b) => new Date(b.publishTime) - new Date(a.publishTime));
}

function buildDigestFromNews(keyword, newsItems) {
  const items = (newsItems || []).slice(0, 5);
  if (!items.length) {
    return {
      title: `${keyword} 个股解读`,
      direction: "neutral",
      conclusion: "当前没有抓到足够的新资讯，暂时无法形成有效的个股解读。",
      signals: ["等待更多新的公告、研报或新闻催化。"],
      evidence: []
    };
  }

  const joined = items.map((item) => `${item.title || ""} ${item.description || ""}`.toLowerCase()).join(" ");
  const positiveWords = ["增长", "回购", "创新高", "合作", "上调", "利好", "beat", "surge", "buyback", "upgrade"];
  const negativeWords = ["下调", "裁员", "调查", "诉讼", "风险", "下滑", "miss", "warning", "lawsuit", "drop"];
  const positiveScore = positiveWords.reduce((sum, word) => sum + (joined.includes(word) ? 1 : 0), 0);
  const negativeScore = negativeWords.reduce((sum, word) => sum + (joined.includes(word) ? 1 : 0), 0);
  const direction = positiveScore > negativeScore ? "bullish" : negativeScore > positiveScore ? "bearish" : "neutral";

  return {
    title: `${keyword} 个股解读`,
    direction,
    conclusion:
      direction === "bullish"
        ? "最新信息整体偏积极，市场对后续业绩或催化的预期正在改善。"
        : direction === "bearish"
        ? "最新信息整体偏谨慎，短期更需要确认风险是否持续发酵。"
        : "最新信息偏中性，更多像是增量更新，暂未形成明确单边叙事。",
    signals: items.slice(0, 4).map((item) => item.title || item.description || "").filter(Boolean),
    evidence: items.slice(0, 3).map((item) => ({
      title: item.title || item.description || "",
      url: item.url || "",
      publishTime: normalizePublishTime(item.publish_time || item.publishedAt)
    }))
  };
}

async function fetchSnapshot(code) {
  const { quote } = await getLongbridgeContexts();
  const [quotes, statics] = await Promise.all([quote.quote([code]), quote.staticInfo([code])]);
  const rawQuote = quotes?.[0];
  const rawStatic = statics?.[0];
  if (!rawQuote && !rawStatic) return null;
  return {
    code,
    name: rawStatic?.nameCn || rawStatic?.nameEn || rawStatic?.nameHk || code,
    name_en: rawStatic?.nameEn || "",
    exchange: rawStatic?.exchange || "",
    currency: rawStatic?.currency || "",
    lot_size: rawStatic?.lotSize || 0,
    last_price: toMoney(rawQuote?.lastDone),
    prev_close: toMoney(rawQuote?.prevClose),
    open_price: toMoney(rawQuote?.open),
    high_price: toMoney(rawQuote?.high),
    low_price: toMoney(rawQuote?.low),
    volume: Number(rawQuote?.volume) || 0,
    turnover: toMoney(rawQuote?.turnover),
    update_time: rawQuote?.timestamp || "",
    trade_status: rawQuote?.tradeStatus || "",
    pre_market: rawQuote?.preMarketQuote || null,
    post_market: rawQuote?.postMarketQuote || null
  };
}

async function fetchKline(code) {
  const { quote } = await getLongbridgeContexts();
  const today = new Date();
  const start = new Date(today);
  start.setFullYear(today.getFullYear() - 1);
  const payload = await quote.historyCandlesticksByDate(code, Period.Day, AdjustType.NoAdjust, toNaiveDate(start), toNaiveDate(today), TradeSessions.Intraday);
  return (payload || []).map((item) => ({
    time: item.timestamp || "",
    open: toMoney(item.open),
    high: toMoney(item.high),
    low: toMoney(item.low),
    close: toMoney(item.close),
    volume: Number(item.volume) || 0,
    turnover: toMoney(item.turnover),
    trade_session: item.tradeSession || ""
  }));
}

async function fetchCapitalFlow(code) {
  const { quote } = await getLongbridgeContexts();
  const payload = await quote.capitalFlow(code);
  return Array.isArray(payload) ? payload : [];
}

async function fetchCapitalDistribution(code) {
  const { quote } = await getLongbridgeContexts();
  return (await quote.capitalDistribution(code)) || {};
}

async function fetchNewsSearch(code, size = 10) {
  const { content } = await getLongbridgeContexts();
  const payload = await content.news(code);
  return Array.isArray(payload) ? payload.slice(0, size) : [];
}

async function fetchStockFeed(code, size = 30) {
  const { content } = await getLongbridgeContexts();
  const payload = await content.topics(code);
  return Array.isArray(payload) ? payload.slice(0, size) : [];
}

async function collectStockDashboard(code) {
  const normalizedCode = normalizeCode(code);
  if (!normalizedCode) throw new Error("Missing stock code");

  let snapshot = null;
  let kline = [];
  let capitalFlow = [];
  let capitalDistribution = {};
  const warnings = [];

  await Promise.allSettled([
    fetchSnapshot(normalizedCode).then((data) => {
      snapshot = data;
    }),
    fetchKline(normalizedCode).then((data) => {
      kline = data;
    }),
    fetchCapitalFlow(normalizedCode).then((data) => {
      capitalFlow = data;
    }),
    fetchCapitalDistribution(normalizedCode).then((data) => {
      capitalDistribution = data;
    })
  ]).then((results) => {
    results.forEach((result, idx) => {
      if (result.status === "rejected") {
        const labels = ["snapshot", "kline", "capitalFlow", "capitalDistribution"];
        warnings.push(`${labels[idx]} unavailable: ${result.reason?.message || result.reason}`);
      }
    });
  });

  const keyword = deriveNewsKeyword(normalizedCode, snapshot);
  let newsItems = [];
  let feedItems = [];
  await Promise.allSettled([
    fetchNewsSearch(normalizedCode, 10).then((data) => {
      newsItems = data;
    }),
    fetchStockFeed(normalizedCode, 30).then((data) => {
      feedItems = data;
    })
  ]).then((results) => {
    results.forEach((result, idx) => {
      if (result.status === "rejected") {
        warnings.push(`${idx === 0 ? "news" : "sentiment"} unavailable: ${result.reason?.message || result.reason}`);
      }
    });
  });

  const indicators = kline.length ? buildIndicators(kline) : [];
  const priceStatus = buildPriceStatus(snapshot, kline);
  const sentiment = classifySentiment(feedItems);
  const fearGreed = buildFearGreed(sentiment, priceStatus, capitalFlow);
  const capital = buildCapitalSummary(capitalDistribution, capitalFlow);
  const digest = buildDigestFromNews(keyword, newsItems);
  const todayEvents = buildTodayEvents(newsItems);
  const watchPoints = buildWatchPoints({ priceStatus, sentiment, capital, digest, todayEvents, indicators });

  return {
    code: normalizedCode,
    keyword,
    updatedAt: new Date().toISOString(),
    snapshot,
    priceStatus,
    trend: {
      kline,
      indicators,
      views: {
        d7: getLookbackSlice(kline, 7),
        d30: getLookbackSlice(kline, 30),
        d90: getLookbackSlice(kline, 90),
        y1: kline
      }
    },
    sentiment: {
      ...sentiment,
      fearGreed
    },
    capital,
    digest,
    todayEvents,
    watchPoints,
    warnings
  };
}

function passUploadDateExact(publishedAt, rangeKey, now = new Date()) {
  if (!rangeKey || rangeKey === "all") return true;
  if (!publishedAt) return false;
  const d = new Date(publishedAt);
  if (Number.isNaN(d.getTime())) return false;

  if (rangeKey === "today") {
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  }
  if (rangeKey === "week") {
    const day = now.getDay();
    const diffToMonday = day === 0 ? 6 : day - 1;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
    return d >= start && d <= now;
  }
  if (rangeKey === "month") {
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  }
  if (rangeKey === "year") {
    return d.getFullYear() === now.getFullYear();
  }
  return true;
}

function passViewsRange(viewCount, minViews, maxViews) {
  const n = Number(viewCount);
  if (!Number.isFinite(n)) return false;
  if (Number.isFinite(minViews) && n < minViews) return false;
  if (Number.isFinite(maxViews) && n > maxViews) return false;
  return true;
}

function isLiveVideo(item) {
  const snippet = item.snippet || {};
  const details = item.contentDetails || {};
  const liveDetails = item.liveStreamingDetails || null;
  const liveState = snippet.liveBroadcastContent || "none";
  if (liveState && liveState !== "none") return true;
  if (liveDetails) return true;
  if (!details.duration || details.duration === "P0D" || details.duration === "PT0S") return true;
  return false;
}

function mapStopReason(reason) {
  if (reason === "target_reached") return "\u8fbe\u5230\u76ee\u6807\u7ed3\u679c\u6570";
  if (reason === "scan_limit_reached") return "\u8fbe\u5230\u6700\u5927\u626b\u63cf\u6570";
  if (reason === "no_more_results") return "\u6ca1\u6709\u66f4\u591a\u641c\u7d22\u7ed3\u679c";
  return "\u5df2\u5b8c\u6210";
}

async function youtubeApi(apiKey, endpoint, params) {
  const merged = { key: apiKey, ...params };
  const clean = {};
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === null || v === "") continue;
    clean[k] = String(v);
  }

  const query = new URLSearchParams(clean);
  const url = `https://www.googleapis.com/youtube/v3/${endpoint}?${query.toString()}`;
  const safeUrl = url.replace(/([?&]key=)[^&]+/i, "$1***");

  const res = await fetch(url);
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`YouTube API parse error (${endpoint})`);
  }

  if (!res.ok) {
    const msg = data?.error?.message || `${res.status} ${res.statusText}`;
    throw new Error(`YouTube API error (${endpoint}): ${msg} | request=${safeUrl}`);
  }
  return data;
}

async function collectData(payload) {
  const apiKey = String(payload.apiKey || "").trim();
  const query = String(payload.query || "").trim();
  const targetCount = Math.min(Math.max(toInt(payload.targetCount, 10), 1), 300);
  const scanLimit = Math.min(Math.max(toInt(payload.scanLimit, 200), 1), 1000);
  const minViews = Math.max(0, toNum(payload.minViews, 0));
  const maxViewsRaw = toNum(payload.maxViews, Number.MAX_SAFE_INTEGER);
  const maxViews = maxViewsRaw > 0 ? maxViewsRaw : Number.MAX_SAFE_INTEGER;
  const order = String(payload.order || "relevance");
  const uploadDate = String(payload.uploadDate || "all");
  const rawRegionCode = String(payload.regionCode || "").trim().toUpperCase();
  const regionCode = /^[A-Z]{2}$/.test(rawRegionCode) ? rawRegionCode : "";
  const includeTranscript = getBooleanFlag(payload.includeTranscript, true);
  const includeComments = getBooleanFlag(payload.includeComments, true);
  const generateSummary = getBooleanFlag(payload.generateSummary, true);
  const excludeLiveReplay = getBooleanFlag(payload.excludeLiveReplay, true);
  const commentLimit = getCommentLimit(payload.commentLimit, 50);

  if (!apiKey) throw new Error("Missing API Key");
  if (!query) throw new Error("Missing search query");
  if (maxViews < minViews) throw new Error("\u6700\u5927\u64ad\u653e\u91cf\u4e0d\u80fd\u5c0f\u4e8e\u6700\u5c0f\u64ad\u653e\u91cf");

  const publishedAfter = getPublishedAfter(uploadDate);
  const seenIds = new Set();
  const qualifiedById = new Map();
  let scannedCount = 0;
  let nextPageToken = "";
  let stopReason = "no_more_results";

  while (scannedCount < scanLimit && qualifiedById.size < targetCount) {
    const remaining = scanLimit - scannedCount;
    const pageSize = Math.min(50, remaining);
    if (pageSize <= 0) {
      stopReason = "scan_limit_reached";
      break;
    }

    let searchData;
    try {
      searchData = await youtubeApi(apiKey, "search", {
        part: "snippet",
        type: "video",
        q: query,
        maxResults: pageSize,
        order,
        pageToken: nextPageToken || undefined,
        publishedAfter: publishedAfter || undefined,
        regionCode: regionCode || undefined
      });
    } catch (err) {
      if (regionCode && String(err.message || "").toLowerCase().includes("invalid region code")) {
        searchData = await youtubeApi(apiKey, "search", {
          part: "snippet",
          type: "video",
          q: query,
          maxResults: pageSize,
          order,
          pageToken: nextPageToken || undefined,
          publishedAfter: publishedAfter || undefined
        });
      } else {
        throw err;
      }
    }

    const ids = (searchData.items || [])
      .map((it) => it?.id?.videoId)
      .filter((id) => typeof id === "string" && id.length > 0)
      .filter((id) => !seenIds.has(id));

    for (const id of ids) seenIds.add(id);
    scannedCount += ids.length;

    if (ids.length > 0) {
      for (const idChunk of chunk(ids, 50)) {
        const videosData = await youtubeApi(apiKey, "videos", {
          part: "snippet,contentDetails,statistics,liveStreamingDetails",
          id: idChunk.join(",")
        });

        for (const item of videosData.items || []) {
          if (excludeLiveReplay && isLiveVideo(item)) continue;

          const snippet = item.snippet || {};
          const stats = item.statistics || {};
          const details = item.contentDetails || {};

          const row = {
            video_id: item.id || "",
            title: snippet.title || "",
            description: snippet.description || "",
            published_at: snippet.publishedAt || "",
            channel_id: snippet.channelId || "",
            channel_title: snippet.channelTitle || "",
            duration_sec: isoDurationToSeconds(details.duration),
            view_count: stats.viewCount || "",
            like_count: stats.likeCount || "",
            comment_count: stats.commentCount || "",
            tags: Array.isArray(snippet.tags) ? snippet.tags.join("|") : "",
            video_url: item.id ? `https://www.youtube.com/watch?v=${item.id}` : "",
            transcript: "",
            comments: [],
            chapters: extractChaptersFromDescription(snippet.description || ""),
            video_summary: defaultVideoSummary(),
            comment_summary: defaultCommentSummary()
          };

          if (row.video_id && passUploadDateExact(row.published_at, uploadDate) && passViewsRange(row.view_count, minViews, maxViews)) {
            qualifiedById.set(row.video_id, row);
          }
        }
      }
    }

    nextPageToken = searchData.nextPageToken || "";

    if (qualifiedById.size >= targetCount) {
      stopReason = "target_reached";
      break;
    }
    if (scannedCount >= scanLimit) {
      stopReason = "scan_limit_reached";
      break;
    }
    if (!nextPageToken) {
      stopReason = "no_more_results";
      break;
    }
  }

  const qualifiedVideos = Array.from(qualifiedById.values()).slice(0, targetCount);

  const channelIds = [...new Set(qualifiedVideos.map((v) => v.channel_id).filter(Boolean))];
  const channelItems = [];
  for (const ids of chunk(channelIds, 50)) {
    const channelsData = await youtubeApi(apiKey, "channels", {
      part: "snippet,statistics",
      id: ids.join(",")
    });
    channelItems.push(...(channelsData.items || []));
  }

  const channels = channelItems.map((item) => {
    const snippet = item.snippet || {};
    const stats = item.statistics || {};
    return {
      channel_id: item.id || "",
      title: snippet.title || "",
      description: snippet.description || "",
      published_at: snippet.publishedAt || "",
      custom_url: snippet.customUrl || "",
      country: snippet.country || "",
      subscriber_count: stats.subscriberCount || "",
      view_count: stats.viewCount || "",
      video_count: stats.videoCount || "",
      channel_url: item.id ? `https://www.youtube.com/channel/${item.id}` : ""
    };
  });

  await mapLimit(qualifiedVideos, 2, async (v) => {
    if (generateSummary && includeTranscript) {
      try {
        v.transcript = await fetchTranscriptText(v.video_id);
      } catch {
        v.transcript = "";
      }
    }

    if (includeComments && commentLimit > 0) {
      try {
        v.comments = await fetchTopComments(apiKey, v.video_id, v.channel_id, commentLimit);
      } catch {
        v.comments = [];
      }
    }

    if (generateSummary) {
      v.video_summary = summarizeVideoWithSources({
        title: v.title || "",
        description: v.description || "",
        transcript: v.transcript || "",
        chapters: v.chapters || []
      });
      v.comment_summary = includeComments && commentLimit > 0 ? summarizeComments(v.comments) : "未抓取评论，未生成评论摘要";
    }
  });

  const channelById = new Map(channels.map((c) => [c.channel_id, c]));

  const mergedColumns = [
    "\u6807\u9898",
    "\u89c6\u9891\u6982\u62ec",
    "\u8bc4\u8bba\u533a\u603b\u7ed3",
    "\u89c6\u9891\u7b80\u4ecb",
    "\u89c6\u9891\u53d1\u5e03\u65f6\u95f4",
    "\u89c6\u9891\u65f6\u957f",
    "\u89c6\u9891\u64ad\u653e\u91cf",
    "\u89c6\u9891\u70b9\u8d5e\u91cf",
    "\u89c6\u9891\u8bc4\u8bba\u91cf",
    "\u89c6\u9891\u6807\u7b7e",
    "\u89c6\u9891\u94fe\u63a5",
    "\u9891\u9053\u540d\u79f0",
    "\u9891\u9053\u7b80\u4ecb",
    "\u521b\u5efa\u65f6\u95f4",
    "\u81ea\u5b9a\u4e49URL",
    "\u56fd\u5bb6/\u5730\u533a",
    "\u8ba2\u9605\u6570",
    "\u603b\u64ad\u653e\u91cf",
    "\u89c6\u9891\u603b\u6570",
    "\u9891\u9053\u94fe\u63a5"
  ];

  const mergedRows = qualifiedVideos.map((v) => {
    const c = channelById.get(v.channel_id) || {};
    return {
      "\u6807\u9898": v.title || "",
      "\u89c6\u9891\u6982\u62ec": v.video_summary || "\u65e0\u6cd5\u603b\u7ed3",
      "\u8bc4\u8bba\u533a\u603b\u7ed3": v.comment_summary || "\u65e0\u6cd5\u603b\u7ed3",
      "\u89c6\u9891\u7b80\u4ecb": v.description || "",
      "\u89c6\u9891\u53d1\u5e03\u65f6\u95f4": v.published_at || "",
      "\u89c6\u9891\u65f6\u957f": formatDurationZh(v.duration_sec),
      "\u89c6\u9891\u64ad\u653e\u91cf": v.view_count || "",
      "\u89c6\u9891\u70b9\u8d5e\u91cf": v.like_count || "",
      "\u89c6\u9891\u8bc4\u8bba\u91cf": v.comment_count || "",
      "\u89c6\u9891\u6807\u7b7e": v.tags || "",
      "\u89c6\u9891\u94fe\u63a5": v.video_url || "",
      "\u9891\u9053\u540d\u79f0": c.title || v.channel_title || "",
      "\u9891\u9053\u7b80\u4ecb": c.description || "",
      "\u521b\u5efa\u65f6\u95f4": c.published_at || "",
      "\u81ea\u5b9a\u4e49URL": c.custom_url || "",
      "\u56fd\u5bb6/\u5730\u533a": c.country || "",
      "\u8ba2\u9605\u6570": c.subscriber_count || "",
      "\u603b\u64ad\u653e\u91cf": c.view_count || "",
      "\u89c6\u9891\u603b\u6570": c.video_count || "",
      "\u9891\u9053\u94fe\u63a5": c.channel_url || ""
    };
  });

  return {
    summary: {
      query,
      targetCount,
      scanLimit,
      minViews,
      maxViews,
      scannedCount,
      qualifiedCount: qualifiedVideos.length,
      reachedTarget: qualifiedVideos.length >= targetCount,
      stopReason,
      stopReasonText: mapStopReason(stopReason),
      options: {
        includeTranscript,
        includeComments,
        commentLimit,
        generateSummary,
        excludeLiveReplay
      }
    },
    videos: qualifiedVideos,
    channels,
    mergedCsv: toCsv(mergedRows, mergedColumns)
  };
}

function serveStatic(req, res, pathname) {
  const filePath = pathname === "/" ? path.join(PUBLIC_DIR, "index.html") : path.join(PUBLIC_DIR, pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      sendText(res, 404, "Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType =
      ext === ".html"
        ? "text/html; charset=utf-8"
        : ext === ".js"
        ? "application/javascript; charset=utf-8"
        : ext === ".css"
        ? "text/css; charset=utf-8"
        : "text/plain; charset=utf-8";

    sendText(res, 200, content, contentType);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && reqUrl.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, service: "yt-collector-web", date: new Date().toISOString() });
    return;
  }

  if (req.method === "POST" && reqUrl.pathname === "/api/collect") {
    try {
      const body = await parseBody(req);
      const result = await collectData(body);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message || "Unknown error" });
    }
    return;
  }

  if (req.method === "GET" && reqUrl.pathname === "/api/stock-dashboard") {
    try {
      const code = reqUrl.searchParams.get("code") || "";
      const result = await collectStockDashboard(code);
      sendJson(res, 200, { ok: true, data: result });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message || "Stock dashboard error" });
    }
    return;
  }

  if (req.method === "GET") {
    serveStatic(req, res, reqUrl.pathname);
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not Found" });
});

server.listen(PORT, () => {
  console.log(`[yt-collector-web] http://localhost:${PORT}`);
});
