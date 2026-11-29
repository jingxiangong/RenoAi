import { z } from "zod";
import { MAX_REPAIR_PHOTOS } from "../lib/repair-limits";
import { ProblemBriefSchema } from "./problem-brief.schema";
import { RepairResultSchema } from "./repair-result.schema";
import { PriceResultSchema } from "./price-result.schema";

export const MediaItemSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.enum(["photo", "video"]),
  storage_url: z.string().max(4_096).optional(),
  storage_path: z.string().max(512).optional(),
  thumbnail_url: z.string().max(4_096).optional(),
});

export const ProjectBriefSchema = z.object({
  request_id: z.string().min(1).max(128),
  status: z.literal("ready"),
  source: z.enum(["demo", "live"]).optional(),
  assessment_method: z.literal("safety_rule").optional(),
  problem: ProblemBriefSchema,
  repair: RepairResultSchema,
  pricing: PriceResultSchema,
  evidence: z.object({ photos: z.array(MediaItemSchema).max(MAX_REPAIR_PHOTOS), videos: z.array(MediaItemSchema).max(100) }),
  user_confirmation: z.object({
    confirmed: z.boolean(),
    confirmed_at: z.string().max(50),
    brief_version: z.number().int().positive().optional(),
  }),
});

export type MediaItem = z.infer<typeof MediaItemSchema>;
export type ProjectBrief = z.infer<typeof ProjectBriefSchema>;
export type RequestStatus = "draft" | "collecting_info" | "review" | "analysing" | "ready";
