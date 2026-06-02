const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const COMET_CDP_URL = process.env.COMET_CDP_URL || "http://127.0.0.1:9333";
const OUTPUT_DIR = path.join(__dirname, "..", "tmp");

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const current = argv[i];
    if (!current.startsWith("--")) continue;
    const key = current.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = "true";
      continue;
    }
    args[key] = next;
    i += 1;
  }
  return args;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function toCsv(rows, columns) {
  const header = columns.map(csvEscape).join(",");
  const body = rows.map((row) => columns.map((column) => csvEscape(row[column])).join(","));
  return [header, ...body].join("\n");
}

async function connectBrowser() {
  return chromium.connectOverCDP(COMET_CDP_URL);
}

async function getPages(browser) {
  const context = browser.contexts()[0] || (await browser.newContext());
  const pages = context.pages();
  const youtubePage = pages.find((page) => page.url().includes("youtube.com/watch"));
  if (!youtubePage) throw new Error("Could not find an open YouTube watch page in Comet");
  return { context, youtubePage };
}

async function extractText(locator) {
  try {
    return String(await locator.first().innerText({ timeout: 3000 }))
      .replace(/\s+/g, " ")
      .trim();
  } catch {
    return "";
  }
}

async function scrollToComments(youtubePage) {
  await youtubePage.bringToFront();
  for (let i = 0; i < 10; i += 1) {
    await youtubePage.mouse.wheel(0, 1400);
    await youtubePage.waitForTimeout(1200);
    const count = await youtubePage.locator("ytd-comment-thread-renderer").count().catch(() => 0);
    if (count > 0) return;
  }
}

async function expandReplies(youtubePage, maxClicks = 3) {
  const selectors = [
    "ytd-comment-replies-renderer #more-replies",
    "ytd-comment-replies-renderer tp-yt-paper-button"
  ];
  let clicks = 0;
  for (const selector of selectors) {
    const buttons = youtubePage.locator(selector);
    const count = await buttons.count().catch(() => 0);
    for (let i = 0; i < count && clicks < maxClicks; i += 1) {
      try {
        await buttons.nth(i).click({ timeout: 1500 });
        clicks += 1;
        await youtubePage.waitForTimeout(1000);
      } catch {
        // Ignore.
      }
    }
    if (clicks >= maxClicks) break;
  }
}

async function captureYouTubeMeta(youtubePage) {
  const title =
    (await extractText(youtubePage.locator("ytd-watch-metadata h1 yt-formatted-string"))) ||
    (await youtubePage.title());
  const channel =
    (await extractText(youtubePage.locator("ytd-watch-metadata ytd-channel-name a"))) ||
    (await extractText(youtubePage.locator("#channel-name a")));
  const comments = [];
  const commentLocator = youtubePage.locator("ytd-comment-thread-renderer #content-text");
  const count = await commentLocator.count().catch(() => 0);
  for (let i = 0; i < Math.min(10, count); i += 1) {
    const text = await extractText(commentLocator.nth(i));
    if (text) comments.push(text);
  }
  return { title, channel, commentCountCaptured: comments.length, commentsPreview: comments };
}

async function getComposer(sidecarPage) {
  const selectors = ['[contenteditable="true"]', '[role="textbox"]', "textarea"];
  for (const selector of selectors) {
    const locator = sidecarPage.locator(selector).first();
    const count = await locator.count().catch(() => 0);
    if (!count) continue;
    return locator;
  }
  throw new Error("Could not find sidecar composer");
}

async function openFreshSidecar(context, youtubePage) {
  await youtubePage.bringToFront();
  await youtubePage.waitForTimeout(500);
  const page = await context.newPage();
  await page.goto("https://www.perplexity.ai/sidecar", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
  return page;
}

async function sendPrompt(sidecarPage, prompt) {
  await sidecarPage.bringToFront();
  const composer = await getComposer(sidecarPage);
  await composer.click();
  try {
    await composer.fill("");
    await composer.fill(prompt);
  } catch {
    await sidecarPage.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await sidecarPage.keyboard.press("Backspace");
    await sidecarPage.keyboard.insertText(prompt);
  }
  await sidecarPage.keyboard.press("Enter");
}

function parseJsonLine(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      return { parsed: JSON.parse(line), raw: line };
    } catch {
      // Continue.
    }
  }
  return null;
}

