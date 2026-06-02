import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { env } from "../config/env.js";
import type { SqliteDatabase } from "../lib/db.js";
import { stringifyJson } from "../lib/json.js";
import { nowIso } from "../lib/time.js";
import { createChannelAnalysisJobSchema } from "../schemas/channelAnalysisSchemas.js";
import type { ChannelAnalysisJobRecord, ChannelAnalysisResultRecord } from "../types/channelAnalysis.js";
import type { RouteResult } from "./jobs.js";
import {
  enrichVideoMetrics,
  fetchUploadsPlaylistVideos,
  resolveChannel,
  YouTubeApiError,
  type YouTubeResolvedChannel
} from "../services/youtube/youtubeService.js";
import { recordQuotaUsage } from "../services/youtube/quotaService.js";
import { computeChannelAnalysis } from "../services/channelAnalysis/channelAnalysisScoringService.js";

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new SyntaxError("Invalid JSON in request body"), { isBadRequest: true });
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function methodNotAllowed(res: ServerResponse): RouteResult {
  sendJson(res, 405, { ok: false, error: "Method not allowed" });
  return { handled: true };
}

function notFound(res: ServerResponse, message = "Not found"): RouteResult {
  sendJson(res, 404, { ok: false, error: message });
  return { handled: true };
}

