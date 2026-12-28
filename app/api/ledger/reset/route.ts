import { NextResponse } from "next/server";
import { getServerSupabaseClient } from "../../../../lib/supabase/server";

export async function POST() {
  try {
    const supabase = getServerSupabaseClient();
    const { data, error } = await supabase.rpc("offlinepay_reset_demo");
    if (error) throw new Error(error.message);
    return NextResponse.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown Supabase reset error.";
    console.error("POST /api/ledger/reset error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
