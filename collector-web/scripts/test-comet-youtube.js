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
  try {
    return await chromium.connectOverCDP(COMET_CDP_URL);
  } catch (error) {
    throw new Error(`Failed to connect to Comet at ${COMET_CDP_URL}: ${error.message}`);
  }
}

async function dismissYouTubeConsent(page) {
  const buttonTexts = ["I agree", "Accept all", "Accept", "同意", "全部接受"];
  for (const text of buttonTexts) {
    const button = page.getByRole("button", { name: text }).first();
    try {
      if (await button.count()) {
        await button.click({ timeout: 1500 });
        return;
      }
    } catch {
      // Ignore and continue.
    }
  }
}

async function loadYouTubeVideo(page, videoUrl) {
  await page.goto(videoUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await dismissYouTubeConsent(page);
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(2000);
}

async function extractText(locator) {
  try {
    const text = await locator.first().innerText({ timeout: 3000 });
    return String(text || "").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

async function expandDescription(page) {
  const selectors = [
    "#expand",
    'tp-yt-paper-button#expand',
    'button[aria-label*="more"]',
    'button[aria-label*="More"]'
  ];
  for (const selector of selectors) {
    const button = page.locator(selector).first();
    try {
      if (await button.count()) {
        await button.click({ timeout: 1500 });
        await page.waitForTimeout(1000);
        return;
      }
    } catch {
      // Continue trying.
    }
  }
}

async function scrollToComments(page) {
  for (let i = 0; i < 8; i += 1) {
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(1200);
    const comments = page.locator("ytd-comment-thread-renderer");
    if ((await comments.count().catch(() => 0)) > 0) return;
  }
}

async function expandReplies(page, maxClicks = 3) {
  const selectors = [
    'ytd-comment-replies-renderer #more-replies',
    'ytd-comment-replies-renderer tp-yt-paper-button',
    'button[aria-label*="reply"]',
    'button[aria-label*="Reply"]'
  ];

  let clicked = 0;
  for (const selector of selectors) {
    const buttons = page.locator(selector);
    const count = await buttons.count().catch(() => 0);
    for (let i = 0; i < count && clicked < maxClicks; i += 1) {
      try {
        await buttons.nth(i).click({ timeout: 1500 });
        clicked += 1;
        await page.waitForTimeout(1200);
      } catch {
        // Ignore.
      }
    }
    if (clicked >= maxClicks) break;
  }
}

async function scrapeYouTube(page, videoUrl) {
  await loadYouTubeVideo(page, videoUrl);
  await expandDescription(page);

  const title =
    (await extractText(page.locator("ytd-watch-metadata h1 yt-formatted-string"))) ||
    (await extractText(page.locator("h1.title"))) ||
    (await page.title());

  const channel =
    (await extractText(page.locator("ytd-watch-metadata ytd-channel-name a"))) ||
    (await extractText(page.locator("#channel-name a")));

  const description =
    (await extractText(page.locator("#description-inline-expander"))) ||
    (await extractText(page.locator("#description")));

  await scrollToComments(page);
  await expandReplies(page);

  const commentLocator = page.locator("ytd-comment-thread-renderer #content-text");
  const commentCount = await commentLocator.count().catch(() => 0);
  const comments = [];
  for (let i = 0; i < Math.min(commentCount, 20); i += 1) {
    const text = await extractText(commentLocator.nth(i));
    if (text) comments.push(text);
  }

  return {
    video_url: videoUrl,
    title,
    channel,
    description,
    comments
  };
}

function buildPrompt(scraped) {
  return [
    "You are summarizing a YouTube video and its comment section.",
    "Use only the evidence provided below.",
    "Write all values in Simplified Chinese.",
    "Return JSON only.",
    'Schema: {"video_summary":"","demonstrated_process":"","key_points":[""],"comment_summary":"","comment_topics":[""],"audience_questions":[""],"creator_replies":"","confidence":"high|medium|low"}',
    "",
    `Video URL: ${scraped.video_url}`,
    `Title: ${scraped.title || "unknown"}`,
    `Channel: ${scraped.channel || "unknown"}`,
    `Description: ${scraped.description || "none"}`,
    `Comments:`,
    scraped.comments.length ? scraped.comments.map((text, index) => `${index + 1}. ${text}`).join("\n") : "No comments captured."
  ].join("\n");
}

async function waitForPerplexityComposer(page) {
  const selectors = [
    "textarea",
    '[contenteditable="true"]',
    '[role="textbox"]'
  ];
  for (const selector of selectors) {
    try {
      await page.waitForSelector(selector, { timeout: 30000 });
      return page.locator(selector).first();
    } catch {
      // Try next selector.
    }
  }
  throw new Error("Could not find Comet/Perplexity input composer");
}

async function submitPrompt(page, prompt) {
  const composer = await waitForPerplexityComposer(page);
  await composer.click();
  try {
    await composer.fill("");
    await composer.fill(prompt);
  } catch {
    await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(prompt);
  }

  const submitSelectors = [
    'button[aria-label*="Submit"]',
    'button[aria-label*="Send"]',
    'button[type="submit"]'
  ];
  for (const selector of submitSelectors) {
    const button = page.locator(selector).first();
    if (await button.count().catch(() => 0)) {
      try {
        await button.click({ timeout: 2000 });
        return;
      } catch {
        // Fallback to Enter.
      }
    }
  }
  await page.keyboard.press("Enter");
}

function tryParseJson(answer) {
  const lines = String(answer || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      return JSON.parse(line);
    } catch {
      // Try earlier line.
    }
  }

  const matches = answer.match(/\{[\s\S]*?"confidence"\s*:\s*"(?:high|medium|low)"\s*\}/g) || [];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(matches[i]);
    } catch {
      // Try earlier candidate.
    }
  }
  return null;
}

