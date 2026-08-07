export type JobStage =
  | "created"
  | "search"
  | "enrichment"
  | "pre_score"
  | "shortlist"
  | "export"
  | "done"
  | "failed";

export type ResultStatus =
  | "candidate"
  | "enriched"
  | "pre_scored"
  | "shortlisted"
  | "exported"
  | "rejected"
  | "failed";

export type OpportunityTier = "A" | "B" | "C" | "D";

export interface JobRecord {
  id: string;
  keyword: string;
  lookback_days: number;
  subscriber_min: number;
  subscriber_max: number;
  max_candidates: number;
  shortlist_size: number;
  minimum_pre_score: number;
  status: string;
  stage: JobStage;
  config_json: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatorResult {
  id: string;
  job_id: string;
  keyword: string;
  video_id: string;
  video_url: string;
  title: string | null;
  published_at: string | null;
  raw_search_rank: number | null;
  search_page: number | null;
  search_source: string | null;
  duration_seconds: number | null;
  views: number;
  likes: number;
  comments: number;
  subscribers: number;
  channel_id: string | null;
  channel_title: string | null;
  channel_avatar_url: string | null;
  channel_country: string | null;
  days_since_publish: number | null;
  engagement_rate: number | null;
  comment_rate: number | null;
  view_sub_ratio: number | null;
  relative_velocity: number | null;
  sub_fit_score: number | null;
  view_sub_score: number | null;
  engagement_score: number | null;
  comment_score: number | null;
  relative_velocity_score: number | null;
  pre_score: number | null;
  pre_score_breakdown_json: string | null;
  opportunity_tier: OpportunityTier | null;
  public_email: string | null;
  social_links_json: string | null;
  website_url: string | null;
  contact_status: string | null;
  contactability_score: number | null;
  raw_comet_output: string | null;
  comet_video_summary: string | null;
  comet_comments_summary: string | null;
  minimax_content_type: string | null;
  minimax_content_fit_score: number | null;
  minimax_audience_fit_score: number | null;
  minimax_brand_safety_score: number | null;
  minimax_commercial_intent_score: number | null;
  minimax_reason: string | null;
  minimax_status: string | null;
  minimax_error: string | null;
  final_score: number | null;
  outreach_priority: string | null;
  status: ResultStatus;
  created_at: string;
  updated_at: string;
}

export interface ExportRecord {
  id: string;
  job_id: string;
  format: "csv" | "xlsx";
  file_path: string;
  row_count: number;
  status: "pending" | "completed" | "failed";
  error_message: string | null;
  created_at: string;
}

export interface QuotaSummary {
  usage_date: string;
  daily_limit: number;
  used_units: number;
  remaining_units: number;
  percent_used: number;
}

export interface JobDetailResponse {
  ok: boolean;
  job: JobRecord;
  results: CreatorResult[];
  exports: ExportRecord[];
}

export interface CreateJobInput {
  keyword: string;
  lookback_days: number;
  subscriber_min: number;
  subscriber_max: number;
  max_candidates: number;
  shortlist_size: number;
  minimum_pre_score: number;
}

export type ChannelAnalysisJobStatus = "pending" | "running" | "completed" | "failed";
export type ChannelAnalysisJobStage = "created" | "resolved" | "videos_fetched" | "scored" | "done" | "failed";
export type CreatorAnalysisTier = "S" | "A" | "B" | "C" | "D";
export type ChannelAnalysisVideoType = "long" | "short";
export type ChannelAnalysisCollaborationFit = "long_video_priority" | "shorts_exposure" | "mixed" | "caution";

export interface ChannelAnalysisJobRecord {
  id: string;
  input_url: string;
  resolved_channel_id: string | null;
  channel_title: string | null;
  channel_url: string | null;
  lookback_days: number;
  max_videos: number;
  status: ChannelAnalysisJobStatus;
  stage: ChannelAnalysisJobStage;
  config_json: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelAnalysisVideoMetric {
  video_id: string;
  video_url: string;
  title: string;
  published_at: string;
  duration_seconds: number;
  video_type: ChannelAnalysisVideoType;
  views: number;
  likes: number;
  comments: number;
  days_since_publish: number;
  engagement_rate: number;
  comment_rate: number;
  view_sub_ratio: number;
  relative_velocity: number;
  video_performance_score: number;
}

export interface ChannelAnalysisMetricGroup {
  video_count: number;
  total_views: number;
  avg_views: number | null;
  median_views: number | null;
  max_views: number | null;
  avg_likes: number | null;
  avg_comments: number | null;
  avg_engagement_rate: number | null;
  avg_comment_rate: number | null;
  avg_view_sub_ratio: number | null;
  avg_relative_velocity: number | null;
  avg_video_performance_score: number | null;
  top_video_score: number | null;
  overperforming_video_count: number;
  overperforming_video_ratio: number;
  posting_frequency_per_week: number;
}

export interface ChannelAnalysisResultRecord {
  id: string;
  job_id: string;
  channel_id: string;
  channel_title: string;
  channel_handle: string | null;
  channel_url: string;
  avatar_url: string | null;
  country: string | null;
  subscribers: number;
  total_channel_views: number | null;
  channel_video_count: number | null;
  lookback_days: number;
  recent_video_count: number;
  long_video_count: number;
  short_video_count: number;
  total_recent_views: number;
  long_total_views: number;
  short_total_views: number;
  long_view_share: number | null;
  short_view_share: number | null;
  shorts_dependency_score: number | null;
  long_video_strength_score: number | null;
  shorts_growth_signal_score: number | null;
  collaboration_fit: ChannelAnalysisCollaborationFit | null;
  avg_views: number | null;
  median_views: number | null;
  max_views: number | null;
  avg_likes: number | null;
  avg_comments: number | null;
  avg_engagement_rate: number | null;
  avg_comment_rate: number | null;
  avg_view_sub_ratio: number | null;
  avg_relative_velocity: number | null;
  avg_video_performance_score: number | null;
  top_video_score: number | null;
  overperforming_video_count: number | null;
  overperforming_video_ratio: number | null;
  posting_frequency_per_week: number | null;
  creator_analysis_score: number | null;
  creator_tier: CreatorAnalysisTier | null;
  score_breakdown_json: string | null;
  overall_metrics_json: string | null;
  long_video_metrics_json: string | null;
  short_video_metrics_json: string | null;
  videos_json: string;
  created_at: string;
  updated_at: string;
}

export interface ChannelAnalysisDetailResponse {
  ok: boolean;
  job: ChannelAnalysisJobRecord;
  result: ChannelAnalysisResultRecord | null;
}

export type TikTokTaskKind = "search" | "profile-enrich" | "visual-analyze" | "score";
export type TikTokJobStatus = "queued" | "running" | "succeeded" | "failed";

export interface TikTokAccountSummary {
  handle?: string;
  author?: string;
  uniqueId?: string;
  username?: string;
  homepage?: string;
  profileUrl?: string;
  url?: string;
  country?: string;
  region?: string;
  followers?: number;
  followerCount?: number;
  finalScore?: number;
  score?: number;
  genericDiscoveryScore?: number;
  amateurViralScore?: number;
  professionalCreatorScore?: number;
  targetRelevance?: number;
  qualifies?: boolean;
  creatorType?: string;
  recommendation?: string;
  error?: string;
  accountSummary?: {
    creatorType?: string;
    [key: string]: unknown;
  };
  stats?: {
    followerCount?: number;
  };
  brandSafety?: {
    level?: string;
  };
}

export interface TikTokJobResult {
  outputPath?: string;
  outputFile?: string;
  csvPath?: string;
  accounts?: TikTokAccountSummary[];
  creators?: TikTokAccountSummary[];
  rows?: TikTokAccountSummary[];
  topAccounts?: TikTokAccountSummary[];
  providerSummary?: Array<{
    provider?: string;
    accounts?: TikTokAccountSummary[];
  }>;
  target?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface TikTokJobRecord {
  id: string;
  kind: TikTokTaskKind;
  status: TikTokJobStatus;
  command: string[];
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  returncode: number | null;
  stdout: string;
  stderr: string;
  result: TikTokJobResult | null;
}

export interface TikTokHealth {
  ok: boolean;
  script_root: string;
  scripts: Record<string, boolean>;
  env: {
    TIKHUB_KEY: boolean;
    FOXCODE_API_KEY: boolean;
  };
}
