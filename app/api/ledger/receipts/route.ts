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
        !Number.isSafeInteger(body.at) || (body.at as number) > Date.now() + 5 * 60 * 1000 ||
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
      if (error.code === "23505") {
        const { data: duplicate, error: duplicateReadError } = await supabase
          .from("offlinepay_incoming_claims")
          .select("id, merchant, paise, paid_at, status")
          .eq("id", body.id)
          .maybeSingle();
        if (duplicateReadError) throw duplicateReadError;
        if (!duplicate || duplicate.merchant !== body.merchant || Number(duplicate.paise) !== body.paise || Number(duplicate.paid_at) !== body.at) {
          return NextResponse.json({ error: "This receipt ID was already used with different details." }, { status: 409 });
        }
        return NextResponse.json({ saved: true, duplicate: true, status: duplicate.status });
      }
      throw error;
    }
    return NextResponse.json({ saved: true, duplicate: false, status: "pending" });
  } catch (error) {
    const supabaseError = error as { code?: string; message?: string };
    console.error("POST /api/ledger/receipts error:", supabaseError.code ?? "UNKNOWN", supabaseError.message ?? "Unknown error");
    return NextResponse.json({ error: "Could not save the pending offline receipt." }, { status: 500 });
  }
}