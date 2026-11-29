"use client";

import Link from "next/link";
import Image from "next/image";
import { LogOut } from "lucide-react";
import { signOutAction } from "@/app/actions/auth";

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="shell">
      <header className="topbar">
        <Link className="brand" href="/home"><Image className="brand-mark" src="/brand/renoai-mark.png" alt="" width={34} height={34}/> RenoAI</Link>
        <div className="topbar-actions">
          <form action={signOutAction}>
            <button className="signout-button" type="submit" aria-label="Sign out" title="Sign out"><LogOut size={17}/></button>
          </form>
        </div>
      </header>
      <main className="main">{children}</main>
    </div>
  );
}