function runInTransaction<T>(db: SqliteDatabase, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function structuredError(error: unknown): Record<string, unknown> {
  if (error instanceof YouTubeApiError) {
    return {
      type: "youtube_api_error",
      message: error.message,
      status_code: error.statusCode,
      api_status: error.apiStatus
    };
  }
  return {
    type: "internal_error",
    message: error instanceof Error ? error.message : "Unknown error"
  };
}

function getJob(db: SqliteDatabase, jobId: string): ChannelAnalysisJobRecord | null {
  return (
    (db.prepare("SELECT * FROM channel_analysis_jobs WHERE id = ?").get(jobId) as ChannelAnalysisJobRecord | undefined) ||
    null
  );
}

function getResult(db: SqliteDatabase, jobId: string): ChannelAnalysisResultRecord | null {
  return (
    (db.prepare("SELECT * FROM channel_analysis_results WHERE job_id = ?").get(jobId) as
      | ChannelAnalysisResultRecord
      | undefined) || null
  );
}

function insertJob(db: SqliteDatabase, job: ChannelAnalysisJobRecord): void {
  db.prepare(
    `INSERT INTO channel_analysis_jobs (
      id, input_url, resolved_channel_id, channel_title, channel_url, lookback_days,
      max_videos, status, stage, config_json, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    job.id,
    job.input_url,
    job.resolved_channel_id,
    job.channel_title,
    job.channel_url,
    job.lookback_days,
    job.max_videos,
    job.status,
    job.stage,
    job.config_json,
    job.error_message,
    job.created_at,
    job.updated_at
  );
}

function updateJob(
  db: SqliteDatabase,
  jobId: string,
  values: Partial<Pick<ChannelAnalysisJobRecord, "stage" | "status" | "error_message" | "resolved_channel_id" | "channel_title" | "channel_url">>
): void {
  const current = getJob(db, jobId);
  if (!current) return;
  db.prepare(
    `UPDATE channel_analysis_jobs SET
      stage = ?,
      status = ?,
      error_message = ?,
      resolved_channel_id = ?,
      channel_title = ?,
      channel_url = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    values.stage ?? current.stage,
    values.status ?? current.status,
    values.error_message ?? current.error_message,
    values.resolved_channel_id ?? current.resolved_channel_id,
    values.channel_title ?? current.channel_title,
    values.channel_url ?? current.channel_url,
    nowIso(),
    jobId
  );
}

async function resolveAndStoreChannel(
  db: SqliteDatabase,
  job: ChannelAnalysisJobRecord
): Promise<YouTubeResolvedChannel> {
  if (!env.YOUTUBE_API_KEY) throw new Error("Missing YOUTUBE_API_KEY");
  const result = await resolveChannel(env.YOUTUBE_API_KEY, job.input_url);
  runInTransaction(db, () => {
    recordQuotaUsage(db, {
      jobId: null,
      actionType: "channels.list",
      units: result.requests_made,
      detail: { module: "channel_analysis", channel_id: result.channel.channel_id }
    });
    updateJob(db, job.id, {
      stage: "resolved",
      status: "running",
      resolved_channel_id: result.channel.channel_id,
      channel_title: result.channel.channel_title,
      channel_url: result.channel.channel_url,
      error_message: null
    });
  });
  return result.channel;
}

async function runChannelAnalysis(db: SqliteDatabase, job: ChannelAnalysisJobRecord): Promise<ChannelAnalysisResultRecord> {
  if (!env.YOUTUBE_API_KEY) throw new Error("Missing YOUTUBE_API_KEY");
  updateJob(db, job.id, { status: "running", error_message: null });
  const channel = await resolveAndStoreChannel(db, job);
  const playlistVideos = await fetchUploadsPlaylistVideos({
    apiKey: env.YOUTUBE_API_KEY,
    uploadsPlaylistId: channel.uploads_playlist_id,
    lookbackDays: job.lookback_days,
    maxVideos: job.max_videos
  });
  const videoIds = playlistVideos.videos.map((video) => video.video_id);
  const videoMetrics = await enrichVideoMetrics(env.YOUTUBE_API_KEY, videoIds);
  const aggregate = computeChannelAnalysis({
    videos: videoMetrics.metrics,
    subscribers: channel.subscribers,
    lookbackDays: job.lookback_days
  });
  const timestamp = nowIso();
  const record: ChannelAnalysisResultRecord = {
    id: randomUUID(),
    job_id: job.id,
    channel_id: channel.channel_id,
    channel_title: channel.channel_title,
    channel_handle: channel.channel_handle || null,
    channel_url: channel.channel_url,
    avatar_url: channel.avatar_url || null,
    country: channel.country || null,
    subscribers: channel.subscribers,
    total_channel_views: channel.total_channel_views,
    channel_video_count: channel.channel_video_count,
    lookback_days: job.lookback_days,
    recent_video_count: aggregate.recent_video_count,
    long_video_count: aggregate.long_video_count,
    short_video_count: aggregate.short_video_count,
    total_recent_views: aggregate.total_recent_views,
    long_total_views: aggregate.long_total_views,
    short_total_views: aggregate.short_total_views,
    long_view_share: aggregate.long_view_share,
    short_view_share: aggregate.short_view_share,
    shorts_dependency_score: aggregate.shorts_dependency_score,
    long_video_strength_score: aggregate.long_video_strength_score,
    shorts_growth_signal_score: aggregate.shorts_growth_signal_score,
    collaboration_fit: aggregate.collaboration_fit,
    avg_views: aggregate.avg_views,
    median_views: aggregate.median_views,
    max_views: aggregate.max_views,
    avg_likes: aggregate.avg_likes,
    avg_comments: aggregate.avg_comments,
    avg_engagement_rate: aggregate.avg_engagement_rate,
    avg_comment_rate: aggregate.avg_comment_rate,
    avg_view_sub_ratio: aggregate.avg_view_sub_ratio,
    avg_relative_velocity: aggregate.avg_relative_velocity,
    avg_video_performance_score: aggregate.avg_video_performance_score,
    top_video_score: aggregate.top_video_score,
    overperforming_video_count: aggregate.overperforming_video_count,
    overperforming_video_ratio: aggregate.overperforming_video_ratio,
    posting_frequency_per_week: aggregate.posting_frequency_per_week,
    creator_analysis_score: aggregate.creator_analysis_score,
    creator_tier: aggregate.creator_tier,
    score_breakdown_json: stringifyJson(aggregate.score_breakdown),
    overall_metrics_json: stringifyJson(aggregate.overall_metrics),
    long_video_metrics_json: stringifyJson(aggregate.long_video_metrics),
    short_video_metrics_json: stringifyJson(aggregate.short_video_metrics),
    videos_json: stringifyJson(aggregate.videos),
    created_at: timestamp,
    updated_at: timestamp
  };

  runInTransaction(db, () => {
    recordQuotaUsage(db, {
      jobId: null,
      actionType: "playlistItems.list",
      units: playlistVideos.requests_made,
      detail: { module: "channel_analysis", channel_id: channel.channel_id }
    });
    recordQuotaUsage(db, {
      jobId: null,
      actionType: "videos.list",
      units: videoMetrics.requests_made,
      detail: { module: "channel_analysis", video_count: videoMetrics.metrics.length }
    });
    db.prepare(
      `INSERT INTO channel_analysis_results (
        id, job_id, channel_id, channel_title, channel_handle, channel_url, avatar_url, country,
        subscribers, total_channel_views, channel_video_count, lookback_days, recent_video_count,
        long_video_count, short_video_count, total_recent_views, long_total_views, short_total_views,
        long_view_share, short_view_share, shorts_dependency_score, long_video_strength_score,
        shorts_growth_signal_score, collaboration_fit, avg_views, median_views, max_views, avg_likes, avg_comments,
        avg_engagement_rate, avg_comment_rate, avg_view_sub_ratio, avg_relative_velocity,
        avg_video_performance_score, top_video_score, overperforming_video_count,
        overperforming_video_ratio, posting_frequency_per_week, creator_analysis_score,
        creator_tier, score_breakdown_json, overall_metrics_json, long_video_metrics_json,
        short_video_metrics_json, videos_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        channel_id = excluded.channel_id,
        channel_title = excluded.channel_title,
        channel_handle = excluded.channel_handle,
        channel_url = excluded.channel_url,
        avatar_url = excluded.avatar_url,
        country = excluded.country,
        subscribers = excluded.subscribers,
        total_channel_views = excluded.total_channel_views,
        channel_video_count = excluded.channel_video_count,
        lookback_days = excluded.lookback_days,
        recent_video_count = excluded.recent_video_count,
        long_video_count = excluded.long_video_count,
        short_video_count = excluded.short_video_count,
        total_recent_views = excluded.total_recent_views,
        long_total_views = excluded.long_total_views,
        short_total_views = excluded.short_total_views,
        long_view_share = excluded.long_view_share,
        short_view_share = excluded.short_view_share,
        shorts_dependency_score = excluded.shorts_dependency_score,
        long_video_strength_score = excluded.long_video_strength_score,
        shorts_growth_signal_score = excluded.shorts_growth_signal_score,
        collaboration_fit = excluded.collaboration_fit,
        avg_views = excluded.avg_views,
        median_views = excluded.median_views,
        max_views = excluded.max_views,
        avg_likes = excluded.avg_likes,
        avg_comments = excluded.avg_comments,
        avg_engagement_rate = excluded.avg_engagement_rate,
        avg_comment_rate = excluded.avg_comment_rate,
        avg_view_sub_ratio = excluded.avg_view_sub_ratio,
        avg_relative_velocity = excluded.avg_relative_velocity,
        avg_video_performance_score = excluded.avg_video_performance_score,
        top_video_score = excluded.top_video_score,
        overperforming_video_count = excluded.overperforming_video_count,
        overperforming_video_ratio = excluded.overperforming_video_ratio,
        posting_frequency_per_week = excluded.posting_frequency_per_week,
        creator_analysis_score = excluded.creator_analysis_score,
        creator_tier = excluded.creator_tier,
        score_breakdown_json = excluded.score_breakdown_json,
        overall_metrics_json = excluded.overall_metrics_json,
        long_video_metrics_json = excluded.long_video_metrics_json,
        short_video_metrics_json = excluded.short_video_metrics_json,
        videos_json = excluded.videos_json,
        updated_at = excluded.updated_at`
    ).run(
      record.id,
      record.job_id,
      record.channel_id,
      record.channel_title,
      record.channel_handle,
      record.channel_url,
      record.avatar_url,
      record.country,
      record.subscribers,
      record.total_channel_views,
      record.channel_video_count,
      record.lookback_days,
      record.recent_video_count,
      record.long_video_count,
      record.short_video_count,
      record.total_recent_views,
      record.long_total_views,
      record.short_total_views,
      record.long_view_share,
      record.short_view_share,
      record.shorts_dependency_score,
      record.long_video_strength_score,
      record.shorts_growth_signal_score,
      record.collaboration_fit,
      record.avg_views,
      record.median_views,
      record.max_views,
      record.avg_likes,
      record.avg_comments,
      record.avg_engagement_rate,
      record.avg_comment_rate,
      record.avg_view_sub_ratio,
      record.avg_relative_velocity,
      record.avg_video_performance_score,
      record.top_video_score,
      record.overperforming_video_count,
      record.overperforming_video_ratio,
      record.posting_frequency_per_week,
      record.creator_analysis_score,
      record.creator_tier,
      record.score_breakdown_json,
      record.overall_metrics_json,
      record.long_video_metrics_json,
      record.short_video_metrics_json,
      record.videos_json,
      record.created_at,
      record.updated_at
    );
    updateJob(db, job.id, {
      stage: "done",
      status: "completed",
      resolved_channel_id: channel.channel_id,
      channel_title: channel.channel_title,
      channel_url: channel.channel_url,
      error_message: null
    });
  });

  return getResult(db, job.id) || record;
}

export async function handleChannelAnalysisRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  db: SqliteDatabase
): Promise<RouteResult> {
  if (pathname === "/api/channel-analysis/jobs") {
    if (req.method !== "POST") return methodNotAllowed(res);
    let body: unknown;
    try {
      body = await readJson(req);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid JSON in request body" });
      return { handled: true };
    }
    let config: ReturnType<typeof createChannelAnalysisJobSchema.parse>;
    try {
      config = createChannelAnalysisJobSchema.parse(body);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid request parameters" });
      return { handled: true };
    }
    const timestamp = nowIso();
    const job: ChannelAnalysisJobRecord = {
      id: randomUUID(),
      input_url: config.channel_url,
      resolved_channel_id: null,
      channel_title: null,
      channel_url: null,
      lookback_days: config.lookback_days,
      max_videos: config.max_videos,
      status: "pending",
      stage: "created",
      config_json: stringifyJson(config),
      error_message: null,
      created_at: timestamp,
      updated_at: timestamp
    };
    insertJob(db, job);
    sendJson(res, 201, { ok: true, job });
    return { handled: true };
  }

  const match = pathname.match(/^\/api\/channel-analysis\/jobs\/([^/]+)(?:\/([^/]+))?$/);
  if (!match) return { handled: false };

  const [, jobId, action] = match;
  const job = getJob(db, jobId);
  if (!job) return notFound(res, "Channel analysis job not found");

  if (!action) {
    if (req.method !== "GET") return methodNotAllowed(res);
    sendJson(res, 200, { ok: true, job, result: getResult(db, jobId) });
    return { handled: true };
  }

  if (req.method !== "POST") return methodNotAllowed(res);

  try {
    if (action === "run") {
      const result = await runChannelAnalysis(db, job);
      const updatedJob = getJob(db, jobId);
      sendJson(res, 200, { ok: true, job_id: jobId, action, job: updatedJob, result });
      return { handled: true };
    }
  } catch (error) {
    const errorPayload = structuredError(error);
    updateJob(db, jobId, {
      stage: "failed",
      status: "failed",
      error_message: String(errorPayload.message || "Unknown error")
    });
    sendJson(res, error instanceof YouTubeApiError ? 502 : 500, { ok: false, job_id: jobId, action, error: errorPayload });
    return { handled: true };
  }

  return { handled: false };
}
