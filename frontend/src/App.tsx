import { useEffect, useMemo, useState } from "react";
import {
  createTikTokTask,
  createChannelAnalysisJob,
  createJob,
  fetchJob,
  fetchJobs,
  fetchQuotaSummary,
  fetchTikTokHealth,
  fetchTikTokJob,
  fetchTikTokJobs,
  runBatchChannelAnalysis,
  runChannelAnalysis,
  runExport,
  runStage
} from "./lib/api";
import type {
  ChannelAnalysisDetailResponse,
  ChannelAnalysisMetricGroup,
  ChannelAnalysisVideoMetric,
  ChannelAnalysisVideoType,
  CreateJobInput,
  CreatorResult,
  JobDetailResponse,
  JobRecord,
  OpportunityTier,
  QuotaSummary,
  ResultStatus,
  TikTokAccountSummary,
  TikTokHealth,
  TikTokJobRecord
} from "./types";

const defaultForm: CreateJobInput = {
  keyword: "",
  lookback_days: 30,
  subscriber_min: 3000,
  subscriber_max: 50000,
  max_candidates: 50,
  shortlist_size: 20,
  minimum_pre_score: 55
};

type AppMode = "home" | "workspace" | "channelAnalysis" | "tiktokDiscovery";
type SortDirection = "asc" | "desc";
type SortKey =
  | "title"
  | "channel_title"
  | "subscribers"
  | "views"
  | "likes"
  | "comments"
  | "days_since_publish"
  | "engagement_rate"
  | "view_sub_ratio"
  | "pre_score"
  | "opportunity_tier"
  | "status";

const metricHelpText = {
  comment_rate: {
    label: "评论率",
    formula: "comments / max(views, 1)",
    meaning: "评论数占播放量的比例，越高通常说明观众更愿意表达观点。"
  },
  engagement_rate: {
    label: "互动率",
    formula: "(likes + comments * 2) / max(views, 1)",
    meaning: "综合点赞和评论的参与强度，其中评论权重更高。"
  },
  view_sub_ratio: {
    label: "播粉比",
    formula: "views / max(subscribers, 1)",
    meaning: "单条视频播放量相对于频道粉丝体量的表现。"
  },
  relative_velocity: {
    label: "相对传播速度",
    formula: "views / days_since_publish / max(subscribers, 1)",
    meaning: "考虑发布时间和账号体量后的传播效率。"
  },
  opportunity_tier: {
    label: "机会层级",
    formula: "A >= 85，B >= 70，C >= 55，D < 55",
    meaning: "按 Pre Score 分层，帮助快速判断优先关注范围。"
  },
  pre_score: {
    label: "Pre Score",
    formula:
      "30*sub_fit_score + 30*view_sub_score + 20*engagement_score + 10*comment_score + 10*relative_velocity_score",
    meaning: "基于固定规则计算的预评分，用来优先发现相对表现更强的创作者。"
  },
  creator_analysis_score: {
    label: "Creator Score",
    formula:
      "0.65*长视频强度 + 0.20*整体稳定性 + 0.10*Shorts增长信号 + 0.05*粉丝体量适配",
    meaning: "合作判断更偏向长视频表现，避免 Shorts 爆量把频道合作价值高估。"
  },
  long_video_strength_score: {
    label: "长视频强度",
    formula: "100*(0.50*长视频平均表现norm + 0.30*长视频最高表现norm + 0.20*长视频爆款占比)",
    meaning: "衡量长视频是否能稳定跑赢频道体量，是合作评估的核心指标。"
  },
  shorts_growth_signal_score: {
    label: "Shorts 增长信号",
    formula: "100*(0.50*Shorts平均表现norm + 0.30*Shorts最高表现norm + 0.20*Shorts爆款占比)",
    meaning: "衡量 Shorts 带来的曝光和增长潜力，只作为辅助信号，不主导合作评分。"
  },
  shorts_dependency_score: {
    label: "Shorts 依赖度",
    formula: "short_total_views / max(total_recent_views, 1)",
    meaning: "近期播放有多少来自 Shorts。数值越高，越需要谨慎解读总播放。"
  },
  collaboration_fit: {
    label: "合作判断",
    formula: "按长视频强度、Shorts增长信号和Shorts依赖度综合分类",
    meaning: "判断更适合长视频合作、Shorts曝光型合作、混合型合作，还是需要谨慎。"
  },
  creator_tier: {
    label: "博主层级",
    formula: "S >= 85，A >= 70，B >= 55，C >= 40，D < 40",
    meaning: "按 Creator Score 分层，用于快速判断该博主近期是否值得优先跟进。"
  },
  recent_video_count: {
    label: "近 30 天视频数",
    formula: "统计 published_at 落在 lookback_days 内的视频数量",
    meaning: "反映频道近期活跃度。视频太少时，评分可信度会下降。"
  },
  total_recent_views: {
    label: "近 30 天播放",
    formula: "sum(最近 N 天所有视频 views)",
    meaning: "衡量频道近期总曝光，但不会单独决定评分，避免大号天然占优。"
  },
  long_video_count: {
    label: "长视频数",
    formula: "count(duration_seconds > 60)",
    meaning: "统计近 N 天内长视频数量，用于判断长视频样本是否足够。"
  },
  short_video_count: {
    label: "Shorts 数",
    formula: "count(duration_seconds <= 60)",
    meaning: "统计近 N 天内 Shorts 数量，用于识别频道是否主要依赖短视频。"
  },
  long_total_views: {
    label: "长视频播放",
    formula: "sum(长视频 views)",
    meaning: "更贴近常规品牌合作可预期曝光，不被 Shorts 爆量直接抬高。"
  },
  short_total_views: {
    label: "Shorts 播放",
    formula: "sum(Shorts views)",
    meaning: "反映短视频曝光能力，适合单独作为增长信号观察。"
  },
  avg_views: {
    label: "平均播放",
    formula: "total_recent_views / recent_video_count",
    meaning: "观察近期视频的平均播放水平，需结合粉丝量和播粉比判断。"
  },
  median_views: {
    label: "中位播放",
    formula: "最近 N 天视频 views 排序后的中位数",
    meaning: "比平均播放更抗极端爆款影响，更适合判断频道稳定基本盘。"
  },
  avg_engagement_rate: {
    label: "平均互动率",
    formula: "avg((likes + comments * 2) / max(views, 1))",
    meaning: "衡量近期视频的平均观众参与强度，评论权重更高。"
  },
  avg_view_sub_ratio: {
    label: "平均播粉比",
    formula: "avg(views / max(subscribers, 1))",
    meaning: "衡量视频是否跑赢频道体量，是发现潜力博主的核心指标之一。"
  },
  overperforming_video_count: {
    label: "爆款视频数",
    formula: "count(view_sub_ratio >= 0.4 或 video_performance_score >= 70)",
    meaning: "统计近期明显跑赢粉丝体量或综合表现强的视频数量。"
  },
  posting_frequency_per_week: {
    label: "周发布频率",
    formula: "recent_video_count / lookback_days * 7",
    meaning: "估算频道近期每周更新频率，用来判断内容供给是否稳定。"
  },
  video_performance_score: {
    label: "视频表现分",
    formula: "35*播粉比分 + 25*互动率分 + 15*评论率分 + 25*相对传播速度分",
    meaning: "单条视频的相对表现评分，重点看是否超过频道自身粉丝体量。"
  }
} as const;

const stageLabelMap = {
  created: "已创建",
  search: "候选搜索",
  enrichment: "指标补全",
  pre_score: "预评分",
  shortlist: "已生成入围",
  export: "已导出",
  done: "完成",
  failed: "失败"
} as const;

const statusLabelMap: Record<ResultStatus, string> = {
  candidate: "候选",
  enriched: "已补全",
  pre_scored: "已预评分",
  shortlisted: "已入围",
  exported: "已导出",
  rejected: "已淘汰",
  failed: "失败"
};

interface FixedMetricTooltipState {
  metric: keyof typeof metricHelpText;
  x: number;
  y: number;
}

function MetricHelp(props: {
  metric: keyof typeof metricHelpText;
  placement?: "default" | "top" | "bottomRight" | "fixedRight";
  onFixedHover?: (tooltip: FixedMetricTooltipState | null) => void;
}) {
  const info = metricHelpText[props.metric];
  const text = `${info.label}\n公式：${info.formula}\n意义：${info.meaning}`;
  const placementClass =
    props.placement === "top"
      ? "metric-help--top"
      : props.placement === "bottomRight"
        ? "metric-help--bottom-right"
        : props.placement === "fixedRight"
          ? "metric-help--fixed-right"
          : "";

  return (
    <span
      className={`metric-help ${placementClass}`}
      aria-label={text}
      data-tooltip={text}
      tabIndex={0}
      onMouseEnter={(event) => {
        if (props.placement !== "fixedRight") return;
        const rect = event.currentTarget.getBoundingClientRect();
        props.onFixedHover?.({
          metric: props.metric,
          x: rect.right + 8,
          y: Math.max(12, rect.top - 18)
        });
      }}
      onMouseLeave={() => props.placement === "fixedRight" && props.onFixedHover?.(null)}
      onFocus={(event) => {
        if (props.placement !== "fixedRight") return;
        const rect = event.currentTarget.getBoundingClientRect();
        props.onFixedHover?.({
          metric: props.metric,
          x: rect.right + 8,
          y: Math.max(12, rect.top - 18)
        });
      }}
      onBlur={() => props.placement === "fixedRight" && props.onFixedHover?.(null)}
    >
      ?
    </span>
  );
}

