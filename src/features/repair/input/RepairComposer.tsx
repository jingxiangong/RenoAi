"use client";

import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUp, BrickWall, ChevronDown, DoorClosed, Droplet, Grid2X2, LoaderCircle, Mic, Plus, Square, X, Zap } from "lucide-react";
import { useLocalStore, useSyncState } from "@/features/account-data/context";
import type { RepairRequest } from "@/schemas/repair-request.schema";
import { MAX_REPAIR_DESCRIPTION_LENGTH, MAX_REPAIR_PHOTOS } from "@/lib/repair-limits";
import type { MediaItem } from "@/schemas/project-brief.schema";
import { cn, newId } from "@/lib/utils";
import { useRepairRequest } from "../use-repair-request";
import { EvidencePhoto } from "../evidence/EvidencePhoto";
import { appendAttachments, cancelRepairEvidence, prepareRepairEvidence, type AttachmentSelection } from "../evidence/repair-evidence";
import { RepairAttachments } from "./RepairAttachments";
import { useVoiceInput } from "./useVoiceInput";

const categories = [
  { label: "Water", icon: Droplet, tint: "#3b82f6" },
  { label: "Electrical", icon: Zap, tint: "#f59e0b" },
  { label: "Door / Cabinet", icon: DoorClosed, tint: "#1e2939" },
  { label: "Wall / Ceiling", icon: BrickWall, tint: "#0f766e" },
  { label: "Tiles / Floor", icon: Grid2X2, tint: "#6b7280" },
];

type ComposerSettings = {
  mode: "demo" | "live";
  analysisAvailable: boolean;
  photoUploadsAvailable: boolean;
  maxPhotoBytes: number;
  retentionDays: number;
};

export function RepairComposer({ draftId, ...settings }: ComposerSettings & { draftId?: string }) {
  return draftId ? <RestoreDraft key={draftId} draftId={draftId} settings={settings} /> : <Composer settings={settings} />;
}

function RestoreDraft({ draftId, settings }: { draftId: string; settings: ComposerSettings }) {
  const { request: draft, sync } = useRepairRequest(draftId);
  if (draft?.status === "draft") return <Composer settings={settings} initialDraft={draft} />;
  return <div className="empty-state" role="status">
    {sync.loading ? "Loading your repair draft…" : sync.error ?? "This repair draft is unavailable."}
    {!sync.loading && <p><Link className="secondary-btn" href="/home" prefetch={false}>Start a new repair</Link></p>}
  </div>;
}

