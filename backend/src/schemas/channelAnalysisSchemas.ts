import { z } from "zod";
import { channelAnalysisJobStages, channelAnalysisJobStatuses } from "../types/channelAnalysis.js";

export const channelAnalysisJobStatusSchema = z.enum(channelAnalysisJobStatuses);
export const channelAnalysisJobStageSchema = z.enum(channelAnalysisJobStages);

export const createChannelAnalysisJobSchema = z.object({
  channel_url: z.string().trim().min(1),
  lookback_days: z.number().int().positive().max(365).default(30),
  max_videos: z.number().int().positive().max(500).default(100)
});

export type CreateChannelAnalysisJobInput = z.infer<typeof createChannelAnalysisJobSchema>;
