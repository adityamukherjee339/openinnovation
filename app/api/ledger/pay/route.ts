import { NextResponse } from "next/server";
import { getServerSupabaseClient } from "../../../../lib/supabase/server";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      id?: string;
      merchant?: string;
      paise?: number;
      expires?: number;
    } | null;

    if (
      !body ||
      typeof body.id !== "string" ||
      typeof body.merchant !== "string" ||
      !Number.isSafeInteger(body.paise) ||
      !Number.isSafeInteger(body.expires)
    ) {
      return NextResponse.json({ error: "This payment request is invalid." }, { status: 400 });
    }

    const supabase = getServerSupabaseClient();
    const { data, error } = await supabase.rpc("offlinepay_process_payment", {
      p_id: body.id,
      p_merchant: body.merchant,
      p_paise: body.paise,
      p_expires: body.expires,
    });

    if (error) {
      const msg = error.message;
      const clean = msg.includes(": ") ? msg.split(": ").slice(1).join(": ") : msg;
      const status = msg.includes("REPLAY_CONFLICT") ? 409 : 400;
      return NextResponse.json({ error: clean }, { status });
    }

    return NextResponse.json(data);
  } catch (err) {
    console.error("POST /api/ledger/pay error:", (err as Error).message);
    return NextResponse.json({ error: "Payment could not be completed." }, { status: 500 });
  }
}
