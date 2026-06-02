const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const BROWSER_CDP_URL =
  process.env.BROWSER_CDP_URL || process.env.CHROME_CDP_URL || process.env.COMET_CDP_URL || "http://127.0.0.1:9333";
const OUTPUT_DIR = path.join(__dirname, "..", "tmp");
const DEFAULT_MANUAL_CAPTCHA_WAIT_MS = 0;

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
  const str = Array.isArray(value) ? value.join(" | ") : String(value);
  if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function toCsv(rows, columns) {
  return [
    columns.map(csvEscape).join(","),
    ...rows.map((row) => columns.map((column) => csvEscape(row[column])).join(","))
  ].join("\n");
}

function unique(values) {
  return [...new Set(values.filter(Boolean).map((value) => String(value).trim()).filter(Boolean))];
}

function normalizeYouTubeUrl(href) {
  if (!href) return "";
  try {
    const url = new URL(href, "https://www.youtube.com");
    if (
      (url.hostname.endsWith("youtube.com") || url.hostname.endsWith("youtube-nocookie.com")) &&
      (url.pathname === "/redirect" || url.pathname === "/attribution_link")
    ) {
      const redirected = url.searchParams.get("q") || url.searchParams.get("u");
      if (redirected) return new URL(redirected, "https://www.youtube.com").toString();
    }
    return url.toString();
  } catch {
    return href;
  }
}

function platformFromUrl(url) {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    host = String(url).toLowerCase();
  }

  const rules = [
    ["youtube", /(^|\.)youtube\.com$/],
    ["instagram", /(^|\.)instagram\.com$/],
    ["x_twitter", /(^|\.)(x\.com|twitter\.com)$/],
    ["tiktok", /(^|\.)tiktok\.com$/],
    ["facebook", /(^|\.)facebook\.com$/],
    ["threads", /(^|\.)threads\.net$/],
    ["linkedin", /(^|\.)linkedin\.com$/],
    ["discord", /(^|\.)discord\.(gg|com)$/],
    ["twitch", /(^|\.)twitch\.tv$/],
    ["patreon", /(^|\.)patreon\.com$/],
    ["reddit", /(^|\.)reddit\.com$/],
    ["github", /(^|\.)github\.com$/],
    ["website", /./]
  ];

  const match = rules.find(([, pattern]) => pattern.test(host));
  return match ? match[0] : "website";
}

function extractEmails(text) {
  return unique(String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
}

const SOCIAL_PLATFORMS = new Set([
  "instagram",
  "x_twitter",
  "tiktok",
  "facebook",
  "threads",
  "linkedin",
  "discord",
  "twitch",
  "patreon",
  "reddit",
  "github"
]);

async function extractText(locator) {
  try {
    return String(await locator.first().innerText({ timeout: 3000 })).replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

async function connectBrowser() {
  try {
    return await chromium.connectOverCDP(BROWSER_CDP_URL, { timeout: 60000 });
  } catch (error) {
    throw new Error(`Failed to connect to browser at ${BROWSER_CDP_URL}: ${error.message}`);
  }
}

async function dismissConsent(page) {
  const labels = ["Accept all", "I agree", "Accept", "Reject all"];
  for (const label of labels) {
    const button = page.getByRole("button", { name: label }).first();
    try {
      if (await button.count()) {
        await button.click({ timeout: 1500 });
        await page.waitForTimeout(1000);
        return;
      }
    } catch {
      // Continue.
    }
  }
}

async function getOrCreatePage(browser) {
  const context = browser.contexts()[0] || (await browser.newContext());
  return context.newPage();
}

async function expandVideoDescription(page) {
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
      // Continue.
    }
  }
}

async function getLinks(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("a[href]"))
      .map((anchor) => ({
        text: (anchor.innerText || anchor.getAttribute("aria-label") || "").trim(),
        href: anchor.href || anchor.getAttribute("href") || ""
      }))
      .filter((link) => link.href)
  );
}

