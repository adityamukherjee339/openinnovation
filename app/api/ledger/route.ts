import { NextResponse } from "next/server";
import { getServerSupabaseClient } from "../../../lib/supabase/server";

export async function GET() {
  try {
    const supabase = getServerSupabaseClient();
    const [{ data: wallets, error: wErr }, { data: txns, error: tErr }, { data: receipts, error: rErr }] = await Promise.all([
      supabase.from("offlinepay_wallets").select("account_id, balance_paise"),
      supabase
        .from("offlinepay_transactions")
        .select("id, v, merchant, paise, status, sync_status, expires_at, created_at")
        .order("created_at", { ascending: false })
        .limit(100),
      supabase.from("offlinepay_incoming_claims").select("id, merchant, paise, paid_at, status, created_at").order("created_at", { ascending: false }).limit(100),
    ]);

    if (wErr) throw new Error(wErr.message);
    if (tErr) throw new Error(tErr.message);
    // Preserve the existing ledger until the additive claims-table migration is run.
    if (rErr && rErr.code !== "42P01" && rErr.code !== "PGRST205") throw new Error(rErr.message);

    const customer = Number(
      wallets?.find((w) => w.account_id === "customer")?.balance_paise ?? 100000
    );
    const merchant = Number(
      wallets?.find((w) => w.account_id === "merchant")?.balance_paise ?? 0
    );

    const formattedTxns = (txns ?? []).map((row) => ({
      v: Number(row.v ?? 1),
      id: row.id as string,
      merchant: row.merchant as string,
      paise: Number(row.paise),
      expires: Number(row.expires_at),
      at: new Date(row.created_at as string).getTime(),
      status: (row.status as "completed") ?? "completed",
      syncStatus: (row.sync_status as string) ?? "synced",
    }));

    const incomingReceipts = (receipts ?? []).map((row) => ({
      v: 1,
      kind: "offlinepay-receipt",
      id: row.id as string,
      merchant: row.merchant as string,
      paise: Number(row.paise),
      at: Number(row.paid_at),
      status: row.status as "pending" | "verified",
    }));

    return NextResponse.json({ customer, merchant, txns: formattedTxns, incomingReceipts });
  } catch (err) {
    console.error("GET /api/ledger error:", (err as Error).message);
    return NextResponse.json(
      { error: "Could not fetch shared ledger from Supabase." },
      { status: 500 }
    );
  }
}
