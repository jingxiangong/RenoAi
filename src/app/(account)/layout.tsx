import { redirect } from "next/navigation";
import { pageSession } from "@/auth";
import { LocalStoreProvider } from "@/features/account-data/context";
import { accountForSession } from "@/server/account";
import "./account.css";

export default async function AccountLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const account = accountForSession(await pageSession());
  if (!account) redirect("/login");
  return (
    <LocalStoreProvider scope={account.scope} verifiedLegacyScope={account.legacyScope}>
      {children}
    </LocalStoreProvider>
  );
}