function FixedMetricTooltip(props: { tooltip: FixedMetricTooltipState | null }) {
  if (!props.tooltip) return null;
  const info = metricHelpText[props.tooltip.metric];
  const tooltipWidth = 360;
  const left = Math.min(props.tooltip.x, Math.max(12, window.innerWidth - tooltipWidth - 16));
  return (
    <div className="fixed-metric-tooltip" style={{ left, top: props.tooltip.y }}>
      <strong>{info.label}</strong>
      <span>公式：{info.formula}</span>
      <span>意义：{info.meaning}</span>
    </div>
  );
}

function normalizeAvatarUrl(url: string): string {
  return url.replace("https://yt3.ggpht.com/", "https://yt3.googleusercontent.com/");
}

function ChannelAvatar(props: {
  url?: string | null;
  label: string;
  size: "row" | "detail";
}) {
  const [failed, setFailed] = useState(false);
  const initials = props.label.slice(0, props.size === "detail" ? 2 : 1).toUpperCase() || "?";

  useEffect(() => {
    setFailed(false);
  }, [props.url]);

  if (props.url && !failed) {
    return (
      <img
        className={props.size === "detail" ? "detail-avatar-image" : "row-avatar-image"}
        src={normalizeAvatarUrl(props.url)}
        alt={props.label}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }

  return <div className={props.size === "detail" ? "detail-avatar" : "row-avatar"}>{initials}</div>;
}

function formatCompactNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  if (Math.abs(value) >= 10000) {
    return `${(value / 10000).toFixed(value >= 100000 ? 0 : 1)}万`;
  }
  return new Intl.NumberFormat("zh-CN").format(value);
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  return `${(value * 100).toFixed(1)}%`;
}

function formatDuration(seconds: number | null | undefined): string {
  if (!seconds) return "-";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${hours}:${String(mins).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function parseAnalysisVideos(raw: string | null | undefined): ChannelAnalysisVideoMetric[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as ChannelAnalysisVideoMetric[] : [];
  } catch {
    return [];
  }
}

function parseAnalysisMetricGroup(raw: string | null | undefined): ChannelAnalysisMetricGroup | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed as ChannelAnalysisMetricGroup : null;
  } catch {
    return null;
  }
}

const analysisTabLabels: Record<"overall" | ChannelAnalysisVideoType, string> = {
  overall: "总览",
  long: "长视频",
  short: "Shorts"
};

const videoTypeLabels: Record<ChannelAnalysisVideoType, string> = {
  long: "长视频",
  short: "Shorts"
};

const collaborationFitLabels = {
  long_video_priority: "长视频合作优先",
  shorts_exposure: "Shorts 曝光型合作",
  mixed: "混合型高潜力",
  caution: "谨慎合作"
} as const;

function compareValues(
  left: string | number | null | undefined,
  right: string | number | null | undefined,
  direction: SortDirection
): number {
  const multiplier = direction === "asc" ? 1 : -1;

  if (typeof left === "number" || typeof right === "number") {
    const leftValue = typeof left === "number" ? left : Number.NEGATIVE_INFINITY;
    const rightValue = typeof right === "number" ? right : Number.NEGATIVE_INFINITY;
    return (leftValue - rightValue) * multiplier;
  }

  return String(left ?? "").localeCompare(String(right ?? ""), "zh-CN") * multiplier;
}

function sortResults(results: CreatorResult[], sortKey: SortKey, sortDirection: SortDirection): CreatorResult[] {
  return [...results].sort((left, right) => {
    const compared = compareValues(left[sortKey], right[sortKey], sortDirection);
    if (compared !== 0) return compared;
    return compareValues(left.pre_score, right.pre_score, "desc");
  });
}

function summarizeActionResult(action: string, payload: unknown): string {
  const data = payload as Record<string, unknown>;

  switch (action) {
    case "run-search":
      return `候选搜索完成，新增 ${data.candidate_count ?? 0} 条结果。`;
    case "run-enrichment":
      return `指标补全完成，视频 ${data.video_metric_count ?? 0} 条，频道 ${data.channel_metric_count ?? 0} 条。`;
    case "run-pre-score":
      return `预评分完成，已计算 ${data.scored_count ?? 0} 条，跳过 ${data.skipped_count ?? 0} 条。`;
    case "run-shortlist":
      return `入围生成完成，入围 ${data.shortlisted_count ?? 0} 条，淘汰 ${data.rejected_count ?? 0} 条。`;
    default:
      return "操作已完成。";
  }
}

const tiktokStatusLabels: Record<TikTokJobRecord["status"], string> = {
  queued: "排队中",
  running: "运行中",
  succeeded: "已完成",
  failed: "失败"
};

function getTikTokAccounts(job: TikTokJobRecord | null): TikTokAccountSummary[] {
  const result = job?.result;
  if (!result) return [];
  const candidates = [result.accounts, result.creators, result.rows, result.topAccounts];
  const directAccounts = candidates.find((items): items is TikTokAccountSummary[] => Array.isArray(items));
  if (directAccounts) return directAccounts;
  if (Array.isArray(result.providerSummary)) {
    return result.providerSummary.flatMap((provider) => (Array.isArray(provider.accounts) ? provider.accounts : []));
  }
  return [];
}

function getTikTokOutputPath(job: TikTokJobRecord | null): string {
  const result = job?.result;
  if (!result) return "";
  return result.outputPath || result.outputFile || result.csvPath || "";
}

function getTikTokHandle(account: TikTokAccountSummary): string {
  return account.handle || account.author || account.uniqueId || account.username || "-";
}

function getTikTokProfileUrl(account: TikTokAccountSummary): string {
  const direct = account.homepage || account.profileUrl || account.url;
  if (direct) return direct;
  const handle = getTikTokHandle(account).replace(/^@/, "");
  return handle && handle !== "-" ? `https://www.tiktok.com/@${handle}` : "";
}

function getTikTokScore(account: TikTokAccountSummary): string {
  const score =
    account.genericDiscoveryScore ??
    account.finalScore ??
    account.score ??
    account.professionalCreatorScore ??
    account.amateurViralScore ??
    account.targetRelevance;
  return typeof score === "number" ? score.toFixed(1) : account.recommendation || account.brandSafety?.level || account.error || "-";
}

function getTikTokTypeLabel(account: TikTokAccountSummary, kind?: TikTokJobRecord["kind"]): string {
  if (account.creatorType) return account.creatorType;
  if (account.accountSummary?.creatorType) return account.accountSummary.creatorType;
  if (account.recommendation) return account.recommendation;
  if (kind === "profile-enrich") return account.brandSafety?.level ? `主页增强·${account.brandSafety.level}` : "主页已增强";
  if (kind === "visual-analyze") return "待双标准评分";
  if (kind === "score") return "已评分";
  if (kind === "search") return account.qualifies ? "高潜候选" : "初筛候选";
  return "待视觉分析";
}

function getTikTokActionLabel(action: TikTokJobRecord["kind"]): string {
  if (action === "search") return "搜索候选";
  if (action === "profile-enrich") return "主页增强";
  if (action === "visual-analyze") return "视觉分析";
  return "双标准评分";
}

