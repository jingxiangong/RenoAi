import Link from "next/link";
import { UserRound } from "lucide-react";
import { cn } from "@/lib/utils";

export type AccountUser = { name?: string | null; email?: string | null; image?: string | null };

export function AccountAvatar({ user, className, href = "/settings" }: { user?: AccountUser; className?: string; href?: string | null }) {
  const initial = user?.name?.trim().charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase();
  const avatarClass = cn("account-avatar", className);
  const content = user?.image
    // eslint-disable-next-line @next/next/no-img-element -- The provider avatar bypasses the shared app cache.
    ? <img src={user.image} alt="" referrerPolicy="no-referrer" />
    : initial
      ? <span aria-hidden>{initial}</span>
      : <UserRound aria-hidden size={18} strokeWidth={1.8} />;

  return href
    ? <Link className={avatarClass} href={href} prefetch={false} aria-label="Open settings">{content}</Link>
    : <span className={avatarClass}>{content}</span>;
}
