import { ClarificationInputSchema } from "@/server/repair/inputs";
import { repairPost } from "@/server/repair/route-handler";
import { clarifyRepair } from "@/server/repair/workflow";

export const maxDuration = 60;
export const POST = repairPost(ClarificationInputSchema, clarifyRepair, "Unable to update the repair brief.");