async function waitForCometAnswer(page, timeoutMs = 120000) {
  const started = Date.now();
  let lastText = "";
  let stableCount = 0;

  while (Date.now() - started < timeoutMs) {
    await page.waitForTimeout(2500);
    const mainText = await page.locator("main").innerText().catch(() => "");
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const candidate = (mainText || bodyText || "").trim();
    if (!candidate) continue;

    if (candidate === lastText) {
      stableCount += 1;
    } else {
      lastText = candidate;
      stableCount = 0;
    }

    if (stableCount >= 2 && tryParseJson(candidate)) {
      return candidate;
    }
  }

  throw new Error("Timed out waiting for Comet summary");
}

async function summarizeWithComet(context, scraped) {
  const page = await context.newPage();
  await page.goto("https://www.perplexity.ai/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
  const prompt = buildPrompt(scraped);
  await submitPrompt(page, prompt);
  const promptStamp = new Date().toISOString().replace(/[:.]/g, "-");
  const promptShot = path.join(OUTPUT_DIR, `comet-prompt-${promptStamp}.png`);
  await page.screenshot({ path: promptShot, fullPage: true }).catch(() => {});

  let rawAnswer;
  try {
    rawAnswer = await waitForCometAnswer(page);
  } catch (error) {
    const debugStamp = new Date().toISOString().replace(/[:.]/g, "-");
    const debugShot = path.join(OUTPUT_DIR, `comet-timeout-${debugStamp}.png`);
    const debugText = path.join(OUTPUT_DIR, `comet-timeout-${debugStamp}.txt`);
    await page.screenshot({ path: debugShot, fullPage: true }).catch(() => {});
    const bodyText = await page.locator("body").innerText().catch(() => "");
    fs.writeFileSync(debugText, bodyText, "utf8");
    throw new Error(`${error.message}. Debug screenshot: ${debugShot}. Debug text: ${debugText}`);
  }
  return {
    prompt,
    promptShot,
    rawAnswer,
    parsed: tryParseJson(rawAnswer)
  };
}

function normalizeSummary(scraped, cometResult) {
  const parsed = cometResult.parsed || {};
  return {
    video_url: scraped.video_url,
    title: scraped.title,
    channel: scraped.channel,
    captured_comment_count: scraped.comments.length,
    video_summary: parsed.video_summary || "",
    demonstrated_process: parsed.demonstrated_process || "",
    key_points: Array.isArray(parsed.key_points) ? parsed.key_points.join(" | ") : "",
    comment_summary: parsed.comment_summary || "",
    comment_topics: Array.isArray(parsed.comment_topics) ? parsed.comment_topics.join(" | ") : "",
    audience_questions: Array.isArray(parsed.audience_questions) ? parsed.audience_questions.join(" | ") : "",
    creator_replies: parsed.creator_replies || "",
    confidence: parsed.confidence || "",
    comet_raw: cometResult.rawAnswer
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const videoUrl = args.url;
  if (!videoUrl) {
    throw new Error("Missing --url argument");
  }

  ensureDir(OUTPUT_DIR);
  const browser = await connectBrowser();

  try {
    const context = browser.contexts()[0] || (await browser.newContext());
    const youtubePage = await context.newPage();
    const scraped = await scrapeYouTube(youtubePage, videoUrl);
    const cometResult = await summarizeWithComet(context, scraped);
    const normalized = normalizeSummary(scraped, cometResult);

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const jsonPath = path.join(OUTPUT_DIR, `comet-youtube-${stamp}.json`);
    const csvPath = path.join(OUTPUT_DIR, `comet-youtube-${stamp}.csv`);

    fs.writeFileSync(jsonPath, JSON.stringify({ scraped, cometResult, normalized }, null, 2), "utf8");
    fs.writeFileSync(
      csvPath,
      toCsv([normalized], [
        "video_url",
        "title",
        "channel",
        "captured_comment_count",
        "video_summary",
        "demonstrated_process",
        "key_points",
        "comment_summary",
        "comment_topics",
        "audience_questions",
        "creator_replies",
        "confidence",
        "comet_raw"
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
