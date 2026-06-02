import { describe, expect, it } from "vitest";
import {
  enrichChannelMetrics,
  enrichVideoMetrics,
  fetchUploadsPlaylistVideos,
  parseIso8601DurationSeconds,
  parseChannelInput,
  resolveChannel,
  searchCandidates,
  type YouTubeFetch
} from "../src/services/youtube/youtubeService.js";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    statusText: ok ? "OK" : "Error",
    json: async () => body
  } as Response;
}

function mockFetch(handler: (url: URL) => unknown): YouTubeFetch {
  return async (input) => {
    const url = input instanceof URL ? input : new URL(String(input));
    return jsonResponse(handler(url));
  };
}

describe("youtubeService", () => {
  it("search.list returns deduped video candidates with rank and page metadata", async () => {
    const fetchImpl = mockFetch((url) => {
      expect(url.pathname).toContain("/search");
      expect(url.searchParams.get("type")).toBe("video");
      expect(url.searchParams.get("publishedAfter")).toBeTruthy();
      return {
        items: [
          {
            id: { kind: "youtube#video", videoId: "v1" },
            snippet: {
              title: "Video 1",
              publishedAt: "2026-04-10T00:00:00.000Z",
              channelId: "c1",
              channelTitle: "Creator 1"
            }
          },
          {
            id: { kind: "youtube#channel", channelId: "not-video" },
            snippet: { title: "Ignore" }
          },
          {
            id: { kind: "youtube#video", videoId: "v1" },
            snippet: { title: "Duplicate" }
          },
          {
            id: { kind: "youtube#video", videoId: "v2" },
            snippet: {
              title: "Video 2",
              publishedAt: "2026-04-11T00:00:00.000Z",
              channelId: "c2",
              channelTitle: "Creator 2"
            }
          }
        ]
      };
    });

    const result = await searchCandidates({
      apiKey: "test",
      keyword: "phone",
      lookbackDays: 30,
      maxCandidates: 10,
      maxPages: 1,
      now: new Date("2026-04-14T00:00:00.000Z"),
      fetchImpl
    });

    const rows = result.candidates;
    expect(rows).toHaveLength(2);
    expect(result.pages_fetched).toBe(1);
    expect(rows[0]).toMatchObject({
      video_id: "v1",
      raw_search_rank: 1,
      search_page: 1,
      search_source: "youtube_api_search"
    });
    expect(rows[1]?.raw_search_rank).toBe(2);
  });

  it("videos.list enriches metrics and tolerates missing statistics", async () => {
    const fetchImpl = mockFetch((url) => {
      expect(url.pathname).toContain("/videos");
      expect(url.searchParams.get("id")).toBe("v1,v2");
      return {
        items: [
          {
            id: "v1",
            snippet: {
              title: "Full title",
              publishedAt: "2026-04-10T00:00:00.000Z",
              channelId: "c1",
              channelTitle: "Creator 1"
            },
            statistics: {
              viewCount: "10000",
              likeCount: "500",
              commentCount: "120"
            },
            contentDetails: { duration: "PT12M34S" }
          },
          {
            id: "v2",
            snippet: {
              title: "Missing stats",
              channelId: "c2",
              channelTitle: "Creator 2"
            }
          }
        ]
      };
    });

    const result = await enrichVideoMetrics("test", ["v1", "v2"], fetchImpl);
    const rows = result.metrics;
    expect(rows[0]).toMatchObject({ video_id: "v1", duration_seconds: 754, views: 10000, likes: 500, comments: 120 });
    expect(rows[1]).toMatchObject({ video_id: "v2", duration_seconds: 0, views: 0, likes: 0, comments: 0 });
    expect(result.requests_made).toBe(1);
  });

  it("parses ISO 8601 YouTube durations into seconds", () => {
    expect(parseIso8601DurationSeconds("PT59S")).toBe(59);
    expect(parseIso8601DurationSeconds("PT1M")).toBe(60);
    expect(parseIso8601DurationSeconds("PT1H2M3S")).toBe(3723);
    expect(parseIso8601DurationSeconds("P1DT2H")).toBe(93600);
  });

  it("channels.list enriches subscriber counts and tolerates hidden subscribers", async () => {
    const fetchImpl = mockFetch((url) => {
      expect(url.pathname).toContain("/channels");
      expect(url.searchParams.get("id")).toBe("c1,c2");
      return {
        items: [
          {
            id: "c1",
            snippet: {
              title: "Creator 1",
              thumbnails: {
                high: { url: "https://example.com/c1-high.jpg" }
              }
            },
            statistics: { subscriberCount: "12345" }
          },
          {
            id: "c2",
            snippet: {
              title: "Creator 2",
              thumbnails: {
                default: { url: "https://example.com/c2-default.jpg" }
              }
            },
            statistics: { hiddenSubscriberCount: true }
          }
        ]
      };
    });

    const result = await enrichChannelMetrics("test", ["c1", "c2"], fetchImpl);
    const rows = result.metrics;
    expect(rows[0]).toMatchObject({
      channel_id: "c1",
      subscribers: 12345,
      channel_avatar_url: "https://example.com/c1-high.jpg",
      channel_country: ""
    });
    expect(rows[1]).toMatchObject({
      channel_id: "c2",
      subscribers: 0,
      channel_avatar_url: "https://example.com/c2-default.jpg",
      channel_country: ""
    });
    expect(result.requests_made).toBe(1);
  });

  it("parses common channel inputs", () => {
    expect(parseChannelInput("UC12345678901234567890")).toEqual({ channelId: "UC12345678901234567890" });
    expect(parseChannelInput("@creator")).toEqual({ handle: "@creator" });
    expect(parseChannelInput("https://www.youtube.com/@creator")).toEqual({ handle: "@creator" });
    expect(parseChannelInput("https://www.youtube.com/channel/UCabc123")).toEqual({ channelId: "UCabc123" });
    expect(parseChannelInput("https://www.youtube.com/user/legacy")).toEqual({ username: "legacy" });
  });

  it("resolves a handle to channel metadata and uploads playlist", async () => {
    const fetchImpl = mockFetch((url) => {
      expect(url.pathname).toContain("/channels");
      expect(url.searchParams.get("forHandle")).toBe("@creator");
      return {
        items: [
          {
            id: "channel-1",
            snippet: {
              title: "Creator One",
              customUrl: "@creator",
              country: "US",
              thumbnails: { high: { url: "https://example.com/avatar.jpg" } }
            },
            statistics: { subscriberCount: "12000", viewCount: "900000", videoCount: "80" },
            contentDetails: { relatedPlaylists: { uploads: "UUchannel-1" } }
          }
        ]
      };
    });

    const result = await resolveChannel("test", "https://www.youtube.com/@creator", fetchImpl);
    expect(result.channel).toMatchObject({
      channel_id: "channel-1",
      channel_title: "Creator One",
      channel_handle: "@creator",
      subscribers: 12000,
      uploads_playlist_id: "UUchannel-1"
    });
  });

  it("fetches uploads playlist videos and stops when older than lookback", async () => {
    const fetchImpl = mockFetch((url) => {
      expect(url.pathname).toContain("/playlistItems");
      return {
        items: [
          {
            snippet: { title: "Recent", resourceId: { videoId: "v1" } },
            contentDetails: { videoId: "v1", videoPublishedAt: "2026-04-20T00:00:00.000Z" }
          },
          {
            snippet: { title: "Old", resourceId: { videoId: "v2" } },
            contentDetails: { videoId: "v2", videoPublishedAt: "2026-03-01T00:00:00.000Z" }
          }
        ]
      };
    });

    const result = await fetchUploadsPlaylistVideos({
      apiKey: "test",
      uploadsPlaylistId: "UUchannel",
      lookbackDays: 30,
      now: new Date("2026-04-28T00:00:00.000Z"),
      fetchImpl
    });

    expect(result.videos).toHaveLength(1);
    expect(result.videos[0]).toMatchObject({ video_id: "v1", title: "Recent" });
  });
});