export default function App() {
  const [mode, setMode] = useState<AppMode>("home");
  const [form, setForm] = useState<CreateJobInput>(defaultForm);
  const [jobData, setJobData] = useState<JobDetailResponse | null>(null);
  const [jobHistory, setJobHistory] = useState<JobRecord[]>([]);
  const [selectedResult, setSelectedResult] = useState<CreatorResult | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quotaSummary, setQuotaSummary] = useState<QuotaSummary | null>(null);
  const [showSearchOverlay, setShowSearchOverlay] = useState(false);
  const [channelInput, setChannelInput] = useState("");
  const [channelLookbackDays, setChannelLookbackDays] = useState(30);
  const [channelMaxVideos, setChannelMaxVideos] = useState(100);
  const [channelAnalysis, setChannelAnalysis] = useState<ChannelAnalysisDetailResponse | null>(null);
  const [analysisVideoType, setAnalysisVideoType] = useState<"overall" | ChannelAnalysisVideoType>("long");
  const [fixedMetricTooltip, setFixedMetricTooltip] = useState<FixedMetricTooltipState | null>(null);
  const [batchAnalysisResults, setBatchAnalysisResults] = useState<ChannelAnalysisDetailResponse[]>([]);
  const [batchAnalysisProgress, setBatchAnalysisProgress] = useState<{ done: number; total: number } | null>(null);
  const [tiktokForm, setTikTokForm] = useState({
    keyword: "roblox",
    region: "US",
    handles: "",
    limit: 10,
    videos: 2,
    frames: 3,
    scoreInput: ""
  });
  const [tiktokHealth, setTikTokHealth] = useState<TikTokHealth | null>(null);
  const [tiktokJobs, setTikTokJobs] = useState<TikTokJobRecord[]>([]);
  const [activeTikTokJobId, setActiveTikTokJobId] = useState<string | null>(null);

  const [filterSubscriberMin, setFilterSubscriberMin] = useState<number>(3000);
  const [filterSubscriberMax, setFilterSubscriberMax] = useState<number>(50000);
  const [filterPreScoreMin, setFilterPreScoreMin] = useState<number>(55);
  const [filterTier, setFilterTier] = useState<OpportunityTier | "all">("all");
  const [filterStatus, setFilterStatus] = useState<ResultStatus | "all">("all");
  const [sortKey, setSortKey] = useState<SortKey>("pre_score");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");

  async function refreshQuotaSummary(): Promise<void> {
    try {
      const quota = await fetchQuotaSummary();
      setQuotaSummary(quota);
    } catch {
      setQuotaSummary(null);
    }
  }

  async function refreshJobHistory(): Promise<void> {
    try {
      const jobs = await fetchJobs();
      setJobHistory(jobs);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void refreshQuotaSummary();
    void refreshJobHistory();
  }, []);

  useEffect(() => {
    if (mode !== "tiktokDiscovery") return;
    void refreshTikTokHealth();
    void refreshTikTokJobs();
  }, [mode]);

  useEffect(() => {
    if (!tiktokJobs.some((job) => job.status === "queued" || job.status === "running")) return;
    const timer = window.setInterval(() => {
      void refreshTikTokJobs();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [tiktokJobs]);

  useEffect(() => {
    if (!jobData?.results?.length) {
      setSelectedResult(null);
      return;
    }

    setSelectedResult((current) => {
      if (current) {
        const stillExists = jobData.results.find((item) => item.id === current.id);
        if (stillExists) return stillExists;
      }
      return jobData.results[0] ?? null;
    });
  }, [jobData]);

  const filteredResults = useMemo(() => {
    const results = jobData?.results ?? [];
    return sortResults(
      results.filter((result) => {
        return (
          (result.subscribers === 0 || (result.subscribers >= filterSubscriberMin && result.subscribers <= filterSubscriberMax)) &&
          (result.pre_score ?? 0) >= filterPreScoreMin &&
          (filterTier === "all" || result.opportunity_tier === filterTier) &&
          (filterStatus === "all" || result.status === filterStatus)
        );
      }),
      sortKey,
      sortDirection
    );
  }, [jobData, filterPreScoreMin, filterStatus, filterSubscriberMax, filterSubscriberMin, filterTier, sortDirection, sortKey]);

  const shortlistedCount = useMemo(
    () => (jobData?.results ?? []).filter((result) => result.status === "shortlisted").length,
    [jobData]
  );

  const averagePreScore = useMemo(() => {
    const values = (jobData?.results ?? []).map((result) => result.pre_score).filter((value): value is number => value !== null && value !== undefined);
    if (!values.length) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }, [jobData]);

  function setFormField<Key extends keyof CreateJobInput>(key: Key, value: CreateJobInput[Key]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleSort(nextKey: SortKey) {
    setSortDirection((currentDirection) => {
      if (sortKey === nextKey) return currentDirection === "asc" ? "desc" : "asc";
      return nextKey === "title" || nextKey === "channel_title" || nextKey === "status" || nextKey === "opportunity_tier" ? "asc" : "desc";
    });
    setSortKey(nextKey);
  }

  function sortIndicator(key: SortKey) {
    if (sortKey !== key) return null;
    return sortDirection === "asc" ? " ↑" : " ↓";
  }

  async function refreshJob(jobId: string) {
    const detail = await fetchJob(jobId);
    setJobData(detail);
    return detail;
  }

  async function switchToJob(jobId: string) {
    try {
      const detail = await fetchJob(jobId);
      setJobData(detail);
      setMode("workspace");
      setMessage(null);
      setError(null);
    } catch {
      setError("无法加载该任务，请重试。");
    }
  }

  async function runDefaultPipeline(keywordOverride?: string) {
    const keyword = (keywordOverride ?? form.keyword).trim();
    if (!keyword) {
      setError("请输入关键词后再开始搜索。");
      return;
    }

    setLoading("search");
    setError(null);
    setMessage(null);

    try {
      const input: CreateJobInput = { ...form, keyword };
      setForm(input);
      const job = await createJob(input);
      await runStage(job.id, "run-search");
      await runStage(job.id, "run-enrichment");
      await runStage(job.id, "run-pre-score");
      await refreshJob(job.id);
      await refreshQuotaSummary();
      await refreshJobHistory();
      setMode("workspace");
      setShowSearchOverlay(false);
      setMessage(`已完成“${keyword}”的候选搜索、指标补全和预评分。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "搜索失败，请稍后重试。");
    } finally {
      setLoading(null);
    }
  }

  async function handleStage(action: "run-shortlist") {
    if (!jobData) return;
    setLoading(action);
    setError(null);
    setMessage(null);

    try {
      const payload = await runStage(jobData.job.id, action);
      await refreshJob(jobData.job.id);
      setMessage(summarizeActionResult(action, payload));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败，请稍后重试。");
    } finally {
      setLoading(null);
    }
  }

  async function handleExport() {
    if (!jobData) return;
    setLoading("export");
    setError(null);
    setMessage(null);

    try {
      const result = await runExport(jobData.job.id, "xlsx");
      await refreshJob(jobData.job.id);
      window.open(result.download_url, "_blank", "noopener,noreferrer");
      setMessage("XLSX 导出已生成。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "导出失败，请稍后重试。");
    } finally {
      setLoading(null);
    }
  }

  async function handleBatchChannelAnalysis() {
    if (!jobData) return;
    const shortlisted = jobData.results.filter((r) => r.status === "shortlisted");
    const uniqueChannelIds = [...new Set(shortlisted.map((r) => r.channel_id).filter((id): id is string => Boolean(id)))];
    if (!uniqueChannelIds.length) {
      setError("没有已入围的频道，请先生成入围列表。");
      return;
    }
    setLoading("batch-analysis");
    setError(null);
    setMessage(null);
    setBatchAnalysisResults([]);
    setBatchAnalysisProgress({ done: 0, total: uniqueChannelIds.length });
    try {
      await runBatchChannelAnalysis(uniqueChannelIds, form.lookback_days, (done, total, result) => {
        setBatchAnalysisProgress({ done, total });
        setBatchAnalysisResults((prev) => [...prev, result]);
      });
      await refreshQuotaSummary();
      setMessage(`批量分析完成，共分析 ${uniqueChannelIds.length} 个频道。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "批量分析失败，请稍后重试。");
    } finally {
      setLoading(null);
      setBatchAnalysisProgress(null);
    }
  }

  async function handleRunChannelAnalysis() {
    const channelUrl = channelInput.trim();
    if (!channelUrl) {
      setError("请输入频道链接、@handle 或 channel ID。");
      return;
    }

    setLoading("channel-analysis");
    setError(null);
    setMessage(null);

    try {
      const job = await createChannelAnalysisJob({
        channel_url: channelUrl,
        lookback_days: channelLookbackDays,
        max_videos: channelMaxVideos
      });
      const detail = await runChannelAnalysis(job.id);
      setChannelAnalysis(detail);
      setAnalysisVideoType("long");
      await refreshQuotaSummary();
      setMode("channelAnalysis");
      setMessage(`已完成“${detail.result?.channel_title ?? channelUrl}”的博主分析。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "博主分析失败，请稍后重试。");
    } finally {
      setLoading(null);
    }
  }

  async function refreshTikTokHealth(): Promise<void> {
    try {
      const health = await fetchTikTokHealth();
      setTikTokHealth(health);
    } catch {
      setTikTokHealth(null);
    }
  }

  async function refreshTikTokJobs(): Promise<void> {
    try {
      const jobs = await fetchTikTokJobs();
      setTikTokJobs(jobs);
      setActiveTikTokJobId((current) => current || jobs[0]?.id || null);
    } catch {
      setTikTokJobs([]);
    }
  }

  async function waitForTikTokJob(jobId: string, action: TikTokJobRecord["kind"]): Promise<void> {
    const maxAttempts = action === "visual-analyze" ? 220 : 100;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, attempt === 0 ? 900 : 1800));
      const latest = await fetchTikTokJob(jobId);
      setActiveTikTokJobId(latest.id);
      setTikTokJobs((current) => [latest, ...current.filter((item) => item.id !== latest.id)]);
      if (latest.status === "succeeded" || latest.status === "failed") {
        const count = getTikTokAccounts(latest).length;
        setMessage(
          latest.status === "succeeded"
            ? `${getTikTokActionLabel(action)}已完成：${jobId}，返回 ${count} 个账号。`
            : `${getTikTokActionLabel(action)}失败：${jobId}`
        );
        return;
      }
    }
    setMessage(`${getTikTokActionLabel(action)}仍在运行：${jobId}，可以点“刷新任务”查看最新状态。`);
  }

  function setTikTokFormField<Key extends keyof typeof tiktokForm>(key: Key, value: (typeof tiktokForm)[Key]) {
    setTikTokForm((current) => ({ ...current, [key]: value }));
  }

  function splitTikTokHandles(): string[] {
    return tiktokForm.handles
      .split(/[\n,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function handlesFromActiveTikTokAccounts(): string[] {
    return activeTikTokAccounts
      .map((account) => getTikTokHandle(account))
      .map((handle) => handle.replace(/^@/, ""))
      .filter((handle) => handle && handle !== "-");
  }

  async function submitTikTokTask(action: "search" | "profile-enrich" | "visual-analyze" | "score") {
    setLoading(`tiktok-${action}`);
    setError(null);
    setMessage(null);

    try {
      let handles = splitTikTokHandles();
      if ((action === "profile-enrich" || action === "visual-analyze") && !handles.length) {
        handles = handlesFromActiveTikTokAccounts();
        if (handles.length) {
          setTikTokForm((current) => ({
            ...current,
            handles: current.handles.trim() ? current.handles : handles.join("\n")
          }));
        }
      }
      if ((action === "profile-enrich" || action === "visual-analyze") && !handles.length) {
        setError("请先搜索出候选账号，或手动输入至少一个 TikTok 账号 Handle / 主页链接。");
        return;
      }
      if (action === "score" && !tiktokForm.scoreInput.trim()) {
        setError("请先填写视觉分析产出的 analysis-result.json 路径。");
        return;
      }

      const job = await createTikTokTask(action, {
        keyword: tiktokForm.keyword,
        region: tiktokForm.region,
        handles,
        limit: tiktokForm.limit,
        videos: tiktokForm.videos,
        frames: tiktokForm.frames,
        input: tiktokForm.scoreInput
      });
      setActiveTikTokJobId(job.id);
      setTikTokJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
      setMessage(
        (action === "profile-enrich" || action === "visual-analyze") && handles.length
          ? `${getTikTokActionLabel(action)}已提交：${job.id}，已使用 ${handles.length} 个账号，正在等待结果...`
          : `${getTikTokActionLabel(action)}已提交：${job.id}，正在等待结果...`
      );
      await waitForTikTokJob(job.id, action);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "TikTok 任务提交失败。");
    } finally {
      setLoading(null);
    }
  }

  async function selectTikTokJob(jobId: string) {
    try {
      const job = await fetchTikTokJob(jobId);
      setActiveTikTokJobId(job.id);
      setTikTokJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法读取 TikTok 任务。");
    }
  }

  const currentStage = jobData ? stageLabelMap[jobData.job.stage] ?? jobData.job.stage : "未开始";
  const currentKeyword = jobData?.job.keyword ?? "未运行任务";
  const activeTikTokJob = tiktokJobs.find((job) => job.id === activeTikTokJobId) ?? tiktokJobs[0] ?? null;
  const activeTikTokAccounts = getTikTokAccounts(activeTikTokJob);
  const activeTikTokOutputPath = getTikTokOutputPath(activeTikTokJob);
  const tiktokScriptsReady = tiktokHealth ? Object.values(tiktokHealth.scripts).every(Boolean) : false;
  const tiktokSearchReady = Boolean(tiktokHealth?.env.TIKHUB_KEY);
  const tiktokVisionReady = Boolean(tiktokHealth?.env.TIKHUB_KEY && tiktokHealth.env.FOXCODE_API_KEY);
  const channelVideos = parseAnalysisVideos(channelAnalysis?.result?.videos_json);
  const analysisResult = channelAnalysis?.result ?? null;
  const overallMetrics = parseAnalysisMetricGroup(analysisResult?.overall_metrics_json);
  const longVideoMetrics = parseAnalysisMetricGroup(analysisResult?.long_video_metrics_json);
  const shortVideoMetrics = parseAnalysisMetricGroup(analysisResult?.short_video_metrics_json);
  const activeMetricGroup =
    analysisVideoType === "long" ? longVideoMetrics : analysisVideoType === "short" ? shortVideoMetrics : overallMetrics;
  const filteredChannelVideos =
    analysisVideoType === "overall"
      ? channelVideos
      : channelVideos.filter((video) => video.video_type === analysisVideoType);

  if (mode === "tiktokDiscovery") {
    return (
      <div className="dashboard-shell">
        <aside className="dashboard-sidebar">
          <div className="sidebar-brand">
            <div className="sidebar-brand__logo">✦</div>
            <div>
              <div className="sidebar-brand__title">Discovery Engine</div>
              <div className="sidebar-brand__meta">TikTok Discovery</div>
            </div>
          </div>

          <button type="button" className="sidebar-primary-button" onClick={() => void submitTikTokTask("search")}>
            ＋ 新建 TikTok 搜索
          </button>

          <nav className="sidebar-nav">
            <button type="button" className="sidebar-link" onClick={() => setMode("workspace")}>YouTube 发现</button>
            <button type="button" className="sidebar-link" onClick={() => setMode("channelAnalysis")}>博主分析</button>
            <button type="button" className="sidebar-link sidebar-link--active">TikTok Discovery</button>
          </nav>

          <div className="quota-panel">
            <div className="quota-panel__label">TikTok Runtime</div>
            <div className="quota-panel__value">{tiktokScriptsReady ? "Ready" : "Check"}</div>
            <div className="quota-panel__meta">
              <span>Search {tiktokSearchReady ? "OK" : "Missing key"}</span>
              <span>Vision {tiktokVisionReady ? "OK" : "Missing key"}</span>
            </div>
            <div className="quota-panel__date">{tiktokHealth?.script_root ?? "读取中..."}</div>
          </div>

          {tiktokJobs.length > 0 && (
            <div className="sidebar-history">
              <div className="sidebar-history__label">TikTok 任务</div>
              <div className="sidebar-history__list">
                {tiktokJobs.map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    className={`sidebar-history__item${activeTikTokJob?.id === job.id ? " sidebar-history__item--active" : ""}`}
                    onClick={() => void selectTikTokJob(job.id)}
                  >
                    <span className="sidebar-history__keyword">{job.kind}</span>
                    <span className="sidebar-history__meta">{tiktokStatusLabels[job.status]} · {job.id}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>

        <div className="dashboard-main">
          <header className="top-bar">
            <button type="button" className="dashboard-action dashboard-action--primary top-bar__home-button" onClick={() => setMode("home")}>
              首页
            </button>
            <div className="top-bar__actions">
              <button type="button" className="dashboard-action" onClick={() => void refreshTikTokHealth()}>刷新环境</button>
              <button type="button" className="dashboard-action" onClick={() => void refreshTikTokJobs()}>刷新任务</button>
            </div>
          </header>

          <main className="dashboard-content">
            <section className="hero-layout">
              <div className="hero-copy-card">
                <div className="eyebrow-badge">
                  <span className="eyebrow-dot" />
                  Cross-platform Discovery
                </div>
                <h1>TikTok高潜账号挖掘.</h1>
                <p>按关键词和地区场景发现 TikTok 候选账号，再分阶段做主页增强、视觉抽帧分析和素人/专业博主双标准评分。</p>
              </div>

              <div className="hero-search-panel">
                <div className="hero-search-panel__glow" />
                <div className="hero-search-panel__content">
                  <div className="hero-search-row">
                    <input
                      value={tiktokForm.keyword}
                      onChange={(event) => setTikTokFormField("keyword", event.target.value)}
                      placeholder="输入关键词，例如 roblox / cat / fitness..."
                    />
                    <button type="button" onClick={() => void submitTikTokTask("search")} disabled={loading === "tiktok-search"}>
                      {loading === "tiktok-search" ? "搜索中..." : "搜索候选"}
                    </button>
                  </div>
                  <div className="hero-config-grid">
                    <label>
                      <span>搜索地区场景</span>
                      <input value={tiktokForm.region} onChange={(event) => setTikTokFormField("region", event.target.value.toUpperCase())} />
                    </label>
                    <label>
                      <span>输出账号数</span>
                      <input type="number" value={tiktokForm.limit} onChange={(event) => setTikTokFormField("limit", Number(event.target.value) || 10)} />
                    </label>
                    <label>
                      <span>每账号视频数</span>
                      <input type="number" value={tiktokForm.videos} onChange={(event) => setTikTokFormField("videos", Number(event.target.value) || 2)} />
                    </label>
                    <label>
                      <span>每视频抽帧数</span>
                      <input type="number" value={tiktokForm.frames} onChange={(event) => setTikTokFormField("frames", Number(event.target.value) || 3)} />
                    </label>
                  </div>
                </div>
              </div>
            </section>

            {message ? <div className="success-banner">{message}</div> : null}
            {error ? <div className="error-banner">{error}</div> : null}

            <section className="stat-grid">
              <div className="stat-panel">
                <div className="stat-label">脚本状态</div>
                <div className="stat-value">{tiktokScriptsReady ? "Ready" : "Missing"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">搜索源</div>
                <div className="stat-value stat-value--small">{tiktokSearchReady ? "TikHub" : "等待 TikHub Key"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">视觉分析</div>
                <div className="stat-value">{tiktokVisionReady ? "Ready" : "Missing"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">当前任务</div>
                <div className="stat-value stat-value--truncate">{activeTikTokJob ? `${activeTikTokJob.kind} · ${tiktokStatusLabels[activeTikTokJob.status]}` : "未运行"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">结果预览</div>
                <div className="stat-value">{activeTikTokAccounts.length}</div>
              </div>
            </section>

            <section className="workspace-grid">
              <section className="workspace-panel workspace-panel--table">
                <div className="workspace-panel__header">
                  <div>
                    <h2>TikTok 任务输入</h2>
                    <p>先搜索候选账号；有账号后再做主页增强和视觉分析；评分任务读取视觉分析产物，不消耗外部数据源。</p>
                  </div>
                </div>

                <div className="tiktok-form-stack">
                  <label>
                    <span>TikTok 账号 Handle / 主页链接</span>
                    <textarea
                      value={tiktokForm.handles}
                      onChange={(event) => setTikTokFormField("handles", event.target.value)}
                      placeholder={"only1_floren\nbepo0004\nhttps://www.tiktok.com/@example"}
                      rows={7}
                    />
                  </label>
                  <label>
                    <span>评分输入 JSON 路径</span>
                    <input
                      value={tiktokForm.scoreInput}
                      onChange={(event) => setTikTokFormField("scoreInput", event.target.value)}
                      placeholder="D:\\cat\\outputs\\tiktok_handle_visual_analysis\\...\\analysis-result.json"
                    />
                  </label>
                  <div className="tiktok-action-grid">
                    <button type="button" className="dashboard-action dashboard-action--primary" onClick={() => void submitTikTokTask("search")} disabled={loading === "tiktok-search"}>
                      搜索候选
                    </button>
                    <button type="button" className="dashboard-action" onClick={() => void submitTikTokTask("profile-enrich")} disabled={loading === "tiktok-profile-enrich"}>
                      主页增强
                    </button>
                    <button type="button" className="dashboard-action" onClick={() => void submitTikTokTask("visual-analyze")} disabled={loading === "tiktok-visual-analyze"}>
                      视觉分析
                    </button>
                    <button type="button" className="dashboard-action" onClick={() => void submitTikTokTask("score")} disabled={loading === "tiktok-score"}>
                      双标准评分
                    </button>
                  </div>
                </div>

                <div className="results-table-wrap tiktok-result-wrap">
                  <table className="results-table">
                    <thead>
                      <tr>
                        <th>账号</th>
                        <th>地区</th>
                        <th className="numeric">粉丝</th>
                        <th className="numeric">评分/信号</th>
                        <th>类型</th>
                        <th>主页</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeTikTokAccounts.map((account, index) => {
                        const profileUrl = getTikTokProfileUrl(account);
                        return (
                          <tr key={`${getTikTokHandle(account)}-${index}`}>
                            <td>{getTikTokHandle(account)}</td>
                            <td>{account.country || account.region || "-"}</td>
                            <td className="numeric">{formatCompactNumber(account.followers ?? account.followerCount ?? account.stats?.followerCount)}</td>
                            <td className="numeric metric-positive">{getTikTokScore(account)}</td>
                            <td>{getTikTokTypeLabel(account, activeTikTokJob?.kind)}</td>
                            <td>{profileUrl ? <a href={profileUrl} target="_blank" rel="noreferrer">打开</a> : "-"}</td>
                          </tr>
                        );
                      })}
                      {!activeTikTokAccounts.length ? (
                        <tr>
                          <td colSpan={6} className="centered">暂无可预览账号。运行任务后这里会展示结构化结果。</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </section>

              <aside className="workspace-panel workspace-panel--detail">
                {activeTikTokJob ? (
                  <div className="detail-body">
                    <section className="detail-section">
                      <h4>任务状态</h4>
                      <div className="detail-list">
                        <div className="detail-list__item"><span>任务 ID</span><strong>{activeTikTokJob.id}</strong></div>
                        <div className="detail-list__item"><span>任务类型</span><strong>{activeTikTokJob.kind}</strong></div>
                        <div className="detail-list__item"><span>状态</span><strong>{tiktokStatusLabels[activeTikTokJob.status]}</strong></div>
                        <div className="detail-list__item"><span>返回码</span><strong>{activeTikTokJob.returncode ?? "-"}</strong></div>
                      </div>
                    </section>
                    <section className="detail-section">
                      <h4>输出文件</h4>
                      <p className="detail-note">{activeTikTokOutputPath || "任务完成后显示 outputPath。"}</p>
                    </section>
                    <section className="detail-section">
                      <h4>stderr</h4>
                      <pre className="tiktok-log">{activeTikTokJob.stderr || "无错误输出。"}</pre>
                    </section>
                    <section className="detail-section">
                      <h4>stdout</h4>
                      <pre className="tiktok-log">{activeTikTokJob.stdout || "暂无输出。"}</pre>
                    </section>
                  </div>
                ) : (
                  <div className="detail-empty">
                    <h3>等待 TikTok 任务</h3>
                    <p>先输入关键词发起搜索，或粘贴已知账号做主页增强/视觉分析。</p>
                  </div>
                )}
              </aside>
            </section>
          </main>
        </div>
      </div>
    );
  }

  if (mode === "channelAnalysis") {
    const result = analysisResult;
    return (
      <div className="dashboard-shell">
        <FixedMetricTooltip tooltip={fixedMetricTooltip} />
        <aside className="dashboard-sidebar">
          <div className="sidebar-brand">
            <div className="sidebar-brand__logo">✦</div>
            <div>
              <div className="sidebar-brand__title">Discovery Engine</div>
              <div className="sidebar-brand__meta">Creator Analysis</div>
            </div>
          </div>

          <button type="button" className="sidebar-primary-button" onClick={() => setMode("workspace")}>
            返回发现中心
          </button>

          <nav className="sidebar-nav">
            <button type="button" className="sidebar-link" onClick={() => setMode("workspace")}>发现中心</button>
            <button type="button" className="sidebar-link sidebar-link--active">博主分析</button>
            <button type="button" className="sidebar-link" onClick={() => setMode("tiktokDiscovery")}>TikTok Discovery</button>
          </nav>

          <div className="quota-panel">
            <div className="quota-panel__label">API 额度</div>
            <div className="quota-panel__value">{quotaSummary ? `${quotaSummary.used_units} / ${quotaSummary.daily_limit}` : "-- / --"}</div>
            <div className="quota-panel__progress">
              <div className="quota-panel__progress-bar" style={{ width: `${quotaSummary?.percent_used ?? 0}%` }} />
            </div>
            <div className="quota-panel__meta">
              <span>剩余 {quotaSummary ? quotaSummary.remaining_units : "--"}</span>
              <span>{quotaSummary ? `${quotaSummary.percent_used.toFixed(1)}%` : "--"}</span>
            </div>
          </div>
        </aside>

        <div className="dashboard-main">
          <header className="top-bar">
            <button type="button" className="dashboard-action dashboard-action--primary top-bar__home-button" onClick={() => setMode("home")}>
              首页
            </button>
          <div className="top-bar__actions">
            <button type="button" className="dashboard-action" onClick={() => setMode("workspace")}>关键词挖掘</button>
            <button type="button" className="dashboard-action" onClick={() => setMode("tiktokDiscovery")}>TikTok Discovery</button>
          </div>
          </header>

          <main className="dashboard-content">
            <section className="hero-layout">
              <div className="hero-copy-card">
                <div className="eyebrow-badge">
                  <span className="eyebrow-dot" />
                  Creator Analysis
                </div>
                <h1>博主分析模块.</h1>
                <p>输入频道链接或 @handle，自动抓取过去 {channelLookbackDays} 天视频数据，计算频道近期表现评分。</p>
              </div>

              <div className="hero-search-panel">
                <div className="hero-search-panel__glow" />
                <div className="hero-search-panel__content">
                  <div className="hero-search-row">
                    <input
                      value={channelInput}
                      onChange={(event) => setChannelInput(event.target.value)}
                      placeholder="输入频道链接、@handle 或 channel ID..."
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleRunChannelAnalysis();
                        }
                      }}
                    />
                    <button type="button" onClick={() => void handleRunChannelAnalysis()} disabled={loading === "channel-analysis"}>
                      {loading === "channel-analysis" ? "分析中..." : "开始分析"}
                    </button>
                  </div>
                  <div className="hero-config-grid">
                    <label>
                      <span>回看天数</span>
                      <input type="number" value={channelLookbackDays} onChange={(event) => setChannelLookbackDays(Number(event.target.value) || 30)} />
                    </label>
                    <label>
                      <span>最大视频数</span>
                      <input type="number" value={channelMaxVideos} onChange={(event) => setChannelMaxVideos(Number(event.target.value) || 100)} />
                    </label>
                  </div>
                </div>
              </div>
            </section>

            {message ? <div className="success-banner">{message}</div> : null}
            {error ? <div className="error-banner">{error}</div> : null}

            <section className="stat-grid">
              <div className="stat-panel">
                <div className="stat-label">频道</div>
                <div className="stat-value stat-value--truncate">{result?.channel_title ?? "未分析"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">创作者评分<MetricHelp metric="creator_analysis_score" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{result?.creator_analysis_score?.toFixed(1) ?? "-"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">长视频强度<MetricHelp metric="long_video_strength_score" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{result?.long_video_strength_score?.toFixed(1) ?? "-"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">Shorts 增长<MetricHelp metric="shorts_growth_signal_score" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{result?.shorts_growth_signal_score?.toFixed(1) ?? "-"}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">Shorts 依赖度<MetricHelp metric="shorts_dependency_score" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{formatPercent(result?.shorts_dependency_score)}</div>
              </div>
            </section>

            <section className="stat-grid stat-grid--analysis">
              <div className="stat-panel">
                <div className="stat-label">长视频数<MetricHelp metric="long_video_count" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{result?.long_video_count ?? 0}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">Shorts 数<MetricHelp metric="short_video_count" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{result?.short_video_count ?? 0}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">长视频播放<MetricHelp metric="long_total_views" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{formatCompactNumber(result?.long_total_views)}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">Shorts 播放<MetricHelp metric="short_total_views" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value">{formatCompactNumber(result?.short_total_views)}</div>
              </div>
              <div className="stat-panel">
                <div className="stat-label">合作判断<MetricHelp metric="collaboration_fit" placement="fixedRight" onFixedHover={setFixedMetricTooltip} /></div>
                <div className="stat-value stat-value--small">{result?.collaboration_fit ? collaborationFitLabels[result.collaboration_fit] : "-"}</div>
              </div>
            </section>

            <section className="workspace-grid">
              <section className="workspace-panel workspace-panel--table">
                <div className="workspace-panel__header">
                  <div>
                    <h2>近 30 天视频表现：{analysisTabLabels[analysisVideoType]}</h2>
                    <p>默认聚焦长视频，Shorts 单独作为曝光和增长信号，避免高估合作价值。</p>
                  </div>
                  <div className="analysis-tabs">
                    {(["long", "short", "overall"] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        className={analysisVideoType === tab ? "analysis-tab analysis-tab--active" : "analysis-tab"}
                        onClick={() => setAnalysisVideoType(tab)}
                      >
                        {analysisTabLabels[tab]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="analysis-summary-strip">
                  <span>视频 {activeMetricGroup?.video_count ?? 0}</span>
                  <span>播放 {formatCompactNumber(activeMetricGroup?.total_views)}</span>
                  <span>平均播放 {formatCompactNumber(activeMetricGroup?.avg_views)}</span>
                  <span>平均播粉比 {formatPercent(activeMetricGroup?.avg_view_sub_ratio)}</span>
                  <span>平均表现分 {activeMetricGroup?.avg_video_performance_score?.toFixed(1) ?? "-"}</span>
                </div>
                <div className="results-table-wrap">
                  <table className="results-table">
                    <thead>
                      <tr>
                        <th>标题</th>
                        <th className="centered">类型</th>
                        <th className="numeric">时长</th>
                        <th className="numeric">播放量</th>
                        <th className="numeric">点赞</th>
                        <th className="numeric">评论</th>
                        <th className="numeric">互动率<MetricHelp metric="engagement_rate" placement="bottomRight" /></th>
                        <th className="numeric">播粉比<MetricHelp metric="view_sub_ratio" placement="bottomRight" /></th>
                        <th className="numeric">相对速度<MetricHelp metric="relative_velocity" placement="bottomRight" /></th>
                        <th className="centered">表现分<MetricHelp metric="video_performance_score" placement="bottomRight" /></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredChannelVideos.map((video) => (
                        <tr key={video.video_id}>
                          <td>
                            <a href={video.video_url} target="_blank" rel="noreferrer" className="channel-cell__title">{video.title}</a>
                            <div className="channel-cell__meta">{video.published_at}</div>
                          </td>
                          <td className="centered"><span className={`video-type-pill video-type-pill--${video.video_type}`}>{videoTypeLabels[video.video_type]}</span></td>
                          <td className="numeric">{formatDuration(video.duration_seconds)}</td>
                          <td className="numeric">{formatCompactNumber(video.views)}</td>
                          <td className="numeric">{formatCompactNumber(video.likes)}</td>
                          <td className="numeric">{formatCompactNumber(video.comments)}</td>
                          <td className="numeric metric-positive">{formatPercent(video.engagement_rate)}</td>
                          <td className="numeric metric-positive">{formatPercent(video.view_sub_ratio)}</td>
                          <td className="numeric">{video.relative_velocity.toFixed(3)}</td>
                          <td className="centered"><span className="score-pill">{video.video_performance_score.toFixed(0)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <aside className="workspace-panel workspace-panel--detail">
                {result ? (
                  <>
                    <div className="detail-cover">
                      <div className="detail-cover__overlay" />
                      <div className="detail-cover__content">
                        <ChannelAvatar url={result.avatar_url} label={result.channel_title} size="detail" />
                        <div>
                          <h3>{result.channel_title}</h3>
                          <a href={result.channel_url} target="_blank" rel="noreferrer">{result.channel_url.replace("https://www.", "")}</a>
                        </div>
                      </div>
                    </div>
                    <div className="detail-body">
                      <section className="detail-section">
                        <h4>频道概览</h4>
                        <div className="metric-grid">
                          <div className="metric-card"><span>粉丝数</span><strong>{formatCompactNumber(result.subscribers)}</strong></div>
                          <div className="metric-card"><span>国家</span><strong>{result.country || "无"}</strong></div>
                          <div className="metric-card"><span>总播放</span><strong>{formatCompactNumber(result.total_channel_views)}</strong></div>
                          <div className="metric-card"><span>总视频</span><strong>{formatCompactNumber(result.channel_video_count)}</strong></div>
                        </div>
                      </section>
                      <section className="detail-section">
                        <h4>合作判断</h4>
                        <div className="analysis-fit-card">
                          <strong>{result.collaboration_fit ? collaborationFitLabels[result.collaboration_fit] : "-"}</strong>
                          <span>
                            长视频强度 {result.long_video_strength_score?.toFixed(1) ?? "-"}，
                            Shorts 依赖度 {formatPercent(result.shorts_dependency_score)}。
                          </span>
                        </div>
                      </section>
                      <section className="detail-section">
                        <h4>长视频表现</h4>
                        <div className="detail-list">
                          <div className="detail-list__item"><span>长视频数<MetricHelp metric="long_video_count" /></span><strong>{result.long_video_count ?? 0}</strong></div>
                          <div className="detail-list__item"><span>长视频播放<MetricHelp metric="long_total_views" /></span><strong>{formatCompactNumber(result.long_total_views)}</strong></div>
                          <div className="detail-list__item"><span>平均播放<MetricHelp metric="avg_views" /></span><strong>{formatCompactNumber(longVideoMetrics?.avg_views)}</strong></div>
                          <div className="detail-list__item"><span>平均播粉比<MetricHelp metric="avg_view_sub_ratio" /></span><strong className="metric-positive">{formatPercent(longVideoMetrics?.avg_view_sub_ratio)}</strong></div>
                        </div>
                      </section>
                      <section className="detail-section">
                        <h4>Shorts 表现</h4>
                        <div className="detail-list">
                          <div className="detail-list__item"><span>Shorts 数<MetricHelp metric="short_video_count" /></span><strong>{result.short_video_count ?? 0}</strong></div>
                          <div className="detail-list__item"><span>Shorts 播放<MetricHelp metric="short_total_views" /></span><strong>{formatCompactNumber(result.short_total_views)}</strong></div>
                          <div className="detail-list__item"><span>平均播放<MetricHelp metric="avg_views" /></span><strong>{formatCompactNumber(shortVideoMetrics?.avg_views)}</strong></div>
                          <div className="detail-list__item"><span>平均播粉比<MetricHelp metric="avg_view_sub_ratio" /></span><strong className="metric-positive">{formatPercent(shortVideoMetrics?.avg_view_sub_ratio)}</strong></div>
                        </div>
                      </section>
                      <section className="detail-section">
                        <h4>整体聚合</h4>
                        <div className="detail-list">
                          <div className="detail-list__item"><span>平均播放<MetricHelp metric="avg_views" /></span><strong>{formatCompactNumber(result.avg_views)}</strong></div>
                          <div className="detail-list__item"><span>中位播放<MetricHelp metric="median_views" /></span><strong>{formatCompactNumber(result.median_views)}</strong></div>
                          <div className="detail-list__item"><span>平均互动率<MetricHelp metric="avg_engagement_rate" /></span><strong className="metric-positive">{formatPercent(result.avg_engagement_rate)}</strong></div>
                          <div className="detail-list__item"><span>平均播粉比<MetricHelp metric="avg_view_sub_ratio" /></span><strong className="metric-positive">{formatPercent(result.avg_view_sub_ratio)}</strong></div>
                          <div className="detail-list__item"><span>爆款视频数<MetricHelp metric="overperforming_video_count" /></span><strong>{result.overperforming_video_count ?? 0}</strong></div>
                          <div className="detail-list__item"><span>周发布频率<MetricHelp metric="posting_frequency_per_week" /></span><strong>{result.posting_frequency_per_week?.toFixed(1) ?? "-"}</strong></div>
                        </div>
                      </section>
                    </div>
                  </>
                ) : (
                  <div className="detail-empty">
                    <h3>等待分析</h3>
                    <p>输入频道链接后，系统会抓取该频道近 30 天视频并生成报告。</p>
                  </div>
                )}
              </aside>
            </section>
          </main>
        </div>
      </div>
    );
  }

  if (mode === "home") {
    return (
      <div className="landing-shell">
        <div className="landing-grid" />
        <div className="landing-glow landing-glow--left" />
        <div className="landing-glow landing-glow--right" />
        <div className="landing-glow landing-glow--bottom" />
        <div className="landing-particle landing-particle--one" />
        <div className="landing-particle landing-particle--two" />
        <div className="landing-particle landing-particle--three" />

        <main className="landing-main">
          <section className="landing-hero">
            <h1>YouTube 创作者雷达</h1>
            <div className="landing-search">
              <input
                value={form.keyword}
                onChange={(event) => setFormField("keyword", event.target.value)}
                placeholder="搜索创作者、关键词或趋势方向..."
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void runDefaultPipeline();
                  }
                }}
              />
              <button type="button" onClick={() => void runDefaultPipeline()} disabled={loading === "search"}>
                {loading === "search" ? "搜索中..." : "开始搜索"}
              </button>
            </div>
            <div className="landing-return">
              <button type="button" className="landing-return__button" onClick={() => setMode("channelAnalysis")}>
                分析单个博主频道
              </button>
              <button type="button" className="landing-return__button" onClick={() => setMode("tiktokDiscovery")}>
                TikTok 高潜账号
              </button>
            </div>
            {jobData ? (
              <div className="landing-return">
                <button type="button" className="landing-return__button" onClick={() => setMode("workspace")}>
                  返回工作台
                </button>
                <div className="landing-return__text">当前保留任务：{jobData.job.keyword}</div>
              </div>
            ) : null}
            {error ? <div className="error-banner" style={{ marginTop: 18 }}>{error}</div> : null}
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="dashboard-shell">
      {showSearchOverlay ? (
        <div className="search-overlay" onClick={() => setShowSearchOverlay(false)}>
          <div className="search-overlay__panel" onClick={(event) => event.stopPropagation()}>
            <div className="search-overlay__title">新建搜索任务</div>
            <div className="landing-search">
              <input
                value={form.keyword}
                onChange={(event) => setFormField("keyword", event.target.value)}
                placeholder="输入关键词，使用默认参数快速开始..."
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void runDefaultPipeline();
                  }
                }}
              />
              <button type="button" onClick={() => void runDefaultPipeline()} disabled={loading === "search"}>
                {loading === "search" ? "搜索中..." : "开始搜索"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <aside className="dashboard-sidebar">
        <div className="sidebar-brand">
          <div className="sidebar-brand__logo">✦</div>
          <div>
            <div className="sidebar-brand__title">Discovery Engine</div>
            <div className="sidebar-brand__meta">Local Pipeline</div>
          </div>
        </div>

        <button type="button" className="sidebar-primary-button" onClick={() => setShowSearchOverlay(true)}>
          ＋ 新建搜索任务
        </button>

        <nav className="sidebar-nav">
          <button type="button" className="sidebar-link sidebar-link--active">发现中心</button>
          <button type="button" className="sidebar-link" onClick={() => setMode("channelAnalysis")}>博主分析</button>
          <button type="button" className="sidebar-link" onClick={() => setMode("tiktokDiscovery")}>TikTok Discovery</button>
        </nav>

        {jobHistory.length > 0 && (
          <div className="sidebar-history">
            <div className="sidebar-history__label">历史任务</div>
            <div className="sidebar-history__list">
              {jobHistory.map((j) => (
                <button
                  key={j.id}
                  type="button"
                  className={`sidebar-history__item${jobData?.job.id === j.id ? " sidebar-history__item--active" : ""}`}
                  onClick={() => void switchToJob(j.id)}
                  title={`${j.keyword} · ${j.stage}`}
                >
                  <span className="sidebar-history__keyword">{j.keyword || "（无关键词）"}</span>
                  <span className="sidebar-history__meta">{stageLabelMap[j.stage] ?? j.stage}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="quota-panel">
          <div className="quota-panel__label">API 额度</div>
          <div className="quota-panel__value">{quotaSummary ? `${quotaSummary.used_units} / ${quotaSummary.daily_limit}` : "-- / --"}</div>
          <div className="quota-panel__progress">
            <div className="quota-panel__progress-bar" style={{ width: `${quotaSummary?.percent_used ?? 0}%` }} />
          </div>
          <div className="quota-panel__meta">
            <span>剩余 {quotaSummary ? quotaSummary.remaining_units : "--"}</span>
            <span>{quotaSummary ? `${quotaSummary.percent_used.toFixed(1)}%` : "--"}</span>
          </div>
          <div className="quota-panel__date">
            {quotaSummary ? `按太平洋时间 ${quotaSummary.usage_date} 统计` : "读取中..."}
          </div>
        </div>
      </aside>

      <div className="dashboard-main">
        <header className="top-bar">
          <button type="button" className="dashboard-action dashboard-action--primary top-bar__home-button" onClick={() => setMode("home")}>
            首页
          </button>
          <div className="top-bar__actions">
            <button type="button" className="dashboard-action" onClick={() => void handleStage("run-shortlist")} disabled={!jobData || loading === "run-shortlist"}>
              {loading === "run-shortlist" ? "生成中..." : "生成入围"}
            </button>
            <button type="button" className="dashboard-action" onClick={() => void handleBatchChannelAnalysis()} disabled={!jobData || loading === "batch-analysis"}>
              {loading === "batch-analysis" ? `分析中 ${batchAnalysisProgress ? `${batchAnalysisProgress.done}/${batchAnalysisProgress.total}` : "..."}` : "批量频道分析"}
            </button>
            <button type="button" className="dashboard-action dashboard-action--primary" onClick={() => void handleExport()} disabled={!jobData || loading === "export"}>
              {loading === "export" ? "导出中..." : "导出 XLSX"}
            </button>
          </div>
        </header>

        <main className="dashboard-content">
          <section className="hero-layout">
            <div className="hero-copy-card">
              <div className="eyebrow-badge">
                <span className="eyebrow-dot" />
                Creator Discovery
              </div>
              <h1>YouTube潜力股挖掘.</h1>
              <p>用关键词快速扫描近期表现强于账号体量的 YouTube 创作者。先完成候选搜索、指标补全和预评分，再决定是否生成入围。</p>
            </div>

            <div className="hero-search-panel">
              <div className="hero-search-panel__glow" />
              <div className="hero-search-panel__content">
                <div className="hero-search-row">
                  <input
                    value={form.keyword}
                    onChange={(event) => setFormField("keyword", event.target.value)}
                    placeholder="输入关键词，直接跑完候选发现、补全指标和预评分..."
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void runDefaultPipeline();
                      }
                    }}
                  />
                  <button type="button" onClick={() => void runDefaultPipeline()} disabled={loading === "search"}>
                    {loading === "search" ? "搜索中..." : "开始搜索"}
                  </button>
                </div>
                <div className="hero-config-grid">
                  <label>
                    <span>回看天数</span>
                    <input type="number" value={form.lookback_days} onChange={(event) => setFormField("lookback_days", Number(event.target.value) || 30)} />
                  </label>
                  <label>
                    <span>最大候选数</span>
                    <input type="number" value={form.max_candidates} onChange={(event) => setFormField("max_candidates", Number(event.target.value) || 50)} />
                  </label>
                  <label>
                    <span>入围数量</span>
                    <input type="number" value={form.shortlist_size} onChange={(event) => setFormField("shortlist_size", Number(event.target.value) || 20)} />
                  </label>
                  <label>
                    <span>最小粉丝数</span>
                    <input type="number" value={form.subscriber_min} onChange={(event) => setFormField("subscriber_min", Number(event.target.value) || 3000)} />
                  </label>
                  <label>
                    <span>最大粉丝数</span>
                    <input type="number" value={form.subscriber_max} onChange={(event) => setFormField("subscriber_max", Number(event.target.value) || 50000)} />
                  </label>
                  <label>
                    <span>最低 Pre Score</span>
                    <input type="number" value={form.minimum_pre_score} onChange={(event) => setFormField("minimum_pre_score", Number(event.target.value) || 55)} />
                  </label>
                </div>
              </div>
            </div>
          </section>

          <section className="stat-grid">
            <div className="stat-panel">
              <div className="stat-label">当前任务</div>
              <div className="stat-value stat-value--truncate">{currentKeyword}</div>
            </div>
            <div className="stat-panel">
              <div className="stat-label">当前阶段</div>
              <div className="stat-value">{currentStage}</div>
            </div>
            <div className="stat-panel">
              <div className="stat-label">结果总数</div>
              <div className="stat-value">{jobData?.results.length ?? 0}</div>
            </div>
            <div className="stat-panel">
              <div className="stat-label">已入围</div>
              <div className="stat-value">{shortlistedCount}</div>
            </div>
            <div className="stat-panel">
              <div className="stat-label">平均 Pre Score</div>
              <div className="stat-value">{averagePreScore?.toFixed(1) ?? "-"}</div>
            </div>
          </section>

          {message ? <div className="success-banner">{message}</div> : null}
          {error ? <div className="error-banner">{error}</div> : null}

          {batchAnalysisResults.length > 0 && (
            <section className="batch-analysis-panel">
              <h2>批量频道分析结果</h2>
              <div className="results-table-wrap">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th>频道</th>
                      <th className="centered">层级</th>
                      <th className="numeric">创作者评分</th>
                      <th className="numeric">长视频强度</th>
                      <th className="numeric">粉丝数</th>
                      <th>合作判断</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batchAnalysisResults.map((item) => {
                      const r = item.result;
                      if (!r) return null;
                      return (
                        <tr key={r.id}>
                          <td>
                            <a href={r.channel_url} target="_blank" rel="noreferrer">{r.channel_title}</a>
                          </td>
                          <td className="centered">
                            <span className="score-pill">{r.creator_tier ?? "-"}</span>
                          </td>
                          <td className="numeric">{r.creator_analysis_score?.toFixed(1) ?? "-"}</td>
                          <td className="numeric">{r.long_video_strength_score?.toFixed(1) ?? "-"}</td>
                          <td className="numeric">{formatCompactNumber(r.subscribers)}</td>
                          <td>{r.collaboration_fit ? collaborationFitLabels[r.collaboration_fit] : "-"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="workspace-grid">
            <section className="workspace-panel workspace-panel--table">
              <div className="workspace-panel__header">
                <div>
                  <h2>候选结果</h2>
                  <p>按体量、表现和机会层级筛选，选择一条结果查看完整指标。</p>
                </div>
              </div>

              <div className="filter-chip-row">
                <label>
                  <span>最小粉丝数</span>
                  <input type="number" value={filterSubscriberMin} onChange={(event) => setFilterSubscriberMin(Number(event.target.value) || 0)} />
                </label>
                <label>
                  <span>最大粉丝数</span>
                  <input type="number" value={filterSubscriberMax} onChange={(event) => setFilterSubscriberMax(Number(event.target.value) || 0)} />
                </label>
                <label>
                  <span>最低 Pre Score</span>
                  <input type="number" value={filterPreScoreMin} onChange={(event) => setFilterPreScoreMin(Number(event.target.value) || 0)} />
                </label>
                <label>
                  <span>机会层级</span>
                  <select value={filterTier} onChange={(event) => setFilterTier(event.target.value as OpportunityTier | "all")}>
                    <option value="all">全部</option>
                    <option value="A">A</option>
                    <option value="B">B</option>
                    <option value="C">C</option>
                    <option value="D">D</option>
                  </select>
                </label>
                <label>
                  <span>状态</span>
                  <select value={filterStatus} onChange={(event) => setFilterStatus(event.target.value as ResultStatus | "all")}>
                    <option value="all">全部</option>
                    <option value="candidate">候选</option>
                    <option value="enriched">已补全</option>
                    <option value="pre_scored">已预评分</option>
                    <option value="shortlisted">已入围</option>
                    <option value="exported">已导出</option>
                    <option value="rejected">已淘汰</option>
                    <option value="failed">失败</option>
                  </select>
                </label>
              </div>

              <div className="results-table-wrap">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th><button className="sort-button" onClick={() => handleSort("title")}>标题{sortIndicator("title")}</button></th>
                      <th><button className="sort-button" onClick={() => handleSort("channel_title")}>频道{sortIndicator("channel_title")}</button></th>
                      <th><span className="table-label">国家</span></th>
                      <th className="numeric"><button className="sort-button" onClick={() => handleSort("subscribers")}>粉丝{sortIndicator("subscribers")}</button></th>
                      <th className="numeric"><button className="sort-button" onClick={() => handleSort("views")}>播放量{sortIndicator("views")}</button></th>
                      <th className="numeric"><button className="sort-button" onClick={() => handleSort("engagement_rate")}>互动率<MetricHelp metric="engagement_rate" />{sortIndicator("engagement_rate")}</button></th>
                      <th className="numeric"><button className="sort-button" onClick={() => handleSort("view_sub_ratio")}>播粉比<MetricHelp metric="view_sub_ratio" />{sortIndicator("view_sub_ratio")}</button></th>
                      <th className="centered"><button className="sort-button sort-button--accent" onClick={() => handleSort("pre_score")}>Pre Score<MetricHelp metric="pre_score" placement="top" />{sortIndicator("pre_score")}</button></th>
                      <th className="centered"><button className="sort-button" onClick={() => handleSort("status")}>状态{sortIndicator("status")}</button></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredResults.map((result) => (
                      <tr key={result.id} onClick={() => setSelectedResult(result)} className={selectedResult?.id === result.id ? "selected" : undefined}>
                        <td>
                          <div className="channel-cell">
                            <ChannelAvatar
                              url={result.channel_avatar_url}
                              label={result.channel_title ?? result.title ?? "?"}
                              size="row"
                            />
                            <div className="channel-cell__content">
                              <div className="channel-cell__title">{result.title ?? "-"}</div>
                            </div>
                          </div>
                        </td>
                        <td>{result.channel_title ?? "-"}</td>
                        <td>{result.channel_country || "无"}</td>
                        <td className="numeric">{formatCompactNumber(result.subscribers)}</td>
                        <td className="numeric">{formatCompactNumber(result.views)}</td>
                        <td className={`numeric ${((result.engagement_rate ?? 0) > 0.05 ? "metric-positive" : "")}`}>{formatPercent(result.engagement_rate)}</td>
                        <td className={`numeric ${((result.view_sub_ratio ?? 0) > 0.15 ? "metric-positive" : "")}`}>{formatPercent(result.view_sub_ratio)}</td>
                        <td className="centered"><span className={`score-pill ${selectedResult?.id === result.id ? "score-pill--selected" : ""}`}>{result.pre_score?.toFixed(0) ?? "-"}</span></td>
                        <td className="centered"><span className={`status-pill status-pill--${result.status}`}>{statusLabelMap[result.status] ?? result.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <aside className="workspace-panel workspace-panel--detail">
              {selectedResult ? (
                <>
                  <div className="detail-cover">
                    <div className="detail-cover__overlay" />
                    <div className="detail-cover__content">
                      <ChannelAvatar
                        url={selectedResult.channel_avatar_url}
                        label={selectedResult.channel_title ?? selectedResult.title ?? "频道头像"}
                        size="detail"
                      />
                      <div>
                        <h3>{selectedResult.channel_title ?? "未命名频道"}</h3>
                        <a href={selectedResult.video_url} target="_blank" rel="noreferrer">{selectedResult.video_url.replace("https://www.", "")}</a>
                      </div>
                    </div>
                  </div>

                  <div className="detail-body">
                    <section className="detail-section">
                      <h4>基础指标</h4>
                      <div className="metric-grid">
                        <div className="metric-card"><span>粉丝数</span><strong>{formatCompactNumber(selectedResult.subscribers)}</strong></div>
                        <div className="metric-card"><span>播放量</span><strong>{formatCompactNumber(selectedResult.views)}</strong></div>
                        <div className="metric-card"><span>点赞数</span><strong>{formatCompactNumber(selectedResult.likes)}</strong></div>
                        <div className="metric-card"><span>评论数</span><strong>{formatCompactNumber(selectedResult.comments)}</strong></div>
                      </div>
                    </section>

                    <section className="detail-section">
                      <h4>表现指标</h4>
                      <div className="detail-list">
                        <div className="detail-list__item"><span>互动率<MetricHelp metric="engagement_rate" /></span><strong className="metric-positive">{formatPercent(selectedResult.engagement_rate)}</strong></div>
                        <div className="detail-list__item"><span>评论率<MetricHelp metric="comment_rate" /></span><strong>{formatPercent(selectedResult.comment_rate)}</strong></div>
                        <div className="detail-list__item"><span>播粉比<MetricHelp metric="view_sub_ratio" /></span><strong className="metric-positive">{formatPercent(selectedResult.view_sub_ratio)}</strong></div>
                        <div className="detail-list__item"><span>相对传播速度<MetricHelp metric="relative_velocity" /></span><strong>{selectedResult.relative_velocity?.toFixed(3) ?? "-"}</strong></div>
                      </div>
                    </section>

                    <section className="detail-section">
                      <h4>状态信息</h4>
                      <div className="detail-list">
                        <div className="detail-list__item"><span>发布时间</span><strong>{selectedResult.published_at ?? "-"}</strong></div>
                        <div className="detail-list__item"><span>发布天数</span><strong>{selectedResult.days_since_publish ?? "-"}</strong></div>
                        <div className="detail-list__item"><span>Pre Score<MetricHelp metric="pre_score" placement="top" /></span><strong>{selectedResult.pre_score?.toFixed(2) ?? "-"}</strong></div>
                        <div className="detail-list__item"><span>机会层级<MetricHelp metric="opportunity_tier" /></span><strong>{selectedResult.opportunity_tier ?? "-"}</strong></div>
                        <div className="detail-list__item"><span>国家</span><strong>{selectedResult.channel_country || "无"}</strong></div>
                        <div className="detail-list__item"><span>状态</span><strong>{statusLabelMap[selectedResult.status] ?? selectedResult.status}</strong></div>
                      </div>
                    </section>
                  </div>
                </>
              ) : (
                <div className="detail-empty">
                  <h3>暂无详情</h3>
                  <p>先运行一次搜索，然后从左侧结果表中选择一条记录。</p>
                </div>
              )}
            </aside>
          </section>
        </main>
      </div>
    </div>
  );
}
