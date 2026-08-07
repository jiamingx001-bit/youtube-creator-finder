import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { env } from "../config/env.js";
import type { RouteResult } from "./jobs.js";

type TikTokTaskKind = "search" | "profile-enrich" | "visual-analyze" | "score";
type TikTokJobStatus = "queued" | "running" | "succeeded" | "failed";

interface TikTokJobRecord {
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
  result: Record<string, unknown> | null;
}

const tiktokScripts: Record<TikTokTaskKind, string> = {
  search: "tikhub-keyword-discovery.mjs",
  "profile-enrich": "tiktok-profile-enrich.mjs",
  "visual-analyze": "tiktok-handles-visual-analyze.mjs",
  score: "tiktok-generic-score.mjs"
};

const projectRoot = path.resolve(process.cwd(), "..");
const defaultTikTokRoot = path.resolve(projectRoot, "scripts", "tiktok");
const tiktokRoot = env.TIKTOK_SCRIPT_ROOT
  ? path.resolve(path.isAbsolute(env.TIKTOK_SCRIPT_ROOT) ? env.TIKTOK_SCRIPT_ROOT : path.join(projectRoot, env.TIKTOK_SCRIPT_ROOT))
  : defaultTikTokRoot;
const jobs = new Map<string, TikTokJobRecord>();

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, "");
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw Object.assign(new SyntaxError("Invalid JSON in request body"), { isBadRequest: true });
  }
}

function safeText(value: string, limit = 12000): string {
  return value.length > limit ? value.slice(-limit) : value;
}

function publicJob(job: TikTokJobRecord): TikTokJobRecord {
  return {
    ...job,
    stdout: safeText(job.stdout, 3000),
    stderr: safeText(job.stderr, 3000)
  };
}

function cleanWord(value: unknown, fallback: string, limit = 80): string {
  const text = String(value || fallback).trim();
  const cleaned = [...text].filter((ch) => /[\p{L}\p{N}._\- ]/u.test(ch)).join("");
  return (cleaned || fallback).slice(0, limit);
}

function cleanHandle(value: unknown): string {
  let text = String(value || "").trim();
  if (text.includes("tiktok.com/@")) {
    text = text.split("tiktok.com/@", 2)[1] || "";
  }
  text = text.replace(/^@/, "").split("?", 1)[0].split("#", 1)[0].split("/", 1)[0];
  return [...text].filter((ch) => /[A-Za-z0-9._-]/.test(ch)).join("").slice(0, 80);
}

function cleanHandles(value: unknown): string[] {
  const raw =
    typeof value === "string"
      ? value.replace(/\n/g, ",").split(",")
      : Array.isArray(value)
        ? value
        : [];
  return raw.map(cleanHandle).filter(Boolean);
}

function toBoundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.trunc(parsed), max));
}

function parseResult(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim();
  if (!text) return null;
  const candidates = [text];
  const lastObjectAt = text.lastIndexOf("\n{");
  if (lastObjectAt >= 0) candidates.push(text.slice(lastObjectAt + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as Record<string, unknown>;
    } catch {
      // keep trying
    }
  }
  return null;
}

function requiredEnvSatisfied(requiredEnv: string[]): string[] {
  const missing = requiredEnv.filter((key) => !process.env[key]);
  if (missing.includes("FOXCODE_API_KEY") && (env.FOXCODE_API_KEY || env.OPENAI_API_KEY)) {
    return missing.filter((key) => key !== "FOXCODE_API_KEY");
  }
  return missing;
}

function createJob(kind: TikTokTaskKind, args: string[], requiredEnv: string[]): TikTokJobRecord {
  const script = tiktokScripts[kind];
  const scriptPath = path.join(tiktokRoot, script);
  if (!existsSync(scriptPath)) {
    throw new Error(`Missing TikTok script: ${scriptPath}`);
  }
  const missing = requiredEnvSatisfied(requiredEnv);
  if (missing.length) {
    throw new Error(`Missing environment variables: ${missing.join(", ")}`);
  }

  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  const job: TikTokJobRecord = {
    id,
    kind,
    status: "queued",
    command: ["node", script, ...args],
    created_at: Date.now(),
    started_at: null,
    finished_at: null,
    returncode: null,
    stdout: "",
    stderr: "",
    result: null
  };
  jobs.set(id, job);
  void runJob(id, ["node", scriptPath, ...args]);
  return job;
}

