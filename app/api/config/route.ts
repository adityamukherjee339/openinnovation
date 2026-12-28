import { NextResponse } from "next/server";
import { getPublicSupabaseConfig } from "../../../lib/supabase/server";

export async function GET() {
  const { url, publishableKey } = getPublicSupabaseConfig();
  if (!url || !publishableKey) {
    return NextResponse.json({ error: "Supabase config missing." }, { status: 500 });
  }
  return NextResponse.json({ url, publishableKey });
}
