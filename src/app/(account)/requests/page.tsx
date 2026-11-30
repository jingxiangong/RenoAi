import { pageSession } from "@/auth";
import { AccountAvatar } from "@/components/AccountAvatar";
import { MobileBottomNav } from "@/components/MobileShell";
import { RequestList } from "@/features/requests/RequestList";

export default async function RequestsPage() {
  const session = await pageSession();
  return (
    <main className="brief-shell requests-shell">
      <header className="requests-heading">
        <div>
          <h1>Saved requests</h1>
        </div>
        <AccountAvatar className="requests-avatar" user={session?.user} />
      </header>
      <RequestList />
      <MobileBottomNav />
    </main>
  );
}