async function getScopedLinks(page, selector) {
  return page.evaluate((rootSelector) => {
    const roots = Array.from(document.querySelectorAll(rootSelector));
    const searchRoots = roots.length ? roots : [document];
    return searchRoots
      .flatMap((root) => Array.from(root.querySelectorAll("a[href]")))
      .map((anchor) => ({
        text: (anchor.innerText || anchor.getAttribute("aria-label") || "").trim(),
        href: anchor.href || anchor.getAttribute("href") || ""
      }))
      .filter((link) => link.href);
  }, selector);
}

async function getVideoMeta(page, videoUrl) {
  await page.goto(videoUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await dismissConsent(page);
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(2000);
  await expandVideoDescription(page);

  const title =
    (await extractText(page.locator("ytd-watch-metadata h1 yt-formatted-string"))) ||
    (await page.title());
  const channelName =
    (await extractText(page.locator("ytd-watch-metadata ytd-channel-name a"))) ||
    (await extractText(page.locator("#channel-name a")));

  const channelHref = await page
    .locator('ytd-watch-metadata ytd-channel-name a[href], #owner a[href*="/@"], #owner a[href*="/channel/"]')
    .first()
    .getAttribute("href", { timeout: 5000 })
    .catch(() => "");
  const channelUrl = normalizeYouTubeUrl(channelHref || "");

  const descriptionText =
    (await extractText(page.locator("#description-inline-expander"))) ||
    (await extractText(page.locator("#description")));
  const videoLinks = (await getLinks(page)).map((link) => ({
    ...link,
    href: normalizeYouTubeUrl(link.href)
  }));

  return {
    title,
    channelName,
    channelUrl,
    descriptionText,
    videoLinks
  };
}

function buildAboutUrl(channelUrl) {
  if (!channelUrl) return "";
  try {
    const url = new URL(channelUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "@" && parts[1] !== "about") return `${url.origin}/${parts[0]}/about`;
    if (parts[0] === "channel" && parts[1]) return `${url.origin}/channel/${parts[1]}/about`;
    if (!url.pathname.endsWith("/about")) {
      url.pathname = url.pathname.replace(/\/$/, "") + "/about";
    }
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return channelUrl;
  }
}

async function tryRevealEmail(page) {
  const status = {
    attempted: false,
    clicked: false,
    blocked: false,
    visible: false,
    message: ""
  };

  const initialBody = await page.locator("body").innerText().catch(() => "");
  if (extractEmails(initialBody).length) {
    status.visible = true;
    status.message = "Email found in visible channel details.";
    return status;
  }

  const candidates = [
    page.getByText(/View email address|View email|Business email|Email/i).first(),
    page.locator('a[href^="mailto:"]').first(),
    page.locator('yt-button-shape button, button').filter({ hasText: /email/i }).first()
  ];

  for (const candidate of candidates) {
    try {
      if (!(await candidate.count())) continue;
      status.attempted = true;
      await candidate.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
      await candidate.click({ timeout: 2500 });
      status.clicked = true;
      await page.waitForTimeout(3000);
      break;
    } catch (error) {
      status.attempted = true;
      status.message = error.message;
    }
  }

  const body = await page.locator("body").innerText().catch(() => "");
  if (/captcha|recaptcha|verify|sign in|robot|not a robot|人机|验证|提交/i.test(body)) {
    status.blocked = true;
    status.message = "Email reveal appears blocked by sign-in, captcha, or verification.";
  }

  return status;
}

async function waitForManualCaptcha(page, waitMs) {
  if (!waitMs || waitMs <= 0) {
    return { waited: false, solved: false, message: "Manual captcha wait disabled." };
  }

  const initialText = await page.locator("body").innerText().catch(() => "");
  if (extractEmails(initialText).length) {
    return { waited: false, solved: true, message: "Email already visible before manual captcha wait." };
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < waitMs) {
    await page.waitForTimeout(2000);
    const text = await page.locator("body").innerText().catch(() => "");
    if (extractEmails(text).length) {
      return { waited: true, solved: true, message: "Email appeared after manual captcha wait." };
    }
  }

  return { waited: true, solved: false, message: `Manual captcha wait timed out after ${waitMs}ms.` };
}

async function openChannelDetailsDialog(page) {
  try {
    const clickedText = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('a[href="javascript:void(0);"]'));
      const target =
        candidates.find((anchor) => /链接|link|more/i.test(anchor.innerText || anchor.textContent || "")) ||
        candidates.find((anchor) => (anchor.innerText || anchor.textContent || "").trim());
      if (!target) return "";
      const text = (target.innerText || target.textContent || "").trim();
      target.click();
      return text;
    });
    if (clickedText) {
      await page.waitForTimeout(2000);
      const popupText = await page.locator("ytd-popup-container").innerText({ timeout: 3000 }).catch(() => "");
      if (/Links|链接|More info|更多信息|Business|email|@/i.test(popupText)) {
        return { opened: true, popupText };
      }
    }
  } catch {
    // Fall back to Playwright locators.
  }

  const triggers = [
    page.locator('a[href="javascript:void(0);"]').filter({ hasText: /链接|link|more/i }).first(),
    page.locator('a[href="javascript:void(0);"]').first(),
    page.locator("yt-channel-external-link-view-model a").first()
  ];

  for (const trigger of triggers) {
    try {
      if (!(await trigger.count())) continue;
      await trigger.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
      await trigger.click({ timeout: 2500, force: true });
      await page.waitForTimeout(2000);
      const popupText = await page.locator("ytd-popup-container").innerText({ timeout: 3000 }).catch(() => "");
      if (/Links|链接|More info|更多信息|Business|email|@/i.test(popupText)) {
        return { opened: true, popupText };
      }
    } catch {
      // Try next trigger.
    }
  }

  return {
    opened: false,
    popupText: await page.locator("ytd-popup-container").innerText().catch(() => "")
  };
}

