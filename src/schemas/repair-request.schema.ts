import { z } from "zod";
import { persistedAnalysisStage } from "../lib/analysis-stage";
import { MAX_CLARIFICATION_ANSWER_LENGTH, MAX_REPAIR_DESCRIPTION_LENGTH, MAX_REPAIR_PHOTOS } from "../lib/repair-limits";
import { ProblemAnalysisSchema } from "./problem-brief.schema";
import { MediaItemSchema, ProjectBriefSchema } from "./project-brief.schema";

export const RecordIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const RecordRevisionSchema = z.number().int().nonnegative().max(2_147_483_647);
export const ClarificationAnswerSchema = z.object({
  question: z.string().min(1).max(500),
  answer: z.string().min(1).max(MAX_CLARIFICATION_ANSWER_LENGTH),
});

const AnalysisStageSchema = z.enum(["extract", "clarify", "review", "final", "complete"]);

const EvidenceSchema = z.object({
  photos: z.array(MediaItemSchema).max(MAX_REPAIR_PHOTOS).refine((items) => items.every(({ type }) => type === "photo")),
  videos: z.array(MediaItemSchema).max(100).refine((items) => items.every(({ type }) => type === "video")),
});

const PersistedRepairRequestSchema = z.object({
  schema_version: z.literal(1).optional(),
  revision: RecordRevisionSchema.default(0),
  id: RecordIdSchema,
  property_id: RecordIdSchema,
  description: z.string().trim().min(1).max(MAX_REPAIR_DESCRIPTION_LENGTH),
  category_hint: z.string().max(100).optional(),
  status: z.enum(["draft", "collecting_info", "review", "analysing", "ready"]),
  created_at: z.iso.datetime(),
  analysis_stage: AnalysisStageSchema.optional(),
  analysis: ProblemAnalysisSchema.optional(),
  analysis_source: z.enum(["demo", "live"]).optional(),
  brief_version: z.number().int().positive().max(2_147_483_647).optional(),
  clarification_history: z.array(ClarificationAnswerSchema).max(4).optional(),
  confirmation: z.object({
    confirmed: z.literal(true),
    confirmed_at: z.iso.datetime(),
    brief_version: z.number().int().positive().max(2_147_483_647),
    proof: z.string().max(256).optional(),
  }).optional(),
  project: ProjectBriefSchema.optional(),
  evidence: EvidenceSchema,
});

type ParsedRequest = z.output<typeof PersistedRepairRequestSchema>;

function evidenceReferences(evidence: ParsedRequest["evidence"]): ParsedRequest["evidence"] {
  return {
    photos: evidence.photos.flatMap(({ id, type, storage_path }) =>
      storage_path ? [{ id, type, storage_path }] : []),
    videos: evidence.videos.flatMap(({ id, type, storage_path }) =>
      storage_path ? [{ id, type, storage_path }] : []),
  };
}

export const RepairRequestSchema = PersistedRepairRequestSchema.superRefine((record, context) => {
  const stage = persistedAnalysisStage(record);
  const status = !record.analysis_stage && stage === "review" ? "review" : record.status;
  const stageStatus = {
    extract: status === "draft" || status === "analysing",
    clarify: status === "collecting_info",
    review: status === "review",
    final: status === "analysing",
    complete: status === "ready",
  };
  if (!stageStatus[stage] ||
      (stage !== "extract" && !record.analysis) ||
      (stage === "extract" && Boolean(record.analysis)) ||
      (record.status === "ready" && !record.project) ||
      (record.analysis_stage && stage !== record.analysis_stage) ||
      (stage === "clarify" && !record.analysis?.missing_questions.length) ||
      ((stage === "complete") !== Boolean(record.project)) ||
      (stage === "final" && !record.confirmation) ||
      (record.confirmation && record.confirmation.brief_version !== record.brief_version)) {
    context.addIssue({ code: "custom", path: ["analysis_stage"], message: "Repair analysis state is inconsistent" });
  }
  if (record.schema_version === 1) {
    for (const [field, brief] of [["analysis", record.analysis?.problem_brief], ["project", record.project?.problem]] as const) {
      if (brief && (brief.request_id !== record.id || brief.property_id !== record.property_id)) {
        context.addIssue({ code: "custom", path: [field], message: "The brief belongs to a different repair or home" });
      }
    }
    if (record.project && record.project.request_id !== record.id) {
      context.addIssue({ code: "custom", path: ["project", "request_id"], message: "The result belongs to a different repair" });
    }
  }
}).transform((record) => {
  const { id, property_id, analysis, project } = record;
  const evidence = evidenceReferences(record.evidence);
  const analysis_stage = persistedAnalysisStage(record);
  return {
    ...record,
    schema_version: 1 as const,
    status: !record.analysis_stage && analysis_stage === "review" ? "review" as const : record.status,
    analysis_stage,
    evidence,
    analysis: analysis && {
      ...analysis,
      problem_brief: { ...analysis.problem_brief, request_id: id, property_id },
    },
    project: project && {
      ...project,
      request_id: id,
      problem: { ...project.problem, request_id: id, property_id },
      evidence,
      user_confirmation: record.confirmation
        ? {
            confirmed: true,
            confirmed_at: record.confirmation.confirmed_at,
            brief_version: record.confirmation.brief_version,
          }
        : { confirmed: false, confirmed_at: "" },
    },
  };
});

export type RepairRequest = z.output<typeof RepairRequestSchema>;
export type RepairRequestInput = z.input<typeof RepairRequestSchema>;
export type ClarificationAnswer = z.infer<typeof ClarificationAnswerSchema>;
