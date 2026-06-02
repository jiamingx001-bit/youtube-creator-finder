export interface YouTubeFetch {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

export interface SearchCandidatesInput {
  apiKey: string;
  keyword: string;
  lookbackDays: number;
  maxCandidates?: number;
  maxPages?: number;
  now?: Date;
  fetchImpl?: YouTubeFetch;
}

export interface SearchCandidatesResult {
  candidates: YouTubeSearchCandidate[];
  pages_fetched: number;
}

export interface YouTubeSearchCandidate {
  video_id: string;
  video_url: string;
  title: string;
  published_at: string;
  raw_search_rank: number;
  search_page: number;
  search_source: "youtube_api_search";
  channel_id: string;
  channel_title: string;
}

export interface YouTubeVideoMetric {
  video_id: string;
  title: string;
  published_at: string;
  duration_seconds: number;
  views: number;
  likes: number;
  comments: number;
  channel_id: string;
  channel_title: string;
}

export interface YouTubeChannelMetric {
  channel_id: string;
  channel_title: string;
  subscribers: number;
  channel_avatar_url: string;
  channel_country: string;
}

export interface EnrichVideoMetricsResult {
  metrics: YouTubeVideoMetric[];
  requests_made: number;
}

export interface EnrichChannelMetricsResult {
  metrics: YouTubeChannelMetric[];
  requests_made: number;
}

export interface YouTubeResolvedChannel {
  channel_id: string;
  channel_title: string;
  channel_handle: string;
  channel_url: string;
  avatar_url: string;
  country: string;
  subscribers: number;
  total_channel_views: number;
  channel_video_count: number;
  uploads_playlist_id: string;
}

export interface YouTubePlaylistVideo {
  video_id: string;
  title: string;
  published_at: string;
}

export interface ResolveChannelResult {
  channel: YouTubeResolvedChannel;
  requests_made: number;
}

export interface FetchUploadsPlaylistVideosResult {
  videos: YouTubePlaylistVideo[];
  requests_made: number;
}

interface YouTubeApiErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

export class YouTubeApiError extends Error {
  readonly statusCode: number;
  readonly apiStatus?: string;

  constructor(message: string, statusCode: number, apiStatus?: string) {
    super(message);
    this.name = "YouTubeApiError";
    this.statusCode = statusCode;
    this.apiStatus = apiStatus;
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function toInt(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function parseIso8601DurationSeconds(duration: string | undefined): number {
  if (!duration) return 0;
  const match = duration.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match) return 0;
  const [, days, hours, minutes, seconds] = match;
  return (
    toInt(days) * 86_400 +
    toInt(hours) * 3_600 +
    toInt(minutes) * 60 +
    toInt(seconds)
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function normalizeHandle(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("@")) return trimmed;
  return `@${trimmed}`;
}

export function parseChannelInput(input: string): {
  channelId?: string;
  handle?: string;
  username?: string;
  query?: string;
} {
  const trimmed = input.trim();
  if (/^UC[a-zA-Z0-9_-]{20,}$/.test(trimmed)) return { channelId: trimmed };
  if (/^@[\w.-]+$/.test(trimmed)) return { handle: trimmed };

  try {
    const url = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    const parts = url.pathname.split("/").filter(Boolean);
    const first = parts[0] || "";
    const second = parts[1] || "";
    if (first === "channel" && second) return { channelId: second };
    if (first.startsWith("@")) return { handle: first };
    if (first === "user" && second) return { username: second };
    if (first === "c" && second) return { query: second };
    if (first) return { query: first };
  } catch {
    // Fall back to a channel search query below.
  }

  return { query: trimmed.replace(/^@/, "") };
}

function publishedAfterForLookback(lookbackDays: number, now = new Date()): string {
  const days = Math.max(1, Math.trunc(lookbackDays));
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

async function parseApiError(response: Response): Promise<YouTubeApiError> {
  let body: YouTubeApiErrorBody = {};
  try {
    body = (await response.json()) as YouTubeApiErrorBody;
  } catch {
    // Keep default body when YouTube returns non-JSON errors.
  }
  const message = body.error?.message || response.statusText || "YouTube API request failed";
  return new YouTubeApiError(message, response.status, body.error?.status);
}

async function youtubeGet<T>(
  path: string,
  params: Record<string, string | number | undefined>,
  apiKey: string,
  fetchImpl: YouTubeFetch = fetch
): Promise<T> {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  url.searchParams.set("key", apiKey);

  const response = await fetchImpl(url);
  if (!response.ok) throw await parseApiError(response);
  return (await response.json()) as T;
}

function mapResolvedChannel(item: {
  id?: string;
  snippet?: {
    title?: string;
    customUrl?: string;
    country?: string;
    thumbnails?: {
      default?: { url?: string };
      medium?: { url?: string };
      high?: { url?: string };
    };
  };
  statistics?: {
    subscriberCount?: string;
    hiddenSubscriberCount?: boolean;
    viewCount?: string;
    videoCount?: string;
  };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
}): YouTubeResolvedChannel | null {
  const channelId = item.id || "";
  const uploadsPlaylistId = item.contentDetails?.relatedPlaylists?.uploads || "";
  if (!channelId || !uploadsPlaylistId) return null;
  const thumbnails = item.snippet?.thumbnails;
  const handle = item.snippet?.customUrl || "";
  return {
    channel_id: channelId,
    channel_title: item.snippet?.title || "",
    channel_handle: handle,
    channel_url: handle ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/channel/${channelId}`,
    avatar_url: thumbnails?.high?.url || thumbnails?.medium?.url || thumbnails?.default?.url || "",
    country: item.snippet?.country || "",
    subscribers: item.statistics?.hiddenSubscriberCount ? 0 : toInt(item.statistics?.subscriberCount),
    total_channel_views: toInt(item.statistics?.viewCount),
    channel_video_count: toInt(item.statistics?.videoCount),
    uploads_playlist_id: uploadsPlaylistId
  };
}

async function getChannelByParams(
  apiKey: string,
  params: Record<string, string>,
  fetchImpl: YouTubeFetch
): Promise<ResolveChannelResult | null> {
  const data = await youtubeGet<{
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        country?: string;
        thumbnails?: {
          default?: { url?: string };
          medium?: { url?: string };
          high?: { url?: string };
        };
      };
      statistics?: {
        subscriberCount?: string;
        hiddenSubscriberCount?: boolean;
        viewCount?: string;
        videoCount?: string;
      };
      contentDetails?: { relatedPlaylists?: { uploads?: string } };
    }>;
  }>(
    "channels",
    {
      part: "snippet,statistics,contentDetails",
      ...params
    },
    apiKey,
    fetchImpl
  );
  const channel = (data.items || []).map(mapResolvedChannel).find(Boolean);
  return channel ? { channel, requests_made: 1 } : null;
}

export async function resolveChannel(
  apiKey: string,
  input: string,
  fetchImpl: YouTubeFetch = fetch
): Promise<ResolveChannelResult> {
  const parsed = parseChannelInput(input);
  let requestsMade = 0;

  if (parsed.channelId) {
    const result = await getChannelByParams(apiKey, { id: parsed.channelId }, fetchImpl);
    requestsMade += result?.requests_made || 1;
    if (result) return { channel: result.channel, requests_made: requestsMade };
  }

  if (parsed.handle) {
    const result = await getChannelByParams(apiKey, { forHandle: normalizeHandle(parsed.handle) }, fetchImpl);
    requestsMade += result?.requests_made || 1;
    if (result) return { channel: result.channel, requests_made: requestsMade };
  }

  if (parsed.username) {
    const result = await getChannelByParams(apiKey, { forUsername: parsed.username }, fetchImpl);
    requestsMade += result?.requests_made || 1;
    if (result) return { channel: result.channel, requests_made: requestsMade };
  }

  const query = parsed.query || parsed.handle?.replace(/^@/, "") || input;
  const search = await youtubeGet<{
    items?: Array<{ id?: { channelId?: string } }>;
  }>(
    "search",
    {
      part: "snippet",
      q: query,
      type: "channel",
      maxResults: 1
    },
    apiKey,
    fetchImpl
  );
  requestsMade += 100;
  const channelId = search.items?.[0]?.id?.channelId || "";
  if (channelId) {
    const result = await getChannelByParams(apiKey, { id: channelId }, fetchImpl);
    requestsMade += result?.requests_made || 1;
    if (result) return { channel: result.channel, requests_made: requestsMade };
  }

  throw new YouTubeApiError("Unable to resolve YouTube channel", 404, "CHANNEL_NOT_FOUND");
}

export async function fetchUploadsPlaylistVideos(input: {
  apiKey: string;
  uploadsPlaylistId: string;
  lookbackDays: number;
  maxVideos?: number;
  now?: Date;
  fetchImpl?: YouTubeFetch;
}): Promise<FetchUploadsPlaylistVideosResult> {
  const fetchImpl = input.fetchImpl || fetch;
  const maxVideos = Math.max(1, input.maxVideos ?? 100);
  const cutoff = new Date((input.now || new Date()).getTime() - Math.max(1, input.lookbackDays) * 86_400_000);
  const videos: YouTubePlaylistVideo[] = [];
  let nextPageToken = "";
  let requestsMade = 0;

  while (videos.length < maxVideos) {
    const data = await youtubeGet<{
      nextPageToken?: string;
      items?: Array<{
        snippet?: {
          title?: string;
          publishedAt?: string;
          resourceId?: { videoId?: string };
        };
        contentDetails?: {
          videoId?: string;
          videoPublishedAt?: string;
        };
      }>;
    }>(
      "playlistItems",
      {
        part: "snippet,contentDetails",
        playlistId: input.uploadsPlaylistId,
        maxResults: Math.min(50, maxVideos - videos.length),
        pageToken: nextPageToken
      },
      input.apiKey,
      fetchImpl
    );
    requestsMade += 1;

    let reachedOlderThanCutoff = false;
    for (const item of data.items || []) {
      const videoId = item.contentDetails?.videoId || item.snippet?.resourceId?.videoId || "";
      const publishedAt = item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || "";
      if (!videoId || !publishedAt) continue;
      if (new Date(publishedAt) < cutoff) {
        reachedOlderThanCutoff = true;
        continue;
      }
      videos.push({
        video_id: videoId,
        title: item.snippet?.title || "",
        published_at: publishedAt
      });
      if (videos.length >= maxVideos) break;
    }

    nextPageToken = data.nextPageToken || "";
    if (!nextPageToken || reachedOlderThanCutoff || videos.length >= maxVideos) break;
  }

  return { videos, requests_made: requestsMade };
}

export async function searchCandidates(input: SearchCandidatesInput): Promise<SearchCandidatesResult> {
  const fetchImpl = input.fetchImpl || fetch;
  const maxCandidates = Math.max(1, input.maxCandidates ?? 200);
  const maxPages = Math.max(1, input.maxPages ?? Math.ceil(maxCandidates / 50));
  const publishedAfter = publishedAfterForLookback(input.lookbackDays, input.now);
  const candidates: YouTubeSearchCandidate[] = [];
  const seen = new Set<string>();
  let nextPageToken = "";
  let rawRank = 0;
  let pagesFetched = 0;

  for (let page = 1; page <= maxPages && candidates.length < maxCandidates; page += 1) {
    const data = await youtubeGet<{
      nextPageToken?: string;
      items?: Array<{
        id?: { kind?: string; videoId?: string };
        snippet?: {
          title?: string;
          publishedAt?: string;
          channelId?: string;
          channelTitle?: string;
        };
      }>;
    }>(
      "search",
      {
        part: "snippet",
        q: input.keyword,
        type: "video",
        order: "relevance",
        maxResults: Math.min(50, maxCandidates - candidates.length),
        publishedAfter,
        pageToken: nextPageToken
      },
      input.apiKey,
      fetchImpl
    );
    pagesFetched += 1;

    for (const item of data.items || []) {
      const videoId = item.id?.videoId || "";
      if (!videoId || item.id?.kind !== "youtube#video" || seen.has(videoId)) continue;
      seen.add(videoId);
      rawRank += 1;
      const snippet = item.snippet || {};
      candidates.push({
        video_id: videoId,
        video_url: `https://www.youtube.com/watch?v=${videoId}`,
        title: snippet.title || "",
        published_at: snippet.publishedAt || "",
        raw_search_rank: rawRank,
        search_page: page,
        search_source: "youtube_api_search",
        channel_id: snippet.channelId || "",
        channel_title: snippet.channelTitle || ""
      });
      if (candidates.length >= maxCandidates) break;
    }

    nextPageToken = data.nextPageToken || "";
    if (!nextPageToken) break;
  }

  return { candidates, pages_fetched: pagesFetched };
}

export async function enrichVideoMetrics(
  apiKey: string,
  videoIds: string[],
  fetchImpl: YouTubeFetch = fetch
): Promise<EnrichVideoMetricsResult> {
  const out: YouTubeVideoMetric[] = [];
  let requestsMade = 0;
  for (const ids of chunk(unique(videoIds), 50)) {
    if (!ids.length) continue;
    const data = await youtubeGet<{
      items?: Array<{
        id?: string;
        snippet?: {
          title?: string;
          publishedAt?: string;
          channelId?: string;
          channelTitle?: string;
        };
        statistics?: {
          viewCount?: string;
          likeCount?: string;
          commentCount?: string;
        };
        contentDetails?: {
          duration?: string;
        };
      }>;
    }>(
      "videos",
      {
        part: "snippet,statistics,contentDetails",
        id: ids.join(","),
        maxResults: 50
      },
      apiKey,
      fetchImpl
    );
    requestsMade += 1;

    for (const item of data.items || []) {
      const videoId = item.id || "";
      if (!videoId) continue;
      const snippet = item.snippet || {};
      const stats = item.statistics || {};
      out.push({
        video_id: videoId,
        title: snippet.title || "",
        published_at: snippet.publishedAt || "",
        duration_seconds: parseIso8601DurationSeconds(item.contentDetails?.duration),
        views: toInt(stats.viewCount),
        likes: toInt(stats.likeCount),
        comments: toInt(stats.commentCount),
        channel_id: snippet.channelId || "",
        channel_title: snippet.channelTitle || ""
      });
    }
  }
  return { metrics: out, requests_made: requestsMade };
}

export async function enrichChannelMetrics(
  apiKey: string,
  channelIds: string[],
  fetchImpl: YouTubeFetch = fetch
): Promise<EnrichChannelMetricsResult> {
  const out: YouTubeChannelMetric[] = [];
  let requestsMade = 0;
  for (const ids of chunk(unique(channelIds), 50)) {
    if (!ids.length) continue;
    const data = await youtubeGet<{
        items?: Array<{
          id?: string;
          snippet?: {
            title?: string;
            country?: string;
            thumbnails?: {
              default?: { url?: string };
              medium?: { url?: string };
              high?: { url?: string };
            };
          };
          statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean };
        }>;
    }>(
      "channels",
      {
        part: "snippet,statistics",
        id: ids.join(","),
        maxResults: 50
      },
      apiKey,
      fetchImpl
    );
    requestsMade += 1;

    for (const item of data.items || []) {
      const channelId = item.id || "";
      if (!channelId) continue;
      const thumbnails = item.snippet?.thumbnails;
      out.push({
        channel_id: channelId,
        channel_title: item.snippet?.title || "",
        subscribers: item.statistics?.hiddenSubscriberCount ? 0 : toInt(item.statistics?.subscriberCount),
        channel_avatar_url: thumbnails?.high?.url || thumbnails?.medium?.url || thumbnails?.default?.url || "",
        channel_country: item.snippet?.country || ""
      });
    }
  }
  return { metrics: out, requests_made: requestsMade };
}