function isUsefulChannelLink(link, currentChannelUrl) {
  const href = normalizeYouTubeUrl(link.href);
  if (!href || href.toLowerCase().startsWith("javascript:")) return false;

  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }

  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  const text = String(link.text || "");
  if (host === "youtube.com" || host === "youtu.be") {
    const currentPath = (() => {
      try {
        return new URL(currentChannelUrl).pathname.replace(/\/$/, "");
      } catch {
        return "";
      }
    })();
    const path = url.pathname.replace(/\/$/, "");
    return path.startsWith("/@") && path !== currentPath && text.length > 0;
  }

  return true;
}

function classifyLinks(links, currentChannelUrl) {
  const externalLinks = [];
  const socialLinks = [];

  for (const link of links) {
    const href = normalizeYouTubeUrl(link.href);
    if (!isUsefulChannelLink({ ...link, href }, currentChannelUrl)) continue;
    let host = "";
    try {
      host = new URL(href).hostname.replace(/^www\./, "").toLowerCase();
    } catch {
      continue;
    }

    const item = {
      platform: platformFromUrl(href),
      text: link.text,
      url: href
    };
    externalLinks.push(item);
    if (SOCIAL_PLATFORMS.has(item.platform)) socialLinks.push(item);
  }

  return {
    externalLinks: unique(externalLinks.map((item) => JSON.stringify(item))).map((item) => JSON.parse(item)),
    socialLinks: unique(socialLinks.map((item) => JSON.stringify(item))).map((item) => JSON.parse(item))
  };
}

