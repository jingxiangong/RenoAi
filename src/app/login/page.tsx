import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth, signIn } from "@/auth";
import { safeLoginCallback } from "@/lib/login-callback";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const session = await auth();
  if (session?.googleSubject) redirect("/home");

  const params = await searchParams;
  const callbackUrl = safeLoginCallback(params.callbackUrl);
  const hasError = typeof params.error === "string";
  const googleConfigured = Boolean(process.env.AUTH_GOOGLE_ID?.trim() && process.env.AUTH_GOOGLE_SECRET?.trim());

  return (
    <main className="login-page">
      <div className="login-content">
        <div className="login-brand">
          <Image
            className="login-brand-mark"
            src="/brand/renoai-mark.png"
            alt="RenoAI"
            width={56}
            height={56}
            priority
          />
          <h1>RenoAI</h1>
        </div>

        <div className="social-login-list" aria-label="Sign in options">
          {hasError && <p className="login-error">Google sign-in failed. Please try again.</p>}
          {!googleConfigured && <p className="login-error">Google sign-in is currently unavailable.</p>}
          <form
            action={async () => {
              "use server";
              await signIn("google", { redirectTo: callbackUrl });
            }}
          >
            <button className="social-login-button google" type="submit" disabled={!googleConfigured}>
              <span className="social-login-icon">
                <Image src="/brand/google.svg" alt="" width={20} height={20} />
              </span>
              <span>Sign in with Google</span>
            </button>
          </form>
          <Link className="login-privacy" href="/privacy">Privacy and your data</Link>
        </div>
      </div>
    </main>
  );
}
