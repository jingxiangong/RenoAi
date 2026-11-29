import { FinalAnalysisInputSchema } from "@/server/repair/inputs";
import { repairPost } from "@/server/repair/route-handler";
import { analyseRepair } from "@/server/repair/workflow";

export const maxDuration = 60;
export const POST = repairPost(FinalAnalysisInputSchema, analyseRepair, "Unable to finish the repair analysis.");
