import Image from "next/image";
import { auth } from "@/auth";
import { MobileBottomNav, MobileHeader } from "@/components/MobileShell";
import { RepairComposer } from "@/features/repair/input/RepairComposer";
import { getAnalysisAvailability } from "@/server/ai/config";
import { retentionDays, uploadMaxBytes, uploadsAvailable } from "@/server/storage/settings";

export default async function HomePage({ searchParams }: PageProps<"/home">) {
  const [session, { draft }] = await Promise.all([auth(), searchParams]);
  const analysis = getAnalysisAvailability();
  const photos = uploadsAvailable();
  return (
    <main className="brief-shell home-shell">
      <div className="home-logo">
        <Image src="/brand/renoai-mark.png" alt="" width={32} height={32} priority />
        <span>RenoAI</span>
      </div>
      <MobileHeader user={session?.user} />
      <section className="home-hero">
        <h1>What needs fixing?</h1>
        <p>{photos ? "Add a photo and tell us what happened" : "Tell us what happened"}</p>
      </section>
      <RepairComposer
        draftId={typeof draft === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(draft) ? draft : undefined}
        mode={analysis.mode}
        analysisAvailable={analysis.available}
        photoUploadsAvailable={photos}
        maxPhotoBytes={uploadMaxBytes()}
        retentionDays={retentionDays()}
      />
      <MobileBottomNav />
    </main>
  );
}
