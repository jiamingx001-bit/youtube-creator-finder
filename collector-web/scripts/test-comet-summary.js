const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const COMET_CDP_URL = process.env.COMET_CDP_URL || "http://127.0.0.1:9333";
const COMET_TARGET_URL = process.env.COMET_TARGET_URL || "https://www.perplexity.ai/";
const OUTPUT_DIR = path.join(__dirname, "..", "tmp");
const DEFAULT_INPUT = {
  title: "How I grew a faceless YouTube channel from zero to 100k subscribers",
  channel: "Example Creator",
  publishedAt: "2026-04-01T10:00:00Z",
  description:
    "This video explains the workflow used to pick niches, script videos, outsource editing, and review analytics. It also mentions the mistakes made in the first 30 days.",
  transcript:
    "In this video I break down the exact system I used to build a faceless YouTube channel. First I chose a repeatable topic format, then I wrote short scripts around proven audience pain points. I tested thumbnails aggressively, outsourced editing after the first ten uploads, and tracked retention on every video. The biggest mistake early on was making videos too broad. Once I narrowed each topic to one clear promise, views and subscribers started compounding.",
  chapters: [
    "00:00 Why faceless channels still work",
    "01:45 Niche selection process",
    "05:10 Script template",
    "08:20 Outsourcing editing",
    "11:30 Mistakes and lessons"
  ]
};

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

function loadInput(args) {
  if (args.input) {
    const inputPath = path.resolve(args.input);
    return JSON.parse(fs.readFileSync(inputPath, "utf8"));
  }
  return DEFAULT_INPUT;
}

function buildPrompt(video) {
  const transcript = String(video.transcript || "").trim();
  const description = String(video.description || "").trim();
  const chapters = Array.isArray(video.chapters) ? video.chapters.join("\n") : String(video.chapters || "");
  return [
    "You are a careful video analysis assistant.",
    "Please summarize the YouTube video using only the evidence I provide.",
    "Output requirements:",
    "1. Write all values in Simplified Chinese.",
    "2. Ignore promo noise and do not invent unsupported details.",
    "3. Return JSON only. Do not wrap it in markdown.",
    '4. JSON schema: {"summary":"", "demonstrated_process":"", "key_points":[""], "confidence":"high|medium|low"}',
    "",
    `Title: ${video.title || ""}`,
    `Channel: ${video.channel || ""}`,
    `PublishedAt: ${video.publishedAt || ""}`,
    `Description: ${description || "none"}`,
    `Chapters: ${chapters || "none"}`,
    `Transcript: ${transcript || "none"}`
  ].join("\n");
}

async function waitForAny(page, selectors, timeout = 20000) {
  for (const selector of selectors) {
    try {
      await page.waitForSelector(selector, { timeout });
      return selector;
    } catch {
      // Try next selector.
    }
  }
  throw new Error(`None of the selectors appeared: ${selectors.join(", ")}`);
}

async function findComposer(page) {
  const selectors = [
    "textarea",
    '[contenteditable="true"]',
    '[role="textbox"]',
    'textarea[placeholder*="Ask"]',
    'textarea[placeholder*="Search"]'
  ];
  const selector = await waitForAny(page, selectors, 30000);
  return page.locator(selector).first();
}

async function submitPrompt(page, prompt) {
  const composer = await findComposer(page);
  await composer.click();
  try {
    await composer.fill("");
    await composer.fill(prompt);
  } catch {
    await composer.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(prompt);
  }

  const submitCandidates = [
    'button[aria-label*="Submit"]',
    'button[aria-label*="Send"]',
    'button[type="submit"]'
  ];

  for (const selector of submitCandidates) {
    const button = page.locator(selector).first();
    if (await button.count()) {
      await button.click();
      return;
    }
  }

  await page.keyboard.press("Enter");
}

async function waitForAnswer(page, timeoutMs = 90000) {
  const started = Date.now();
  let lastText = "";
  let stableCount = 0;

  while (Date.now() - started < timeoutMs) {
    await page.waitForTimeout(2000);
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const candidate = bodyText.trim();
    if (!candidate) continue;

    const lines = candidate
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const recent = lines.slice(-20).join("\n");

    if (recent && recent === lastText) {
      stableCount += 1;
    } else {
      stableCount = 0;
      lastText = recent;
    }

    if (stableCount >= 2 && recent.length > 40) {
      return recent;
    }
  }

  throw new Error("Timed out waiting for Comet response");
}

async function main() {
  const args = parseArgs(process.argv);
  const video = loadInput(args);
  const prompt = buildPrompt(video);
  ensureDir(OUTPUT_DIR);

  let browser;
  try {
    browser = await chromium.connectOverCDP(COMET_CDP_URL);
  } catch (error) {
    throw new Error(
      `Failed to connect to Comet at ${COMET_CDP_URL}. Start Comet with --remote-debugging-port=9333 first. Original error: ${error.message}`
    );
  }

  try {
    const contexts = browser.contexts();
    const context = contexts[0] || (await browser.newContext());
    const page = context.pages()[0] || (await context.newPage());
    await page.goto(COMET_TARGET_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});

    await submitPrompt(page, prompt);
    const answer = await waitForAnswer(page);

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outputPath = path.join(OUTPUT_DIR, `comet-summary-${timestamp}.json`);
    const payload = {
      prompt,
      answer,
      video
    };
    fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2), "utf8");

    console.log(JSON.stringify({ ok: true, outputPath, answer }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exit(1);
});
