import type { MediaItem } from "@/schemas/project-brief.schema";
import { EvidencePhoto } from "../project/EvidencePhoto";

export function RepairIntakeMessage({
  requestId,
  description,
  photos,
  imageAlt = "Repair evidence",
}: {
  requestId: string;
  description: string;
  photos: MediaItem[];
  imageAlt?: string;
}) {
  const [firstPhoto, ...remainingPhotos] = photos;

  return (
    <div className="analysis-user-message">
      {firstPhoto ? (
        <span className="analysis-message-photo">
          <EvidencePhoto requestId={requestId} photo={firstPhoto} alt={imageAlt} />
          {remainingPhotos.length > 0 && <i>+{remainingPhotos.length}</i>}
        </span>
      ) : (
        null
      )}
      <p>{description}</p>
    </div>
  );
}
