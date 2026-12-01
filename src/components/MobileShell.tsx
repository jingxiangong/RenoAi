"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, ChevronDown, ClipboardList, Home, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocalStore } from "@/features/account-data/context";
import { cn } from "@/lib/utils";
import type { Property } from "@/schemas/property.schema";
import { AccountAvatar, type AccountUser } from "./AccountAvatar";
import { DeleteConfirmationDialog } from "./DeleteConfirmationDialog";

export function MobileHeader({ user }: { user?: AccountUser }) {
  const localStore = useLocalStore();
  const [property, setProperty] = useState<Property>();
  const [properties, setProperties] = useState<Property[]>([]);
  const [open, setOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ item: Property; withRequests: boolean } | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const controlRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const sync = () => {
      setProperty(localStore.selectedProperty());
      setProperties(localStore.properties());
    };
    sync();
    return localStore.subscribe(sync);
  }, [localStore]);

  useEffect(() => {
    if (!open || deleteTarget) return;
    const closeOutside = (event: PointerEvent) => {
      if (!controlRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && controlRef.current?.contains(event.target as Node)) {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [open, deleteTarget]);

  function chooseProperty(item: Property) {
    localStore.selectProperty(item.id);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    const { item, withRequests } = deleteTarget;
    if (!withRequests && localStore.hasPropertyRepairs(item.id)) {
      setDeleteTarget({ item, withRequests: true });
      setDeleteError("Repair requests were added to this home. Review what will be deleted.");
      return;
    }
    const error = localStore.deleteProperty(item.id, withRequests);
    if (error) {
      setDeleteError(error);
      return;
    }
    setDeleteTarget(null);
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  return (
    <header className="brief-topbar">
      <div className="brief-property-control" ref={controlRef}>
        <button
          ref={triggerRef}
          className="brief-property-pill"
          type="button"
          aria-expanded={open}
          aria-controls="property-menu"
          onClick={() => setOpen((value) => !value)}
        >
          <Home aria-hidden size={16} strokeWidth={1.8} />
          <span>{property ? `${property.home_type} · ${property.name}` : "Choose a home"}</span>
          <ChevronDown className={cn("brief-property-chevron", open && "open")} aria-hidden size={10} strokeWidth={1.8} />
        </button>

        {open && (
          <div className="brief-property-menu" id="property-menu" role="group" aria-labelledby="property-menu-label">
            <p className="brief-property-menu-label" id="property-menu-label">Your properties</p>
            <div className="brief-property-options">
              {properties.map((item) => {
                const selected = item.id === property?.id;
                return (
                  <div className={cn("brief-property-option-row", selected && "selected")} key={item.id}>
                    <button className="brief-property-option" type="button" aria-pressed={selected} onClick={() => chooseProperty(item)}>
                      <span className="brief-property-option-icon"><Home aria-hidden size={16} strokeWidth={1.8} /></span>
                      <span className="brief-property-option-copy">
                        <strong>{item.home_type} · {item.name}</strong>
                        <small>{item.address.address_line || "Address not added"}</small>
                      </span>
                      {selected && <Check className="brief-property-check" aria-hidden size={16} strokeWidth={2} />}
                    </button>
                    <button
                      className="brief-property-delete"
                      type="button"
                      aria-label={`Delete ${item.home_type} · ${item.name}`}
                      title="Delete property"
                      onClick={() => {
                        setDeleteError("");
                        setDeleteTarget({ item, withRequests: localStore.hasPropertyRepairs(item.id) });
                      }}
                    >
                      <Trash2 aria-hidden size={15} strokeWidth={1.8} />
                    </button>
                  </div>
                );
              })}
            </div>
            <Link className="brief-add-property" href="/onboarding?mode=new" prefetch={false} onClick={() => setOpen(false)}>
              <span><Plus aria-hidden size={17} strokeWidth={1.8} /></span>
              Add property
            </Link>
          </div>
        )}
      </div>
      <AccountAvatar user={user} />
      {deleteTarget && <DeleteConfirmationDialog
        title="Delete home?"
        description={<>
          <strong>{deleteTarget.item.home_type} · {deleteTarget.item.name}</strong>{" "}
          will be permanently deleted.
          {deleteTarget.withRequests && <> Deleting this home will also remove all its repair requests, reports, and photos.</>}
        </>}
        confirmLabel="Delete home"
        error={deleteError}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />}
    </header>
  );
}

export function MobileBottomNav() {
  const path = usePathname();
  const isHome = path.startsWith("/home") || path.startsWith("/repair");
  const isRequests = path.startsWith("/requests");

  return (
    <nav className="brief-bottom-nav" aria-label="Primary navigation">
      <Link className={cn("brief-nav-item", isHome && "active")} href="/home" prefetch={false} aria-current={isHome ? "page" : undefined}>
        <Home aria-hidden size={21} strokeWidth={1.8} />
        <span>Home</span>
      </Link>
      <Link className={cn("brief-nav-item", isRequests && "active")} href="/requests" prefetch={false} aria-current={isRequests ? "page" : undefined}>
        <ClipboardList aria-hidden size={21} strokeWidth={1.8} />
        <span>Requests</span>
      </Link>
    </nav>
  );
}
