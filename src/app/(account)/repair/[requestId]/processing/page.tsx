import { AnalysisProgress } from "@/features/repair/processing/AnalysisProgress";
import { getAnalysisAvailability } from "@/server/ai/config";

export default async function ProcessingPage({ params }: PageProps<"/repair/[requestId]/processing">) {
  const { requestId } = await params;
  return <AnalysisProgress key={requestId} requestId={requestId} mode={getAnalysisAvailability().mode} />;
}
