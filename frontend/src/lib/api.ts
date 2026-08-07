import type {
  ChannelAnalysisDetailResponse,
  ChannelAnalysisJobRecord,
  CreateJobInput,
  JobDetailResponse,
  JobRecord,
  QuotaSummary,
  TikTokHealth,
  TikTokJobRecord
} from "../types";

function resolveApiBase(): string {
  const configuredBase = import.meta.env.VITE_API_BASE_URL;

  if (typeof window === "undefined") {
    return configuredBase ?? "http://localhost:3001";
  }

  const { hostname } = window.location;
  const isLocalHost =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1";

  if (!configuredBase) {
    return isLocalHost ? "http://localhost:3011" : "/api";
  }

  if (configuredBase.startsWith("/")) {
    return configuredBase;
  }

  try {
    const parsedBase = new URL(configuredBase);
    const isTunnelHost = parsedBase.hostname.endsWith(".trycloudflare.com");
    const isLoopbackHost =
      parsedBase.hostname === "localhost" ||
      parsedBase.hostname === "127.0.0.1" ||
      parsedBase.hostname === "::1";

    if (!isLocalHost && (isTunnelHost || isLoopbackHost)) {
      return "/api";
    }
  } catch {
    if (!isLocalHost) {
      return "/api";
    }
  }

  return configuredBase;
}

const API_BASE = resolveApiBase();

function buildApiUrl(path: string): string {
  const base = String(API_BASE).replace(/\/$/, "");
  if (base.endsWith("/api") && path.startsWith("/api/")) {
    return `${base}${path.slice(4)}`;
  }
  return `${base}${path}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(buildApiUrl(path), {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {})
    },
    ...init
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `Request failed with ${response.status}`);
  }

  return (await response.json()) as T;
}

export async function fetchJobs(): Promise<JobRecord[]> {
  const data = await request<{ ok: boolean; jobs: JobRecord[] }>("/api/jobs");
  return data.jobs;
}

export async function createJob(input: CreateJobInput): Promise<JobRecord> {
  const data = await request<{ ok: boolean; job: JobRecord }>("/api/jobs", {
    method: "POST",
    body: JSON.stringify(input)
  });
  return data.job;
}

export async function fetchJob(jobId: string): Promise<JobDetailResponse> {
  return request<JobDetailResponse>(`/api/jobs/${jobId}`);
}

export async function runStage(
  jobId: string,
  action:
    | "run-search"
    | "run-enrichment"
    | "run-pre-score"
    | "run-shortlist",
  body?: unknown
): Promise<unknown> {
  return request(`/api/jobs/${jobId}/${action}`, {
    method: "POST",
    body: body ? JSON.stringify(body) : "{}"
  });
}

export async function runExport(jobId: string, format: "csv" | "xlsx"): Promise<{ download_url: string }> {
  return request<{ ok: boolean; download_url: string }>(`/api/jobs/${jobId}/run-export`, {
    method: "POST",
    body: JSON.stringify({ format })
  });
}

export async function fetchQuotaSummary(): Promise<QuotaSummary> {
  const data = await request<{ ok: boolean; quota: QuotaSummary }>("/api/quota-summary");
  return data.quota;
}

export async function createChannelAnalysisJob(input: {
  channel_url: string;
  lookback_days: number;
  max_videos: number;
}): Promise<ChannelAnalysisJobRecord> {
  const data = await request<{ ok: boolean; job: ChannelAnalysisJobRecord }>("/api/channel-analysis/jobs", {
    method: "POST",
    body: JSON.stringify(input)
  });
  return data.job;
}

export async function runChannelAnalysis(jobId: string): Promise<ChannelAnalysisDetailResponse> {
  const data = await request<{ ok: boolean; job_id: string; action: string; job: ChannelAnalysisDetailResponse["job"]; result: ChannelAnalysisDetailResponse["result"] }>(
    `/api/channel-analysis/jobs/${jobId}/run`,
    {
      method: "POST",
      body: "{}"
    }
  );
  return { ok: true, job: data.job, result: data.result };
}

export async function fetchChannelAnalysisJob(jobId: string): Promise<ChannelAnalysisDetailResponse> {
  return request<ChannelAnalysisDetailResponse>(`/api/channel-analysis/jobs/${jobId}`);
}

export async function runBatchChannelAnalysis(
  channelIds: string[],
  lookbackDays: number,
  onProgress: (done: number, total: number, result: ChannelAnalysisDetailResponse) => void
): Promise<ChannelAnalysisDetailResponse[]> {
  const results: ChannelAnalysisDetailResponse[] = [];
  for (let i = 0; i < channelIds.length; i++) {
    const job = await createChannelAnalysisJob({ channel_url: channelIds[i], lookback_days: lookbackDays, max_videos: 50 });
    const detail = await runChannelAnalysis(job.id);
    results.push(detail);
    onProgress(i + 1, channelIds.length, detail);
  }
  return results;
}

export async function fetchTikTokHealth(): Promise<TikTokHealth> {
  return request<TikTokHealth>("/api/tiktok/health");
}

export async function fetchTikTokJobs(): Promise<TikTokJobRecord[]> {
  const data = await request<{ ok: boolean; jobs: TikTokJobRecord[] }>("/api/tiktok/jobs");
  return data.jobs;
}

export async function fetchTikTokJob(jobId: string): Promise<TikTokJobRecord> {
  const data = await request<{ ok: boolean; job: TikTokJobRecord }>(`/api/tiktok/jobs/${jobId}`);
  return data.job;
}

export async function createTikTokTask(
  action: "search" | "profile-enrich" | "visual-analyze" | "score",
  input: Record<string, unknown>
): Promise<TikTokJobRecord> {
  const data = await request<{ ok: boolean; job: TikTokJobRecord }>(`/api/tiktok/${action}`, {
    method: "POST",
    body: JSON.stringify(input)
  });
  return data.job;
}
