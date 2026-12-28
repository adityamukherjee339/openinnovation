import { NextResponse } from "next/server";
import { getServerSupabaseClient } from "../../../../lib/supabase/server";

export async function POST() {
  try {
    const supabase = getServerSupabaseClient();
    const { data, error } = await supabase.rpc("offlinepay_reset_demo");
    if (error) throw new Error(error.message);
    return NextResponse.json(data);
  } catch (err) {
    console.error("POST /api/ledger/reset error:", (err as Error).message);
    return NextResponse.json({ error: "Could not reset demo wallet." }, { status: 500 });
  }
}
