import { useCallback, useState } from "react";
import type { MediaItem } from "@/schemas/project-brief.schema";
import { EvidencePhoto, evidencePhotoKey, type EvidencePhotoStatus } from "../evidence/EvidencePhoto";

export function useReportPhotos(photos: MediaItem[]) {
  const [status, setStatus] = useState<Record<string, EvidencePhotoStatus>>({});
  const onStatusChange = useCallback((key: string, next: EvidencePhotoStatus) => {
    setStatus((current) => current[key] === next ? current : { ...current, [key]: next });
  }, []);
  const states = photos.map((photo) => status[evidencePhotoKey(photo)] ?? "loading");
  return { loading: states.includes("loading"), unavailable: states.includes("unavailable"), onStatusChange };
}

export function ReportPhotos({ requestId, photos, state }: { requestId: string; photos: MediaItem[]; state: ReturnType<typeof useReportPhotos> }) {
  if (!photos.length) return null;
  return (
    <>
      <div className="evidence-gallery" aria-label="Submitted photos" role="group">
        {photos.map((photo, index) => <EvidencePhoto
          key={evidencePhotoKey(photo)}
          requestId={requestId}
          photo={photo}
          className="evidence-thumbnail"
          alt={`Repair photo ${index + 1}`}
          openable
          onStatusChange={state.onStatusChange}
        />)}
      </div>
      {state.unavailable && <p className="report-photo-note no-print" role="status">Some photos are unavailable. Retry them before printing to include them in the report.</p>}
    </>
  );
}
