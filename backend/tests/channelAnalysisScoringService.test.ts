import { describe, expect, it } from "vitest";
import {
  computeChannelAnalysis,
  computeCreatorTier,
  computePostingConsistencyScore,
  computeVideoPerformanceScore
} from "../src/services/channelAnalysis/channelAnalysisScoringService.js";

describe("channel analysis scoring service", () => {
  it("computes video performance score with normalized caps", () => {
    const score = computeVideoPerformanceScore({
      views: 4000,
      likes: 100,
      comments: 50,
      subscribers: 10000,
      duration_seconds: 600,
      published_at: "2026-04-10T00:00:00.000Z",
      now: new Date("2026-04-14T00:00:00.000Z")
    });

    expect(score.video_type).toBe("long");
    expect(score.view_sub_ratio).toBe(0.4);
    expect(score.engagement_rate).toBe(0.05);
    expect(score.comment_rate).toBe(0.0125);
    expect(score.relative_velocity_score).toBe(1);
    expect(score.video_performance_score).toBe(100);
  });

  it("maps posting consistency and creator tiers", () => {
    expect(computePostingConsistencyScore(0)).toBe(0);
    expect(computePostingConsistencyScore(1)).toBe(0.25);
    expect(computePostingConsistencyScore(2)).toBe(0.5);
    expect(computePostingConsistencyScore(4)).toBe(0.8);
    expect(computePostingConsistencyScore(8)).toBe(1);
    expect(computeCreatorTier(85)).toBe("S");
    expect(computeCreatorTier(70)).toBe("A");
    expect(computeCreatorTier(55)).toBe("B");
    expect(computeCreatorTier(40)).toBe("C");
    expect(computeCreatorTier(39.99)).toBe("D");
  });

  it("aggregates recent channel videos into a creator analysis score", () => {
    const result = computeChannelAnalysis({
      subscribers: 10000,
      lookbackDays: 30,
      now: new Date("2026-04-28T00:00:00.000Z"),
      videos: [
        {
          video_id: "v1",
          title: "Strong video",
          published_at: "2026-04-25T00:00:00.000Z",
          views: 10000,
          likes: 400,
          comments: 100,
          duration_seconds: 720,
          channel_id: "c1",
          channel_title: "Creator"
        },
        {
          video_id: "v2",
          title: "Normal video",
          published_at: "2026-04-20T00:00:00.000Z",
          views: 3000,
          likes: 90,
          comments: 20,
          duration_seconds: 45,
          channel_id: "c1",
          channel_title: "Creator"
        }
      ]
    });

    expect(result.recent_video_count).toBe(2);
    expect(result.long_video_count).toBe(1);
    expect(result.short_video_count).toBe(1);
    expect(result.total_recent_views).toBe(13000);
    expect(result.long_total_views).toBe(10000);
    expect(result.overperforming_video_count).toBeGreaterThan(0);
    expect(result.creator_analysis_score).toBeGreaterThan(50);
  });

  it("keeps shorts spikes from overrating long-video collaboration fit", () => {
    const result = computeChannelAnalysis({
      subscribers: 10000,
      lookbackDays: 30,
      now: new Date("2026-04-28T00:00:00.000Z"),
      videos: [
        {
          video_id: "long-weak",
          title: "Weak long video",
          published_at: "2026-04-25T00:00:00.000Z",
          duration_seconds: 900,
          views: 100,
          likes: 1,
          comments: 0,
          channel_id: "c1",
          channel_title: "Creator"
        },
        {
          video_id: "short-spike",
          title: "Huge short",
          published_at: "2026-04-26T00:00:00.000Z",
          duration_seconds: 30,
          views: 500000,
          likes: 20000,
          comments: 1000,
          channel_id: "c1",
          channel_title: "Creator"
        }
      ]
    });

    expect(result.short_view_share).toBeGreaterThan(0.99);
    expect(result.shorts_growth_signal_score).toBeGreaterThan(90);
    expect(result.long_video_strength_score).toBeLessThan(30);
    expect(result.creator_analysis_score).toBeLessThan(45);
    expect(result.collaboration_fit).toBe("shorts_exposure");
  });
});
