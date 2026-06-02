const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const COMET_CDP_URL = process.env.COMET_CDP_URL || "http://127.0.0.1:9333";
const OUTPUT_DIR = path.join(__dirname, "..", "tmp");
const WAIT_MS = 20000;
const VIDEO_PROMPT = "\u603b\u7ed3\u8fd9\u4e2a\u89c6\u9891\u5185\u5bb9";
const COMMENT_PROMPT = "\u603b\u7ed3\u8bc4\u8bba\u533a\u5185\u5bb9";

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

async function getContextAndPages(browser) {
  const context = browser.contexts()[0] || (await browser.newContext());
  const pages = context.pages();
  const youtubePage = pages.find((page) => page.url().includes("youtube.com/watch"));
  const sidecarPage = pages.find((page) => page.url().includes("/sidecar"));
  if (!youtubePage) throw new Error("Could not find an open YouTube watch page in Comet");
  if (!sidecarPage) throw new Error("Could not find an open sidecar page. Open the assistant once in Comet first.");
  return { context, youtubePage, sidecarPage };
}

async function extractText(locator) {
  try {
    return String(await locator.first().innerText({ timeout: 3000 })).replace(/\s+/g, " ").trim();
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

async function captureMeta(youtubePage) {
  const title =
    (await extractText(youtubePage.locator("ytd-watch-metadata h1 yt-formatted-string"))) ||
    (await youtubePage.title());
  const channel =
    (await extractText(youtubePage.locator("ytd-watch-metadata ytd-channel-name a"))) ||
    (await extractText(youtubePage.locator("#channel-name a")));
  return { title, channel };
}

async function getComposer(sidecarPage) {
  const selectors = ['[contenteditable="true"]', '[role="textbox"]', "textarea"];
  for (const selector of selectors) {
    const locator = sidecarPage.locator(selector).first();
    const count = await locator.count().catch(() => 0);
    if (count) return locator;
  }
  throw new Error("Could not find sidecar composer");
}

async function captureSidecarText(sidecarPage) {
  return sidecarPage.locator("body").innerText().catch(() => "");
}

function extractDelta(beforeText, afterText) {
  const beforeLines = String(beforeText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const afterLines = String(afterText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let prefix = 0;
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1;
  }

  const delta = afterLines.slice(prefix).join("\n").trim();
  return delta || afterLines.slice(-40).join("\n").trim();
}

async function sendPromptAndWait(sidecarPage, prompt, waitMs = WAIT_MS) {
  await sidecarPage.bringToFront();
  const beforeText = await captureSidecarText(sidecarPage);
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
  await sidecarPage.waitForTimeout(waitMs);

  const afterText = await captureSidecarText(sidecarPage);
  return {
    prompt,
    wait_ms: waitMs,
    raw_reply: extractDelta(beforeText, afterText),
    full_text_after_wait: afterText
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const targetUrl = args.url;
  if (!targetUrl) throw new Error("Missing --url");

  ensureDir(OUTPUT_DIR);
  const browser = await connectBrowser();

  try {
    const { youtubePage, sidecarPage } = await getContextAndPages(browser);

    if (youtubePage.url() !== targetUrl) {
      await youtubePage.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      await youtubePage.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
    }

    await scrollToComments(youtubePage);
    const meta = await captureMeta(youtubePage);

    const videoReply = await sendPromptAndWait(sidecarPage, VIDEO_PROMPT);
    const commentReply = await sendPromptAndWait(sidecarPage, COMMENT_PROMPT);

    const normalized = {
      video_url: targetUrl,
      title: meta.title,
      channel: meta.channel,
      video_prompt: VIDEO_PROMPT,
      video_reply: videoReply.raw_reply,
      comment_prompt: COMMENT_PROMPT,
      comment_reply: commentReply.raw_reply
    };

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const jsonPath = path.join(OUTPUT_DIR, `comet-sidecar-simple-${stamp}.json`);
    const csvPath = path.join(OUTPUT_DIR, `comet-sidecar-simple-${stamp}.csv`);

    fs.writeFileSync(
      jsonPath,
      JSON.stringify({ meta, videoReply, commentReply, normalized }, null, 2),
      "utf8"
    );
    fs.writeFileSync(
      csvPath,
      toCsv([normalized], [
        "video_url",
        "title",
        "channel",
        "video_prompt",
        "video_reply",
        "comment_prompt",
        "comment_reply"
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
