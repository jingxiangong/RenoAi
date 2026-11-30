/* eslint-disable @next/next/no-img-element -- Selected images are local blob previews. */
import { useEffect, useRef, type RefObject } from "react";
import { X } from "lucide-react";
import { SUPPORTED_PHOTO_TYPES, type RepairAttachment } from "./repair-evidence";

function AttachmentPreview({ file, onRemove, disabled }: {
  file: File;
  onRemove: () => void;
  disabled: boolean;
}) {
  const imageRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="composer-attachment">
      <img ref={imageRef} className="composer-thumb" alt={file.name} />
      <button
        className="composer-remove-attachment"
        type="button"
        aria-label={`Remove ${file.name}`}
        onClick={onRemove}
        disabled={disabled}
      >
        <X aria-hidden size={13} />
      </button>
    </div>
  );
}

export function RepairAttachments({ attachments, disabled, inputRef, onAdd, onRemove }: {
  attachments: RepairAttachment[];
  disabled: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <>
      {attachments.length > 0 && <div className="composer-photos">
        {attachments.map(({ id, file }) => (
          <AttachmentPreview key={id} file={file} disabled={disabled} onRemove={() => onRemove(id)} />
        ))}
      </div>}
      <input
        ref={inputRef}
        hidden
        type="file"
        accept={SUPPORTED_PHOTO_TYPES.join(",")}
        multiple
        onChange={(event) => {
          onAdd(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
    </>
  );
}
