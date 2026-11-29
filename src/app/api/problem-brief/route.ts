import { ExtractionInputSchema } from "@/server/repair/inputs";
import { repairPost } from "@/server/repair/route-handler";
import { extractRepair } from "@/server/repair/workflow";

export const maxDuration = 60;
export const POST = repairPost(ExtractionInputSchema, extractRepair, "Unable to create the repair brief.");
