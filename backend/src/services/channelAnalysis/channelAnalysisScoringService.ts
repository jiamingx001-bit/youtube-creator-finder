import type {
  ChannelAnalysisCollaborationFit,
  ChannelAnalysisMetricGroup,
  ChannelAnalysisScoreBreakdown,
  ChannelAnalysisVideoMetric,
  ChannelAnalysisVideoType,
  CreatorAnalysisTier
} from "../../types/channelAnalysis.js";
import type { YouTubeVideoMetric } from "../youtube/youtubeService.js";
import {
  clamp,
  computeCommentRate,
  computeDaysSincePublish,
  computeEngagementRate,
  computeRelativeVelocity,
  computeSubscriberFitScore,
  computeViewSubRatio
} from "../scoring/scoringService.js";

export interface ComputeChannelAnalysisInput {
  videos: YouTubeVideoMetric[];
  subscribers: number;
  lookbackDays: number;
  now?: Date;
}

export interface ChannelAnalysisAggregate {
  videos: ChannelAnalysisVideoMetric[];
  recent_video_count: number;
  total_recent_views: number;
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
  overall_metrics: ChannelAnalysisMetricGroup;
  long_video_metrics: ChannelAnalysisMetricGroup;
  short_video_metrics: ChannelAnalysisMetricGroup;
  long_video_count: number;
  short_video_count: number;
  long_total_views: number;
  short_total_views: number;
  long_view_share: number | null;
  short_view_share: number | null;
  shorts_dependency_score: number;
  long_video_strength_score: number;
  shorts_growth_signal_score: number;
  collaboration_fit: ChannelAnalysisCollaborationFit;
  creator_analysis_score: number;
  creator_tier: CreatorAnalysisTier;
  score_breakdown: ChannelAnalysisScoreBreakdown;
}

