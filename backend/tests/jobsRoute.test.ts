import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { buildExportDownloadPath, buildExportDownloadUrl, getRequestOrigin } from "../src/routes/jobs.js";

describe("jobs route export download path", () => {
  it("returns a relative API download path for export files", () => {
    expect(buildExportDownloadPath("export-123")).toBe("/api/exports/export-123/download");
  });

  it("builds an absolute download url from forwarded headers", () => {
    const req = {
      headers: {
        host: "localhost:3011",
        "x-forwarded-host": "creatures-troubleshooting-targeted-pond.trycloudflare.com",
        "x-forwarded-proto": "https"
      }
    } as unknown as IncomingMessage;

    expect(getRequestOrigin(req)).toBe("https://creatures-troubleshooting-targeted-pond.trycloudflare.com");
    expect(buildExportDownloadUrl(req, "export-123")).toBe(
      "https://creatures-troubleshooting-targeted-pond.trycloudflare.com/api/exports/export-123/download"
    );
  });

  it("falls back to host header for local development", () => {
    const req = {
      headers: {
        host: "localhost:3011"
      }
    } as unknown as IncomingMessage;

    expect(getRequestOrigin(req)).toBe("http://localhost:3011");
    expect(buildExportDownloadUrl(req, "export-123")).toBe("http://localhost:3011/api/exports/export-123/download");
  });
});
