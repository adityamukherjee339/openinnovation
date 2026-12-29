import { NextResponse } from "next/server";
import { getServerSupabaseClient } from "../../../../lib/supabase/server";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      id?: string; merchant?: string; paise?: number; at?: number;
    } | null;

    if (!body || typeof body.id !== "string" || !/^[a-f0-9]{32}$/.test(body.id) ||
        body.merchant !== "Gupta Store" || !Number.isSafeInteger(body.paise) ||
        (body.paise as number) < 100 || (body.paise as number) > 100000000 ||
        !Number.isSafeInteger(body.at) || (body.at as number) > Date.now() + 60000 ||
        Date.now() - (body.at as number) > 24 * 60 * 60 * 1000) {
      return NextResponse.json({ error: "This offline receipt is invalid." }, { status: 400 });
    }

    const supabase = getServerSupabaseClient();
    const { data: existing, error: readError } = await supabase
      .from("offlinepay_incoming_claims").select("id, merchant, paise, paid_at, status").eq("id", body.id).maybeSingle();
    if (readError) throw readError;
    if (existing) {
      if (existing.merchant !== body.merchant || Number(existing.paise) !== body.paise || Number(existing.paid_at) !== body.at) {
        return NextResponse.json({ error: "This receipt ID was already used with different details." }, { status: 409 });
      }
      return NextResponse.json({ saved: true, duplicate: true, status: existing.status });
    }

    const { error } = await supabase.from("offlinepay_incoming_claims").insert({
      id: body.id, merchant: body.merchant, paise: body.paise, paid_at: body.at, status: "pending",
    });
    if (error) {
      if (error.code === "23505") return NextResponse.json({ saved: true, duplicate: true, status: "pending" });
      throw error;
    }
    return NextResponse.json({ saved: true, duplicate: false, status: "pending" });
  } catch (error) {
    console.error("POST /api/ledger/receipts error:", (error as Error).message);
    return NextResponse.json({ error: "Could not save the pending offline receipt." }, { status: 500 });
  }
}