function Composer({ settings, initialDraft }: { settings: ComposerSettings; initialDraft?: RepairRequest }) {
  const localStore = useLocalStore();
  const sync = useSyncState();
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef(initialDraft?.id);
  const draftBase = useRef(initialDraft);
  const submission = useRef<AbortController | null>(null);
  const [description, setDescription] = useState(initialDraft?.description ?? "");
  const [category, setCategory] = useState(initialDraft?.category_hint);
  const [{ attachments, error }, setSelection] = useState<AttachmentSelection>({ attachments: [], error: "" });
  const [busy, setBusy] = useState(false);
  const { listening, start, stop } = useVoiceInput(setDescription);
  const trimmedDescription = description.trim();
  const isDemo = settings.mode === "demo";
  const hasHome = initialDraft ? Boolean(localStore.property(initialDraft.property_id)) : localStore.properties().length > 0;
  const canUpload = settings.photoUploadsAvailable && sync.mode === "cloud";
  const savedPhotoCount = initialDraft?.evidence.photos.length ?? 0;
  const remainingPhotoSlots = MAX_REPAIR_PHOTOS - savedPhotoCount;
  const sizeInMiB = settings.maxPhotoBytes / (1024 * 1024);
  const photoSize = Number.isInteger(sizeInMiB) ? `${sizeInMiB} MiB` : `${settings.maxPhotoBytes.toLocaleString("en-SG")} bytes`;

  useEffect(() => () => submission.current?.abort(), []);

  function addFiles(files: File[]) {
    if (!canUpload || busy || !files.length) return;
    const additions = files.map((file) => ({ id: newId("attachment"), file }));
    setSelection((selection) => appendAttachments(selection.attachments, additions, settings.maxPhotoBytes, remainingPhotoSlots));
  }

  function removeAttachment(id: string) {
    setSelection((selection) => ({
      attachments: selection.attachments.filter((attachment) => attachment.id !== id),
      error: "",
    }));
  }

  function pasteImages(event: ClipboardEvent<HTMLTextAreaElement>) {
    const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
    if (!images.length) return;
    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
    addFiles(images);
  }

  async function submit() {
    if (!trimmedDescription || submission.current || !settings.analysisAvailable || sync.loading) return;
    const controller = new AbortController();
    submission.current = controller;
    const { signal } = controller;
    setBusy(true);
    setSelection((selection) => ({ ...selection, error: "" }));
    const wasDraft = Boolean(draftRef.current);
    const id = draftRef.current ?? newId("request");
    const scope = localStore.scope;
    let photos: MediaItem[] = [];
    try {
      if (!scope) throw new Error("Sign in with Google to continue.");
      let current = localStore.request(id);
      if (wasDraft && current?.status !== "draft") throw new Error("This repair draft is unavailable.");
      if (wasDraft && JSON.stringify(current) !== JSON.stringify(draftBase.current)) {
        throw new Error("This repair draft changed elsewhere. Reopen the draft before editing it again.");
      }
      const property = current ? localStore.property(current.property_id) : localStore.selectedProperty();
      if (!property) throw new Error("Choose an available home before submitting a repair.");
      if (attachments.length > 0 && !canUpload) throw new Error("Photo uploads are unavailable. Remove the photos to continue with text.");

      const evidence = current?.evidence ?? { photos: [], videos: [] };
      if (evidence.photos.length + attachments.length > MAX_REPAIR_PHOTOS) {
        throw new Error(`You can add up to ${MAX_REPAIR_PHOTOS} photos per repair.`);
      }
      const repair = {
        id,
        property_id: property.id,
        description: trimmedDescription,
        category_hint: category,
        created_at: current?.created_at ?? new Date().toISOString(),
        analysis_stage: "extract" as const,
        evidence,
      };
      if (attachments.length > 0) {
        if (!localStore.saveRequest({ ...repair, status: "draft" }, current)) throw new Error("The repair draft could not be saved. Try again.");
        draftRef.current = id;
        draftBase.current = localStore.request(id);
        current = await localStore.flushRequest(id);
        draftBase.current = current;
        photos = await prepareRepairEvidence(id, attachments, scope, signal);
      }

      signal.throwIfAborted();
      if (!localStore.saveRequest({
        ...repair,
        status: "analysing",
        revision: current?.revision,
        evidence: { ...evidence, photos: [...evidence.photos, ...photos] },
      }, current)) {
        throw new Error("The repair changed before it could be saved. Open the latest draft and try again.");
      }
      router.push(`/repair/${id}/processing`);
    } catch (uploadError) {
      if (scope) await cancelRepairEvidence(id, photos.flatMap(({ storage_path }) => storage_path ? [storage_path] : []), scope);
      if (signal.aborted) return;
      submission.current = null;
      setBusy(false);
      setSelection((selection) => ({
        ...selection,
        error: uploadError instanceof Error ? uploadError.message : "We couldn't upload the evidence. Please try again.",
      }));
    }
  }

  function handlePrimaryAction() {
    if (busy) return;
    if (listening) {
      stop();
      return;
    }
    if (trimmedDescription) {
      void submit();
      return;
    }
    start(description);
  }

  return (
    <>
      <section className="composer-card" aria-busy={busy}>
        {(canUpload || savedPhotoCount > 0) && <RepairAttachments
          attachments={attachments}
          disabled={busy}
          inputRef={fileRef}
          onAdd={addFiles}
          onRemove={removeAttachment}
        >
          {savedPhotoCount > 0 && initialDraft?.evidence.photos.map((photo, index) => <EvidencePhoto
            key={photo.id}
            className="composer-thumb"
            photo={photo}
            requestId={initialDraft.id}
            alt={`Saved repair photo ${index + 1}`}
          />)}
        </RepairAttachments>}
        {!canUpload && attachments.length > 0 && <button type="button" className="secondary-btn" onClick={() => setSelection({ attachments: [], error: "" })}>Remove photos</button>}
        {category && (
          <div className="composer-selected-issue" role="status">
            <span>{category}</span>
            <button type="button" aria-label={`Remove ${category} issue type`} disabled={busy} onClick={() => setCategory(undefined)}>
              <X size={14} strokeWidth={1.8} />
            </button>
          </div>
        )}
        <textarea
          className="composer-textarea"
          aria-label="Describe the repair"
          placeholder="Describe the repair…"
          maxLength={MAX_REPAIR_DESCRIPTION_LENGTH}
          readOnly={busy}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          onPaste={pasteImages}
        />
        {error && <p className="composer-error" role="alert">{error}</p>}
        {!settings.analysisAvailable && <p className="composer-error" role="status">Live AI is currently unavailable.</p>}
        {!hasHome && !sync.loading && <p className="composer-note">{initialDraft ? "The home linked to this draft is unavailable." : <Link href="/onboarding?mode=new" prefetch={false}>Add a home to submit a repair</Link>}</p>}
        {!isDemo && !canUpload && !sync.loading && <p className="composer-note">Photo uploads are unavailable.</p>}
        <div className="composer-toolbar">
          {canUpload && <button className="composer-icon-btn" type="button" disabled={busy || attachments.length >= remainingPhotoSlots} onClick={() => fileRef.current?.click()}>
            <Plus aria-hidden size={17} />
            Add photos
          </button>}
          <div className="composer-voice-action">
            {!trimmedDescription && !listening && <span className="composer-listening-copy" aria-hidden>Browser may send audio.</span>}
            {listening && <span className="composer-listening-copy" role="status">Listening…</span>}
            <button
              className={cn("composer-mic-btn", listening && "listening")}
              type="button"
              disabled={busy || sync.loading || !settings.analysisAvailable || !hasHome}
              onClick={handlePrimaryAction}
              aria-label={listening ? "Stop voice input" : trimmedDescription ? "Send repair description" : "Start voice input"}
              aria-describedby={!trimmedDescription && !listening ? "repair-voice-privacy" : undefined}
            >
              {busy
                ? <LoaderCircle className="spin" size={17} />
                : listening
                  ? <Square size={12} fill="currentColor" />
                  : trimmedDescription
                    ? <ArrowUp size={18} strokeWidth={2} />
                    : <Mic size={17} />}
            </button>
          </div>
        </div>
      </section>
      {busy && <p className="composer-note" role="status">{attachments.length ? "Saving your repair and photos…" : "Saving your repair…"}</p>}
      <details className="composer-disclosure">
        <summary>
          {isDemo ? <strong>{sync.mode === "local" ? "Text demo." : "Demo mode."}</strong> : <span>Repair details{canUpload ? " and photos" : ""} go to Qwen.</span>}
          <span className="composer-disclosure-label">Privacy &amp; limits <ChevronDown aria-hidden size={14} /></span>
        </summary>
        {canUpload && <p>
          {isDemo && "Demo saves photos as private attachments to view with your repair. Demo does not analyze photos. "}
          Add or paste up to {MAX_REPAIR_PHOTOS} photos, {photoSize} each (JPEG, PNG or WebP).
        </p>}
        {isDemo && !canUpload && !sync.loading && <p>Photo uploads are off for this demo.</p>}
        <p>{isDemo
          ? "Preset repair rules choose questions and suggestions from your description and answers. No repair details or photos go to Qwen."
          : "Live AI sends your description, photos, answers and confirmed brief to Qwen under its retention terms."} Avoid sharing addresses, IDs or other private details.</p>
        <p>{sync.mode === "cloud"
          ? `Cloud details and photos are eligible for cleanup after ${settings.retentionDays} days without an update.`
          : sync.mode === "local" ? "This demo saves repair details in this browser." : ""} Delete a repair in <Link href="/requests" prefetch={false}>Saved Requests</Link>. <Link href="/privacy">Privacy notice</Link></p>
        <p id="repair-voice-privacy">Voice input may send audio to your browser’s speech service.</p>
      </details>
      <section className="issue-section" aria-label="Issue type">
        <div className="issue-label">Issue type</div>
        <div className="issue-row">
          {categories.map(({ label, icon: Icon, tint }) => (
            <button
              type="button"
              disabled={busy}
              key={label}
              aria-pressed={category === label}
              className={cn("issue-chip", category === label && "active")}
              onClick={() => setCategory(category === label ? undefined : label)}
            >
              <Icon aria-hidden size={22} color={tint} strokeWidth={1.75} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </section>
    </>
  );
}
