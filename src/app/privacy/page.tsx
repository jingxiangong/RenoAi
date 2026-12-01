import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { retentionDays } from "@/server/storage/settings";
import styles from "./privacy.module.css";

export const metadata: Metadata = { title: "Privacy | RenoAI" };

export default async function PrivacyPage() {
  await connection();
  const contact = process.env.RENO_PRIVACY_CONTACT_EMAIL?.trim();
  const contactEmail = contact && /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(contact) ? contact : null;

  return (
    <main className={styles.page}>
      <Link href="/">RenoAI</Link>
      <h1>Privacy and your repair data</h1>

      <h2>Google sign-in</h2>
      <p>RenoAI uses your Google account identifier to associate homes and repairs with your account. It uses your email, display name and profile picture for sign-in and the account display. A session cookie keeps you signed in.</p>

      <h2>Repair details, photos and voice</h2>
      <p>RenoAI uses the home details, repair description, optional photos and your answers and edits to prepare and save your report. Include only information needed for the repair. Leave full addresses, identity documents and unrelated personal information out of descriptions and photos. Original photos may contain camera metadata such as where or when they were taken.</p>
      <p>Live analysis sends the relevant home type, repair text, answers, confirmed brief and resized copies of eligible photos to Alibaba Cloud Model Studio (Qwen). Demo mode uses preset rules and makes no Qwen calls. <a href="https://www.alibabacloud.com/help/en/model-studio/data-retention-policy">Model Studio data retention policy</a></p>
      <p>If you choose voice input, your browser’s speech recognition may send audio to its recognition service. RenoAI uses the resulting text in the description field.</p>

      <h2>Storage, deletion and sharing</h2>
      <p>Cloud records and photos are kept in private Supabase storage behind your RenoAI account. Authorized photo links expire, and a copy already downloaded or cached can remain accessible after expiry. In local Demo mode, records stay in an account-scoped cache in your browser.</p>
      <p>Cloud repairs and photos become eligible for cleanup after {retentionDays()} days without an update. You can delete individual repairs from Saved Requests. Deleting a home also deletes its linked repairs and reports and schedules their cloud photos for removal. Clearing this site’s browser data removes its local cache, including any edits still waiting to sync. Logging out ends access through your current app session. Limited usage records needed to enforce service quotas can outlast a repair.</p>
      <p>The contractor view belongs to your account. You choose who receives a printed report or PDF. Those copies can include your description, home details and photos.</p>

      {contactEmail && <>
        <h2>Privacy questions</h2>
        <p>Contact RenoAI about your data at <a href={`mailto:${contactEmail}`}>{contactEmail}</a>.</p>
      </>}
    </main>
  );
}
