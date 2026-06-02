(() => {
  const PANEL_ID = "ytfmvp-panel";
  const BACKEND = "http://localhost:3011";
  let currentUrl = location.href;

  function isSearchPage() {
    return location.pathname === "/results";
  }

  function toNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function extractVideoId(href) {
    if (!href) return "";
    const watch = href.match(/[?&]v=([^&]+)/) || href.match(/\/watch\?v=([^&]+)/);
    if (watch) return watch[1];
    const shorts = href.match(/\/shorts\/([^?&/]+)/);
    return shorts ? shorts[1] : "";
  }

  function extractChannelId(root) {
    const link = root.querySelector("ytd-channel-name a, #channel-name a, a[href*='/@'], a[href*='/channel/']");
    if (!link) return "";
    const href = link.getAttribute("href") || "";
    const m = href.match(/\/@([\w.-]+)/) || href.match(/\/channel\/(UC[\w-]+)/);
    return m ? m[0] : href.split("?")[0];
  }

  function parseViews(text) {
    if (!text) return NaN;
    const raw = text.toLowerCase().replace(/,/g, "").replace(/ /g, "").replace(/\s+/g, "");
    const patterns = [
      /([\d.]+)([kmb])(?:views?)/i,
      /([\d.]+)([千万亿億])(?:次观看|次觀看)/,
      /([\d.]+)([千万亿億])/
    ];
    for (const re of patterns) {
      const m = raw.match(re);
      if (!m) continue;
      const base = Number(m[1]);
      const unit = m[2];
      if (!Number.isFinite(base)) return NaN;
      if (unit === "k") return base * 1e3;
      if (unit === "m") return base * 1e6;
      if (unit === "b") return base * 1e9;
      if (unit === "千") return base * 1e3;
      if (unit === "万") return base * 1e4;
      if (unit === "亿" || unit === "億") return base * 1e8;
      return base;
    }
    const m2 = raw.match(/([\d.]+)(?:views?|次观看|次觀看)/i);
    if (m2) { const n = Number(m2[1]); return Number.isFinite(n) ? n : NaN; }
    return NaN;
  }

  function parseAgeDays(text) {
    if (!text) return NaN;
    const lower = text.toLowerCase().replace(/\s+/g, "");
    if (/justnow|刚刚/.test(lower)) return 0;
    const map = [
      [/([\d.]+)minute(?:s)?ago/, 1 / 1440],
      [/([\d.]+)hour(?:s)?ago/, 1 / 24],
      [/([\d.]+)day(?:s)?ago/, 1],
      [/([\d.]+)week(?:s)?ago/, 7],
      [/([\d.]+)month(?:s)?ago/, 30],
      [/([\d.]+)year(?:s)?ago/, 365],
      [/([\d.]+)分钟前/, 1 / 1440],
      [/([\d.]+)小时前/, 1 / 24],
      [/([\d.]+)天前/, 1],
      [/([\d.]+)(?:周|週)前/, 7],
      [/([\d.]+)(?:个月|個月)前/, 30],
      [/([\d.]+)年前/, 365]
    ];
    for (const [re, factor] of map) {
      const m = lower.match(re);
      if (m) return Number(m[1]) * factor;
    }
    return NaN;
  }

  function parseDurationToSeconds(text) {
    if (!text) return NaN;
    const parts = text.trim().split(":").map((x) => Number(x));
    if (parts.some((n) => Number.isNaN(n))) return NaN;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || NaN;
  }

  // Local scoring — approximate pre_score without subscriber data
  function computeLocalScore(card) {
    const views = Number.isFinite(card.views) ? card.views : 0;
    const ageDays = Number.isFinite(card.ageDays) ? card.ageDays : 30;
    const durationSec = Number.isFinite(card.durationSec) ? card.durationSec : 0;

    const freshnessScore = Math.max(0, Math.min(1, 1 - ageDays / 30));
    const viewScore = Math.max(0, Math.min(1, views / 50000));
    const durationScore = durationSec > 60 ? 1 : 0.3;

    return Math.round(40 * viewScore + 35 * freshnessScore + 25 * durationScore);
  }

  function findRenderRoot(anchor) {
    return (
      anchor.closest(
        "ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-rich-item-renderer, ytd-reel-item-renderer, ytd-rich-grid-media, yt-lockup-view-model"
      ) || anchor.closest("ytd-item-section-renderer") || anchor.parentElement
    );
  }

  function getTitle(anchor, root) {
    return (
      (root.querySelector("a#video-title")?.textContent || "").trim() ||
      (anchor.textContent || "").trim() ||
      (root.querySelector("h3")?.textContent || "").trim()
    );
  }

  function getChannel(root) {
    return (
      (root.querySelector("ytd-channel-name a")?.textContent || "").trim() ||
      (root.querySelector("#channel-name a")?.textContent || "").trim() ||
      (root.querySelector("a[href*='/@']")?.textContent || "").trim()
    );
  }

  function extractVideoCards() {
    const anchors = Array.from(
      document.querySelectorAll("a[href*='/watch?v='], a[href*='watch?v='], a[href*='/shorts/']")
    );
    const seen = new Map();
    for (const anchor of anchors) {
      if (anchor.closest(`#${PANEL_ID}`)) continue;
      const href = anchor.getAttribute("href") || "";
      const videoId = extractVideoId(href);
      if (!videoId || seen.has(videoId)) continue;
      const root = findRenderRoot(anchor);
      if (!root) continue;
      const fullText = (root.textContent || "").trim();
      const title = getTitle(anchor, root);
      const channel = getChannel(root);
      const views = parseViews(fullText);
      const ageDays = parseAgeDays(fullText);
      const durationText =
        (root.querySelector("ytd-thumbnail-overlay-time-status-renderer span")?.textContent || "").trim() ||
        (root.querySelector("badge-shape .badge-shape-wiz__text")?.textContent || "").trim();
      const durationSec = parseDurationToSeconds(durationText);
      const channelHref = extractChannelId(root);
      seen.set(videoId, { node: root, videoId, title, channel, channelHref, views, ageDays, durationSec });
    }
    return Array.from(seen.values());
  }

  function ensureBadge(node, score) {
    let badge = node.querySelector(".ytfmvp-badge");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "ytfmvp-badge";
      const target = node.querySelector("#title-wrapper") || node.querySelector("h3") || node;
      target.appendChild(badge);
    }
    badge.textContent = `潜力 ${score}`;
    badge.style.cssText = `
      display:inline-block;padding:2px 7px;margin-left:6px;border-radius:4px;
      font-size:11px;font-weight:600;background:${score >= 70 ? "#16a34a" : score >= 40 ? "#d97706" : "#6b7280"};
      color:#fff;vertical-align:middle;cursor:pointer;
    `;
    return badge;
  }

  function ensureAnalyzeButton(node, channelHref) {
    if (!channelHref || node.querySelector(".ytfmvp-analyze-btn")) return;
    const btn = document.createElement("button");
    btn.className = "ytfmvp-analyze-btn";
    btn.textContent = "发起分析";
    btn.style.cssText = `
      display:inline-block;padding:2px 7px;margin-left:4px;border-radius:4px;
      font-size:11px;font-weight:600;background:#3b82f6;color:#fff;border:none;cursor:pointer;
      vertical-align:middle;
    `;
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      e.preventDefault();
      btn.textContent = "分析中...";
      btn.disabled = true;
      try {
        const createRes = await fetch(`${BACKEND}/api/channel-analysis/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel_url: `https://www.youtube.com${channelHref}`, lookback_days: 30, max_videos: 50 })
        });
        if (!createRes.ok) throw new Error(`创建失败 ${createRes.status}`);
        const { job } = await createRes.json();
        await fetch(`${BACKEND}/api/channel-analysis/jobs/${job.id}/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}"
        });
        btn.textContent = "✓ 已分析";
        btn.style.background = "#16a34a";
      } catch (err) {
        btn.textContent = "失败";
        btn.style.background = "#dc2626";
        btn.disabled = false;
        console.warn("[ytfmvp] 分析失败", err);
      }
    });
    const target = node.querySelector("#title-wrapper") || node.querySelector("h3") || node;
    target.appendChild(btn);
  }

  function readPanelFilters() {
    const uploadDate = document.querySelector("#ytfmvp-uploadDate")?.value || "all";
    const uploadDateDaysMap = { all: Infinity, today: 1, week: 7, month: 30, year: 365 };
    return {
      minViews: toNumber(document.querySelector("#ytfmvp-minViews")?.value, 0),
      maxViews: toNumber(document.querySelector("#ytfmvp-maxViews")?.value, Number.MAX_SAFE_INTEGER),
      uploadDate,
      maxAgeDays: uploadDateDaysMap[uploadDate] ?? Infinity,
      maxDurationMin: toNumber(document.querySelector("#ytfmvp-maxDurationMin")?.value, 9999),
      minScore: toNumber(document.querySelector("#ytfmvp-minScore")?.value, 0),
      titleContains: (document.querySelector("#ytfmvp-titleContains")?.value || "").trim().toLowerCase(),
      channelContains: (document.querySelector("#ytfmvp-channelContains")?.value || "").trim().toLowerCase()
    };
  }

  function scoreAndBadgeCards(cards) {
    for (const card of cards) {
      card.opportunityScore = computeLocalScore(card);
      ensureBadge(card.node, card.opportunityScore);
      ensureAnalyzeButton(card.node, card.channelHref);
    }
  }

  function passByDate(card, filters) {
    if (filters.uploadDate === "all") return true;
    if (!Number.isFinite(card.ageDays)) return false;
    return card.ageDays <= filters.maxAgeDays;
  }

  function passByViews(card, filters) {
    if (!Number.isFinite(card.views)) return false;
    return card.views >= filters.minViews && card.views <= filters.maxViews;
  }

  function passByDuration(card, filters) {
    if (!Number.isFinite(card.durationSec)) return true;
    return card.durationSec <= filters.maxDurationMin * 60;
  }

  function applyFiltersAndSort(cards, filters) {
    const titleNeedle = filters.titleContains;
    const channelNeedle = filters.channelContains;
    const scored = cards.map((card) => {
      const pass =
        passByViews(card, filters) &&
        passByDate(card, filters) &&
        passByDuration(card, filters) &&
        card.opportunityScore >= filters.minScore &&
        (!titleNeedle || (card.title || "").toLowerCase().includes(titleNeedle)) &&
        (!channelNeedle || (card.channel || "").toLowerCase().includes(channelNeedle));
      if (pass) {
        card.node.classList.remove("ytfmvp-hidden");
        card.node.style.display = "";
      } else {
        card.node.classList.add("ytfmvp-hidden");
        card.node.style.display = "none";
      }
      return { card, pass };
    });
    const visible = scored.filter((x) => x.pass).map((x) => x.card);
    const byParent = new Map();
    for (const card of visible) {
      const parent = card.node.parentElement;
      if (!parent) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(card);
    }
    for (const group of byParent.values()) {
      group.sort((a, b) => (b.opportunityScore || 0) - (a.opportunityScore || 0));
      for (const card of group) card.node.parentElement?.appendChild(card.node);
    }
    return { shown: visible.length, total: cards.length };
  }

  function getQueryFromUrl() {
    return new URLSearchParams(location.search).get("search_query") || "";
  }

  function setStatus(text) {
    const el = document.querySelector("#ytfmvp-status");
    if (el) el.textContent = text;
  }

  async function fetchCurrentJob() {
    try {
      const res = await fetch(`${BACKEND}/api/jobs`);
      if (!res.ok) return null;
      const { jobs } = await res.json();
      return jobs?.[0] ?? null;
    } catch {
      return null;
    }
  }

  async function refreshJobInfo() {
    const job = await fetchCurrentJob();
    const el = document.querySelector("#ytfmvp-job-info");
    if (!el) return;
    el.textContent = job ? `当前 Job：${job.keyword}（${job.stage}）` : "后端未连接";
    el.style.color = job ? "rgba(255,255,255,0.6)" : "#f87171";
  }

  async function runFiltering() {
    if (!isSearchPage()) return;
    const cards = extractVideoCards();
    if (!cards.length) { setStatus("未检测到可筛选视频"); return; }
    setStatus(`扫描到 ${cards.length} 条候选...`);
    scoreAndBadgeCards(cards);
    const filters = readPanelFilters();
    const result = applyFiltersAndSort(cards, filters);
    setStatus(`显示 ${result.shown}/${result.total} 条`);
    void refreshJobInfo();
  }

  function injectPanel() {
    if (document.getElementById(PANEL_ID)) return;
    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.className = "ytfmvp-root";
    panel.innerHTML = `
      <h3>YouTube 筛选 MVP</h3>
      <div id="ytfmvp-job-info" style="font-size:11px;margin-bottom:8px;color:rgba(255,255,255,0.45)">连接中...</div>
      <div class="ytfmvp-grid">
        <div class="ytfmvp-row"><label>最小播放量</label><input id="ytfmvp-minViews" type="number" min="0" value="1000" /></div>
        <div class="ytfmvp-row"><label>最大播放量</label><input id="ytfmvp-maxViews" type="number" min="0" value="10000" /></div>
        <div class="ytfmvp-row"><label>上传日期</label>
          <select id="ytfmvp-uploadDate">
            <option value="today">今天</option>
            <option value="week" selected>本周</option>
            <option value="month">本月</option>
            <option value="year">今年</option>
            <option value="all">不限</option>
          </select>
        </div>
        <div class="ytfmvp-row"><label>最大时长（分钟）</label><input id="ytfmvp-maxDurationMin" type="number" min="0" value="20" /></div>
        <div class="ytfmvp-row"><label>最低潜力分</label><input id="ytfmvp-minScore" type="number" min="0" max="100" value="20" /></div>
        <div class="ytfmvp-row"><label>标题包含</label><input id="ytfmvp-titleContains" type="text" placeholder="例如：教程" /></div>
        <div class="ytfmvp-row"><label>频道包含</label><input id="ytfmvp-channelContains" type="text" placeholder="例如：官方" /></div>
      </div>
      <div class="ytfmvp-buttons">
        <button class="ytfmvp-apply" id="ytfmvp-apply">Apply</button>
        <button class="ytfmvp-reset" id="ytfmvp-reset">Reset</button>
      </div>
      <div class="ytfmvp-status" id="ytfmvp-status">Waiting...</div>
    `;
    document.body.appendChild(panel);
    panel.querySelector("#ytfmvp-apply")?.addEventListener("click", runFiltering);
    panel.querySelector("#ytfmvp-reset")?.addEventListener("click", () => {
      panel.querySelector("#ytfmvp-minViews").value = "1000";
      panel.querySelector("#ytfmvp-maxViews").value = "10000";
      panel.querySelector("#ytfmvp-uploadDate").value = "week";
      panel.querySelector("#ytfmvp-maxDurationMin").value = "20";
      panel.querySelector("#ytfmvp-minScore").value = "20";
      panel.querySelector("#ytfmvp-titleContains").value = "";
      panel.querySelector("#ytfmvp-channelContains").value = "";
      runFiltering();
    });
    const selectors = ["#ytfmvp-minViews","#ytfmvp-maxViews","#ytfmvp-uploadDate","#ytfmvp-maxDurationMin","#ytfmvp-minScore","#ytfmvp-titleContains","#ytfmvp-channelContains"];
    for (const sel of selectors) {
      panel.querySelector(sel)?.addEventListener("keydown", (ev) => { if (ev.key === "Enter") runFiltering(); });
    }
    setTimeout(runFiltering, 1200);
  }

  function removePanel() {
    document.getElementById(PANEL_ID)?.remove();
  }

  function onRouteMaybeChanged() {
    if (location.href === currentUrl) return;
    currentUrl = location.href;
    if (isSearchPage()) { injectPanel(); setTimeout(runFiltering, 900); }
    else { removePanel(); }
  }

  function boot() {
    if (isSearchPage()) injectPanel();
    let timer = null;
    const scheduleRefilter = () => {
      if (!isSearchPage() || !document.getElementById(PANEL_ID)) return;
      clearTimeout(timer);
      timer = setTimeout(runFiltering, 500);
    };
    const observer = new MutationObserver(() => { onRouteMaybeChanged(); scheduleRefilter(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(onRouteMaybeChanged, 1000);
  }

  boot();
})();