function average(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

export function computeVideoPerformanceScore(input: {
  views: number;
  likes: number;
  comments: number;
  subscribers: number;
  published_at: string;
  duration_seconds?: number;
  now?: Date;
}): ChannelAnalysisVideoMetric {
  const duration_seconds = Math.max(0, Math.trunc(input.duration_seconds ?? 0));
  const video_type: ChannelAnalysisVideoType = duration_seconds > 0 && duration_seconds <= 60 ? "short" : "long";
  const days_since_publish = computeDaysSincePublish(input.published_at, input.now);
  const engagement_rate = computeEngagementRate(input.likes, input.comments, input.views);
  const comment_rate = computeCommentRate(input.comments, input.views);
  const view_sub_ratio = computeViewSubRatio(input.views, input.subscribers);
  const relative_velocity = computeRelativeVelocity(input.views, days_since_publish, input.subscribers);
  const view_sub_score = clamp(view_sub_ratio / 0.4, 0, 1);
  const engagement_score = clamp(engagement_rate / 0.05, 0, 1);
  const comment_score = clamp(comment_rate / 0.005, 0, 1);
  const relative_velocity_score = clamp(relative_velocity / 0.02, 0, 1);
  const video_performance_score =
    35 * view_sub_score + 25 * engagement_score + 15 * comment_score + 25 * relative_velocity_score;

  return {
    video_id: "",
    video_url: "",
    title: "",
    published_at: input.published_at,
    duration_seconds,
    video_type,
    views: input.views,
    likes: input.likes,
    comments: input.comments,
    days_since_publish,
    engagement_rate,
    comment_rate,
    view_sub_ratio,
    relative_velocity,
    view_sub_score,
    engagement_score,
    comment_score,
    relative_velocity_score,
    video_performance_score
  };
}

export function computePostingConsistencyScore(recentVideoCount: number): number {
  if (recentVideoCount >= 8) return 1;
  if (recentVideoCount >= 4) return 0.8;
  if (recentVideoCount >= 2) return 0.5;
  if (recentVideoCount === 1) return 0.25;
  return 0;
}

export function computeCreatorTier(score: number): CreatorAnalysisTier {
  if (score >= 85) return "S";
  if (score >= 70) return "A";
  if (score >= 55) return "B";
  if (score >= 40) return "C";
  return "D";
}

function summarizeMetricGroup(videos: ChannelAnalysisVideoMetric[], lookbackDays: number): ChannelAnalysisMetricGroup {
  const views = videos.map((video) => video.views);
  const scores = videos.map((video) => video.video_performance_score);
  const totalViews = views.reduce((sum, value) => sum + value, 0);
  const videoCount = videos.length;
  const overperformingVideoCount = videos.filter(
    (video) => video.view_sub_ratio >= 0.4 || video.video_performance_score >= 70
  ).length;

  return {
    video_count: videoCount,
    total_views: totalViews,
    avg_views: average(views),
    median_views: median(views),
    max_views: views.length ? Math.max(...views) : null,
    avg_likes: average(videos.map((video) => video.likes)),
    avg_comments: average(videos.map((video) => video.comments)),
    avg_engagement_rate: average(videos.map((video) => video.engagement_rate)),
    avg_comment_rate: average(videos.map((video) => video.comment_rate)),
    avg_view_sub_ratio: average(videos.map((video) => video.view_sub_ratio)),
    avg_relative_velocity: average(videos.map((video) => video.relative_velocity)),
    avg_video_performance_score: average(scores),
    top_video_score: scores.length ? Math.max(...scores) : null,
    overperforming_video_count: overperformingVideoCount,
    overperforming_video_ratio: videoCount ? overperformingVideoCount / videoCount : 0,
    posting_frequency_per_week: videoCount / Math.max(lookbackDays, 1) * 7
  };
}

function computeGroupStrength(group: ChannelAnalysisMetricGroup): number {
  const avgScoreNorm = clamp((group.avg_video_performance_score || 0) / 100, 0, 1);
  const topScoreNorm = clamp((group.top_video_score || 0) / 100, 0, 1);
  return 100 * (0.5 * avgScoreNorm + 0.3 * topScoreNorm + 0.2 * clamp(group.overperforming_video_ratio, 0, 1));
}

function computeCollaborationFit(input: {
  longVideoCount: number;
  shortVideoCount: number;
  longVideoStrengthScore: number;
  shortsGrowthSignalScore: number;
  shortsDependencyScore: number;
}): ChannelAnalysisCollaborationFit {
  if (input.longVideoCount === 0 && input.shortVideoCount > 0) return "caution";
  if (input.longVideoStrengthScore >= 70 && input.shortsGrowthSignalScore >= 70) return "mixed";
  if (input.longVideoStrengthScore >= 65) return "long_video_priority";
  if (input.shortsDependencyScore >= 0.65 && input.shortsGrowthSignalScore > input.longVideoStrengthScore) {
    return "shorts_exposure";
  }
  return "caution";
}

export function computeChannelAnalysis(input: ComputeChannelAnalysisInput): ChannelAnalysisAggregate {
  const videos = input.videos.map((video) => ({
    ...computeVideoPerformanceScore({
      views: video.views,
      likes: video.likes,
      comments: video.comments,
      subscribers: input.subscribers,
      published_at: video.published_at,
      duration_seconds: video.duration_seconds,
      now: input.now
    }),
    video_id: video.video_id,
    video_url: `https://www.youtube.com/watch?v=${video.video_id}`,
    title: video.title
  }));

  const overall_metrics = summarizeMetricGroup(videos, input.lookbackDays);
  const long_video_metrics = summarizeMetricGroup(videos.filter((video) => video.video_type === "long"), input.lookbackDays);
  const short_video_metrics = summarizeMetricGroup(videos.filter((video) => video.video_type === "short"), input.lookbackDays);
  const recent_video_count = overall_metrics.video_count;
  const total_recent_views = overall_metrics.total_views;
  const long_video_count = long_video_metrics.video_count;
  const short_video_count = short_video_metrics.video_count;
  const long_total_views = long_video_metrics.total_views;
  const short_total_views = short_video_metrics.total_views;
  const long_view_share = total_recent_views ? long_total_views / total_recent_views : null;
  const short_view_share = total_recent_views ? short_total_views / total_recent_views : null;
  const shorts_dependency_score = short_view_share ?? 0;
  const posting_consistency_score = computePostingConsistencyScore(recent_video_count);
  const subscriber_fit_score = computeSubscriberFitScore(input.subscribers);
  const long_video_strength_score = computeGroupStrength(long_video_metrics);
  const shorts_growth_signal_score = computeGroupStrength(short_video_metrics);
  const overall_consistency_score = 100 * posting_consistency_score;
  const collaboration_fit = computeCollaborationFit({
    longVideoCount: long_video_count,
    shortVideoCount: short_video_count,
    longVideoStrengthScore: long_video_strength_score,
    shortsGrowthSignalScore: shorts_growth_signal_score,
    shortsDependencyScore: shorts_dependency_score
  });
  const score_breakdown: ChannelAnalysisScoreBreakdown = {
    avg_video_performance_score_norm: clamp((overall_metrics.avg_video_performance_score || 0) / 100, 0, 1),
    top_video_score_norm: clamp((overall_metrics.top_video_score || 0) / 100, 0, 1),
    overperforming_video_ratio: overall_metrics.overperforming_video_ratio,
    posting_consistency_score,
    subscriber_fit_score,
    long_video_strength_score,
    shorts_growth_signal_score,
    overall_consistency_score,
    shorts_dependency_score
  };
  const creator_analysis_score =
    0.65 * long_video_strength_score +
    0.2 * overall_consistency_score +
    0.1 * shorts_growth_signal_score +
    0.05 * (100 * subscriber_fit_score);

  return {
    videos,
    recent_video_count,
    long_video_count,
    short_video_count,
    total_recent_views,
    long_total_views,
    short_total_views,
    long_view_share,
    short_view_share,
    shorts_dependency_score,
    long_video_strength_score,
    shorts_growth_signal_score,
    collaboration_fit,
    avg_views: overall_metrics.avg_views,
    median_views: overall_metrics.median_views,
    max_views: overall_metrics.max_views,
    avg_likes: overall_metrics.avg_likes,
    avg_comments: overall_metrics.avg_comments,
    avg_engagement_rate: overall_metrics.avg_engagement_rate,
    avg_comment_rate: overall_metrics.avg_comment_rate,
    avg_view_sub_ratio: overall_metrics.avg_view_sub_ratio,
    avg_relative_velocity: overall_metrics.avg_relative_velocity,
    avg_video_performance_score: overall_metrics.avg_video_performance_score,
    top_video_score: overall_metrics.top_video_score,
    overperforming_video_count: overall_metrics.overperforming_video_count,
    overperforming_video_ratio: overall_metrics.overperforming_video_ratio,
    posting_frequency_per_week: overall_metrics.posting_frequency_per_week,
    overall_metrics,
    long_video_metrics,
    short_video_metrics,
    creator_analysis_score,
    creator_tier: computeCreatorTier(creator_analysis_score),
    score_breakdown
  };
}