async function runJob(id: string, command: string[]): Promise<void> {
  const job = jobs.get(id);
  if (!job) return;
  job.status = "running";
  job.started_at = Date.now();

  await new Promise<void>((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      cwd: tiktokRoot,
      shell: false,
      env: process.env
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => {
      job.status = "failed";
      job.stderr = error.message;
      job.finished_at = Date.now();
      resolve();
    });
    child.on("close", (code) => {
      const stdoutText = Buffer.concat(stdout).toString("utf8");
      const stderrText = Buffer.concat(stderr).toString("utf8");
      job.returncode = code;
      job.stdout = safeText(stdoutText);
      job.stderr = safeText(stderrText);
      job.result = parseResult(stdoutText);
      job.status = code === 0 ? "succeeded" : "failed";
      job.finished_at = Date.now();
      resolve();
    });
  });
}

function tiktokHealth(): Record<string, unknown> {
  return {
    ok: true,
    script_root: tiktokRoot,
    scripts: Object.fromEntries(
      Object.entries(tiktokScripts).map(([name, script]) => [name, existsSync(path.join(tiktokRoot, script))])
    ),
    env: {
      TIKHUB_KEY: Boolean(env.TIKHUB_KEY),
      FOXCODE_API_KEY: Boolean(env.FOXCODE_API_KEY || env.OPENAI_API_KEY)
    }
  };
}

export async function handleTikTokRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string
): Promise<RouteResult> {
  if (pathname === "/api/tiktok/health") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return { handled: true };
    }
    sendJson(res, 200, tiktokHealth());
    return { handled: true };
  }

  if (pathname === "/api/tiktok/jobs") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return { handled: true };
    }
    const sortedJobs = [...jobs.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 30);
    sendJson(res, 200, { ok: true, jobs: sortedJobs.map(publicJob) });
    return { handled: true };
  }

  const jobMatch = pathname.match(/^\/api\/tiktok\/jobs\/([^/]+)$/);
  if (jobMatch) {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return { handled: true };
    }
    const job = jobs.get(jobMatch[1]);
    if (!job) {
      sendJson(res, 404, { ok: false, error: "TikTok job not found" });
      return { handled: true };
    }
    sendJson(res, 200, { ok: true, job: publicJob(job) });
    return { handled: true };
  }

  if (!pathname.startsWith("/api/tiktok/")) return { handled: false };
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return { handled: true };
  }

  try {
    const body = await readJson(req);
    if (pathname === "/api/tiktok/search") {
      const keyword = cleanWord(body.keyword, "roblox");
      const region = cleanWord(body.region, "US", 8).toUpperCase();
      const limit = String(toBoundedInt(body.limit, 10, 1, 20));
      const job = createJob("search", [keyword, region, limit], ["TIKHUB_KEY"]);
      sendJson(res, 202, { ok: true, job: publicJob(job) });
      return { handled: true };
    }

    if (pathname === "/api/tiktok/profile-enrich") {
      const handles = cleanHandles(body.handles);
      if (!handles.length) throw new Error("Please provide at least one TikTok handle.");
      const limit = String(toBoundedInt(body.limit, handles.length, 1, 500));
      const job = createJob("profile-enrich", [...handles, "--limit", limit], ["TIKHUB_KEY"]);
      sendJson(res, 202, { ok: true, job: publicJob(job) });
      return { handled: true };
    }

    if (pathname === "/api/tiktok/visual-analyze") {
      const handles = cleanHandles(body.handles);
      if (!handles.length) throw new Error("Please provide at least one TikTok handle.");
      const keyword = cleanWord(body.keyword, "roblox");
      const region = cleanWord(body.region, "US", 8).toUpperCase();
      const videos = String(toBoundedInt(body.videos, 2, 1, 5));
      const frames = String(toBoundedInt(body.frames, 3, 1, 5));
      const job = createJob(
        "visual-analyze",
        [...handles, "--keyword", keyword, "--region", region, "--videos", videos, "--frames", frames],
        ["TIKHUB_KEY", "FOXCODE_API_KEY"]
      );
      sendJson(res, 202, { ok: true, job: publicJob(job) });
      return { handled: true };
    }

    if (pathname === "/api/tiktok/score") {
      const input = String(body.input || "").trim();
      if (!input) throw new Error("Please provide an analysis-result.json path.");
      const keyword = cleanWord(body.keyword, "roblox");
      const job = createJob("score", ["--input", input, "--keyword", keyword], []);
      sendJson(res, 202, { ok: true, job: publicJob(job) });
      return { handled: true };
    }

    sendJson(res, 404, { ok: false, error: "Unknown TikTok endpoint" });
    return { handled: true };
  } catch (error) {
    sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : "Unknown TikTok error" });
    return { handled: true };
  }
}
