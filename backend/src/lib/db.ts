import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { env } from "../config/env.js";

export type SqliteDatabase = DatabaseSync;

export function resolveProjectPath(inputPath: string): string {
  return path.isAbsolute(inputPath) ? inputPath : path.resolve(process.cwd(), inputPath);
}

export function openDatabase(databasePath = env.DATABASE_PATH): SqliteDatabase {
  if (databasePath === ":memory:") {
    const db = new DatabaseSync(databasePath);
    db.exec("PRAGMA foreign_keys = ON;");
    return db;
  }

  const resolved = resolveProjectPath(databasePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

export function readSchemaSql(): string {
  return fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
}

export function initializeDatabase(db: SqliteDatabase): void {
  db.exec(readSchemaSql());
  try {
    db.exec("ALTER TABLE results ADD COLUMN channel_avatar_url TEXT;");
  } catch {
    // Ignore when the column already exists.
  }
  try {
    db.exec("ALTER TABLE results ADD COLUMN channel_country TEXT;");
  } catch {
    // Ignore when the column already exists.
  }
  try {
    db.exec("ALTER TABLE results ADD COLUMN duration_seconds INTEGER;");
  } catch {
    // Ignore when the column already exists.
  }
  const channelAnalysisColumns = [
    "ALTER TABLE channel_analysis_results ADD COLUMN long_video_count INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE channel_analysis_results ADD COLUMN short_video_count INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE channel_analysis_results ADD COLUMN long_total_views INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE channel_analysis_results ADD COLUMN short_total_views INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE channel_analysis_results ADD COLUMN long_view_share REAL;",
    "ALTER TABLE channel_analysis_results ADD COLUMN short_view_share REAL;",
    "ALTER TABLE channel_analysis_results ADD COLUMN shorts_dependency_score REAL;",
    "ALTER TABLE channel_analysis_results ADD COLUMN long_video_strength_score REAL;",
    "ALTER TABLE channel_analysis_results ADD COLUMN shorts_growth_signal_score REAL;",
    "ALTER TABLE channel_analysis_results ADD COLUMN collaboration_fit TEXT;",
    "ALTER TABLE channel_analysis_results ADD COLUMN overall_metrics_json TEXT;",
    "ALTER TABLE channel_analysis_results ADD COLUMN long_video_metrics_json TEXT;",
    "ALTER TABLE channel_analysis_results ADD COLUMN short_video_metrics_json TEXT;"
  ];
  for (const sql of channelAnalysisColumns) {
    try {
      db.exec(sql);
    } catch {
      // Ignore when the column already exists or the table is not present in older partial databases.
    }
  }
}
