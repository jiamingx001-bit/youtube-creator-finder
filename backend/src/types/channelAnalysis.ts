export const channelAnalysisJobStatuses = ["pending", "running", "completed", "failed"] as const;
export type ChannelAnalysisJobStatus = (typeof channelAnalysisJobStatuses)[number];

export const channelAnalysisJobStages = ["created", "resolved", "videos_fetched", "scored", "done", "failed"] as const;
export type ChannelAnalysisJobStage = (typeof channelAnalysisJobStages)[number];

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
  view_sub_score: number;
  engagement_score: number;
  comment_score: number;
  relative_velocity_score: number;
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

export interface ChannelAnalysisScoreBreakdown {
  avg_video_performance_score_norm: number;
  top_video_score_norm: number;
  overperforming_video_ratio: number;
  posting_consistency_score: number;
  subscriber_fit_score: number;
  long_video_strength_score: number;
  shorts_growth_signal_score: number;
  overall_consistency_score: number;
  shorts_dependency_score: number;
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
