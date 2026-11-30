import NextAuth from "next-auth";
import { cache } from "react";
import { customFetch } from "@auth/core";
import Google from "next-auth/providers/google";

declare module "next-auth" {
  interface Session {
    googleSubject?: string;
    googleEmailVerified?: boolean;
  }
}

declare module "@auth/core/jwt" {
  interface JWT {
    googleSubject?: string;
    googleEmailVerified?: boolean;
  }
}

const googleFetch: typeof fetch = async (...args) => {
  try {
    return await fetch(...args);
  } catch (error) {
    const code = error instanceof TypeError
      ? (error.cause as { code?: string } | undefined)?.code
      : undefined;

    if (code === "UND_ERR_CONNECT_TIMEOUT") {
      return fetch(...args);
    }

    throw error;
  }
};

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: process.env.AUTH_SECRET?.trim(),
  logger: {
    error(error) {
      const cause = error.cause as { err?: { code?: string } } | undefined;
      if (cause?.err?.code === "ERR_JWT_EXPIRED") return;
      // Auth.js errors can carry decoded profile claims or provider responses.
      console.error("RenoAI authentication failed", error.name);
    },
  },
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID?.trim(),
      clientSecret: process.env.AUTH_GOOGLE_SECRET?.trim(),
      authorization: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      userinfo: "https://openidconnect.googleapis.com/v1/userinfo",
      [customFetch]: googleFetch,
    }),
  ],
  pages: {
    signIn: "/login",
    error: "/login",
  },
  session: {
    strategy: "jwt",
  },
  callbacks: {
    jwt({ token, account, profile }) {
      if (account?.provider === "google") {
        token.googleSubject = account.providerAccountId;
        token.googleEmailVerified = profile?.email_verified === true;
      }
      return token;
    },
    session({ session, token }) {
      session.googleSubject = token.googleSubject;
      session.googleEmailVerified = token.googleEmailVerified;
      return session;
    },
  },
});

// Server Components in one render share the same verified session.
export const pageSession = cache(() => auth());
