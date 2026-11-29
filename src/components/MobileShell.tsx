"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, ChevronDown, Home, Plus, Trash2, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocalStore } from "@/features/account-data/context";
import { cn } from "@/lib/utils";
import type { Property } from "@/schemas/property.schema";

export type MobileAccountUser = { name?: string | null; email?: string | null; image?: string | null };

export function AccountAvatar({ user, className = "brief-avatar", href = "/settings" }: { user?: MobileAccountUser; className?: string; href?: string | null }) {
  const initial = user?.name?.trim().charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase();
  const content = user?.image
    // eslint-disable-next-line @next/next/no-img-element -- The provider avatar loads with no referrer and through no app cache.
    ? <img src={user.image} alt="" referrerPolicy="no-referrer" />
    : initial
      ? <span aria-hidden>{initial}</span>
      : <UserRound aria-hidden size={18} strokeWidth={1.8} />;

  return href
    ? <Link className={className} href={href} aria-label="Open settings">{content}</Link>
    : <span className={className}>{content}</span>;
}

export function MobileHeader({ user }: { user?: MobileAccountUser }) {
  const localStore = useLocalStore();
  const [property, setProperty] = useState<Property>();
  const [properties, setProperties] = useState<Property[]>([]);
  const [open, setOpen] = useState(false);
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
    if (!open) return;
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
  }, [open]);

  function chooseProperty(item: Property) {
    localStore.selectProperty(item.id);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function deleteProperty(item: Property) {
    const reason = localStore.propertyDeleteReason(item.id);
    if (reason) {
      setDeleteError(reason);
      return;
    }
    if (!window.confirm(`Delete ${item.home_type} · ${item.name}? This cannot be undone.`)) return;
    setDeleteError(localStore.deleteProperty(item.id) ?? "");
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
          onClick={() => { setDeleteError(""); setOpen((value) => !value); }}
        >
          <Home aria-hidden size={16} strokeWidth={1.8} />
          <span>{property ? `${property.home_type} · ${property.name}` : "My Home"}</span>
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
                      onClick={() => deleteProperty(item)}
                    >
                      <Trash2 aria-hidden size={15} strokeWidth={1.8} />
                    </button>
                  </div>
                );
              })}
            </div>
            {deleteError && <p className="brief-property-menu-label" role="alert">{deleteError}</p>}
            <Link className="brief-add-property" href="/onboarding?mode=new" onClick={() => setOpen(false)}>
              <span><Plus aria-hidden size={17} strokeWidth={1.8} /></span>
              Add property
            </Link>
          </div>
        )}
      </div>
      <AccountAvatar user={user} />
    </header>
  );
}

export function MobileBottomNav() {
  const path = usePathname();
  const isHome = path.startsWith("/home") || path.startsWith("/repair");
  const isRequests = path.startsWith("/requests");

  return (
    <nav className="brief-bottom-nav" aria-label="Primary navigation">
      <Link className={cn("brief-nav-item", isHome && "active")} href="/home">
        <span className="brief-nav-icon home" aria-hidden />
        <span>Home</span>
        {isHome && <i className="brief-nav-underline" aria-hidden />}
      </Link>
      <Link className={cn("brief-nav-item", isRequests && "active")} href="/requests">
        <span className="brief-nav-icon requests" aria-hidden />
        <span>Requests</span>
        {isRequests && <i className="brief-nav-underline" aria-hidden />}
      </Link>
    </nav>
  );
}
