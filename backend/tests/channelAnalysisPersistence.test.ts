import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { initializeDatabase, openDatabase } from "../src/lib/db.js";
import { nowIso } from "../src/lib/time.js";

describe("channel analysis persistence", () => {
  it("stores one channel analysis result per job and can update it idempotently", () => {
    const db = openDatabase(":memory:");
    try {
      initializeDatabase(db);
      const timestamp = nowIso();
      const jobId = randomUUID();
      db.prepare(
        `INSERT INTO channel_analysis_jobs (
          id, input_url, resolved_channel_id, channel_title, channel_url, lookback_days, max_videos,
          status, stage, config_json, error_message, created_at, updated_at
        ) VALUES (?, 'https://www.youtube.com/@creator', NULL, NULL, NULL, 30, 100, 'pending', 'created', '{}', NULL, ?, ?)`
      ).run(jobId, timestamp, timestamp);

      const insert = db.prepare(
        `INSERT INTO channel_analysis_results (
          id, job_id, channel_id, channel_title, channel_url, subscribers, lookback_days,
          recent_video_count, total_recent_views, creator_analysis_score, creator_tier,
          score_breakdown_json, videos_json, created_at, updated_at
        ) VALUES (?, ?, 'c1', 'Creator', 'https://www.youtube.com/@creator', 10000, 30, ?, ?, ?, ?, '{}', '[]', ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET
          recent_video_count = excluded.recent_video_count,
          total_recent_views = excluded.total_recent_views,
          creator_analysis_score = excluded.creator_analysis_score,
          creator_tier = excluded.creator_tier,
          updated_at = excluded.updated_at`
      );

      insert.run(randomUUID(), jobId, 2, 10000, 70, "A", timestamp, timestamp);
      insert.run(randomUUID(), jobId, 3, 15000, 80, "A", timestamp, timestamp);

      const count = db.prepare("SELECT COUNT(*) AS count FROM channel_analysis_results WHERE job_id = ?").get(jobId) as {
        count: number;
      };
      const row = db.prepare("SELECT recent_video_count, total_recent_views, creator_analysis_score FROM channel_analysis_results WHERE job_id = ?").get(jobId) as {
        recent_video_count: number;
        total_recent_views: number;
        creator_analysis_score: number;
      };

      expect(count.count).toBe(1);
      expect(row).toMatchObject({ recent_video_count: 3, total_recent_views: 15000, creator_analysis_score: 80 });
    } finally {
      db.close();
    }
  });
});