async function waitForJsonResponse(sidecarPage, timeoutMs = 120000, previousRaw = "") {
  const started = Date.now();
  let lastText = "";
  let stableCount = 0;

  while (Date.now() - started < timeoutMs) {
    await sidecarPage.waitForTimeout(2500);
    const text = await sidecarPage.locator("body").innerText().catch(() => "");
    if (!text) continue;
    const candidate = parseJsonLine(text);
    if (candidate) {
      if (previousRaw && candidate.raw === previousRaw) {
        continue;
      }
      if (candidate.raw === lastText) {
        stableCount += 1;
      } else {
        lastText = candidate.raw;
        stableCount = 0;
      }
      if (stableCount >= 1) return candidate;
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const debugShot = path.join(OUTPUT_DIR, `sidecar-timeout-${stamp}.png`);
  const debugText = path.join(OUTPUT_DIR, `sidecar-timeout-${stamp}.txt`);
  await sidecarPage.screenshot({ path: debugShot, fullPage: true }).catch(() => {});
  const bodyText = await sidecarPage.locator("body").innerText().catch(() => "");
  fs.writeFileSync(debugText, bodyText, "utf8");
  throw new Error(`Timed out waiting for sidecar JSON response. Debug screenshot: ${debugShot}. Debug text: ${debugText}`);
}

async function askVideoSummary(context, youtubePage) {
  const sidecarPage = await openFreshSidecar(context, youtubePage);
  const prompt = [
    "请总结当前正在观看的 YouTube 视频内容。",
    "不要总结评论区。",
    "请只返回一行 JSON，不要加代码块。",
    '格式：{"video_summary":"","key_points":[""]}'
  ].join("\n");
  try {
    await sendPrompt(sidecarPage, prompt);
    const result = await waitForJsonResponse(sidecarPage);
    return { prompt, ...result };
  } finally {
    await sidecarPage.close().catch(() => {});
  }
}

async function askCommentSummary(context, youtubePage) {
  const sidecarPage = await openFreshSidecar(context, youtubePage);
  const prompt = [
    "请总结当前这个 YouTube 视频的评论区讨论。",
    "重点说明：大家在讨论什么、典型提问是什么、是否能看出作者回复。",
    "请只返回一行 JSON，不要加代码块。",
    '格式：{"comment_summary":"","comment_topics":[""],"audience_questions":[""],"creator_replies":""}'
  ].join("\n");
  try {
    await sendPrompt(sidecarPage, prompt);
    const result = await waitForJsonResponse(sidecarPage);
    return { prompt, ...result };
  } finally {
    await sidecarPage.close().catch(() => {});
  }
}

function mergeSummaryFields(...items) {
  return items.reduce((acc, item) => Object.assign(acc, item || {}), {});
}

async function main() {
  const args = parseArgs(process.argv);
  const targetUrl = args.url;
  if (!targetUrl) throw new Error("Missing --url");

  ensureDir(OUTPUT_DIR);
  const browser = await connectBrowser();
  try {
    const { context, youtubePage } = await getPages(browser);

    if (youtubePage.url() !== targetUrl) {
      await youtubePage.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      await youtubePage.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
    }

    await scrollToComments(youtubePage);
    await expandReplies(youtubePage);
    const meta = await captureYouTubeMeta(youtubePage);

    const videoResult = await askVideoSummary(context, youtubePage);
    const commentResult = await askCommentSummary(context, youtubePage);

    const merged = mergeSummaryFields(videoResult.parsed, commentResult.parsed);

    const normalized = {
      video_url: targetUrl,
      title: meta.title,
      channel: meta.channel,
      captured_comment_count: meta.commentCountCaptured,
      video_summary: merged.video_summary || "",
      key_points: Array.isArray(merged.key_points) ? merged.key_points.join(" | ") : "",
      comment_summary: merged.comment_summary || "",
      comment_topics: Array.isArray(merged.comment_topics) ? merged.comment_topics.join(" | ") : "",
      audience_questions: Array.isArray(merged.audience_questions) ? merged.audience_questions.join(" | ") : "",
      creator_replies: merged.creator_replies || ""
    };

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const jsonPath = path.join(OUTPUT_DIR, `comet-sidecar-youtube-${stamp}.json`);
    const csvPath = path.join(OUTPUT_DIR, `comet-sidecar-youtube-${stamp}.csv`);

    fs.writeFileSync(
      jsonPath,
      JSON.stringify({ meta, videoResult, commentResult, merged, normalized }, null, 2),
      "utf8"
    );
    fs.writeFileSync(
      csvPath,
      toCsv([normalized], [
        "video_url",
        "title",
        "channel",
        "captured_comment_count",
        "video_summary",
        "key_points",
        "comment_summary",
        "comment_topics",
        "audience_questions",
        "creator_replies"
      ]),
      "utf8"
    );

    console.log(JSON.stringify({ ok: true, jsonPath, csvPath, normalized }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exit(1);
});
