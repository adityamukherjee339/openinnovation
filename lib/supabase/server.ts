import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let serverClient: SupabaseClient | null = null;

export function getPublicSupabaseConfig(): { url: string; publishableKey: string } {
  return {
    url: (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim(),
    publishableKey: (
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      ""
    ).trim(),
  };
}

/**
 * Trusted server-only Supabase client using SUPABASE_SECRET_KEY.
 * Never import this module in client components.
 */
export function getServerSupabaseClient(): SupabaseClient {
  if (typeof window !== "undefined") {
    throw new Error("getServerSupabaseClient cannot be called in the browser.");
  }
  if (serverClient) return serverClient;

  const { url } = getPublicSupabaseConfig();
  const secretKey = (process.env.SUPABASE_SECRET_KEY ?? "").trim();

  if (!url || !secretKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env.local.");
  }

  serverClient = createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return serverClient;
}