async function scrapeChannelContact(page, meta, options) {
  const aboutUrl = buildAboutUrl(meta.channelUrl);
  if (!aboutUrl) throw new Error("Could not resolve channel URL from the video page.");

  await page.goto(aboutUrl, { waitUntil: "domcontentloaded", timeout: 25000 }).catch(() => {});
  await dismissConsent(page);
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 1000).catch(() => {});
  await page.waitForTimeout(1000);

  const detailsDialog = await openChannelDetailsDialog(page);
  const emailReveal = await tryRevealEmail(page);
  const manualCaptcha = emailReveal.blocked
    ? await waitForManualCaptcha(page, options.manualCaptchaWaitMs)
    : { waited: false, solved: false, message: "" };
  const aboutText = await page.locator("body").innerText().catch(() => "");
  const popupLinks = (await getScopedLinks(page, "ytd-popup-container")).map((link) => ({
    ...link,
    href: normalizeYouTubeUrl(link.href)
  }));
  const pageLinks = (await getLinks(page)).map((link) => ({
    ...link,
    href: normalizeYouTubeUrl(link.href)
  }));
  const channelLinks = popupLinks.length ? popupLinks : pageLinks;

  const { externalLinks, socialLinks } = classifyLinks(channelLinks, meta.channelUrl);
  const emails = unique([
    ...extractEmails(meta.descriptionText),
    ...extractEmails(aboutText),
    ...channelLinks
      .map((link) => {
        if (!String(link.href).toLowerCase().startsWith("mailto:")) return "";
        return String(link.href).replace(/^mailto:/i, "").split("?")[0];
      })
      .filter(Boolean)
  ]);

  return {
    aboutUrl,
    finalUrl: page.url(),
    aboutTextPreview: aboutText.replace(/\s+/g, " ").trim().slice(0, 1200),
    emails,
    socialLinks,
    externalLinks,
    detailsDialog: {
      opened: detailsDialog.opened
    },
    emailReveal,
    manualCaptcha
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const videoUrl = args.url;
  if (!videoUrl) throw new Error("Missing --url");
  const manualCaptchaWaitMs = Number(
    args["manual-captcha-wait-ms"] || args.manualCaptchaWaitMs || DEFAULT_MANUAL_CAPTCHA_WAIT_MS
  );

  ensureDir(OUTPUT_DIR);
  const browser = await connectBrowser();

  try {
    const page = await getOrCreatePage(browser);
    const video = await getVideoMeta(page, videoUrl);
    const channel = await scrapeChannelContact(page, video, { manualCaptchaWaitMs });

    const normalized = {
      video_url: videoUrl,
      video_title: video.title,
      channel_name: video.channelName,
      channel_url: video.channelUrl,
      about_url: channel.aboutUrl,
      final_about_url: channel.finalUrl,
      emails: channel.emails,
      social_links: channel.socialLinks.map((item) => `${item.platform}:${item.url}`),
      external_links: channel.externalLinks.map((item) => `${item.platform}:${item.url}`),
      channel_details_dialog_opened: channel.detailsDialog.opened,
      email_reveal_status: channel.emailReveal.blocked
        ? "blocked"
        : channel.emailReveal.visible
          ? "visible"
        : channel.emailReveal.clicked
          ? "clicked"
          : channel.emailReveal.attempted
            ? "attempted"
            : "not_found",
      email_reveal_message: channel.emailReveal.message,
      manual_captcha_waited: channel.manualCaptcha.waited,
      manual_captcha_solved: channel.manualCaptcha.solved,
      manual_captcha_message: channel.manualCaptcha.message,
      about_text_preview: channel.aboutTextPreview
    };

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const jsonPath = path.join(OUTPUT_DIR, `channel-contact-${stamp}.json`);
    const csvPath = path.join(OUTPUT_DIR, `channel-contact-${stamp}.csv`);

    fs.writeFileSync(jsonPath, JSON.stringify({ video, channel, normalized }, null, 2), "utf8");
    fs.writeFileSync(
      csvPath,
      "\ufeff" +
        toCsv([normalized], [
          "video_url",
          "video_title",
          "channel_name",
          "channel_url",
          "about_url",
          "final_about_url",
          "emails",
          "social_links",
          "external_links",
          "channel_details_dialog_opened",
          "email_reveal_status",
          "email_reveal_message",
          "manual_captcha_waited",
          "manual_captcha_solved",
          "manual_captcha_message",
          "about_text_preview"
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
