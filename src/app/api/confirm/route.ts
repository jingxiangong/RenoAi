import { ConfirmationInputSchema } from "@/server/repair/inputs";
import { repairPost } from "@/server/repair/route-handler";
import { confirmRepair } from "@/server/repair/workflow";

export const POST = repairPost(ConfirmationInputSchema, confirmRepair, "Unable to confirm the repair brief.");
