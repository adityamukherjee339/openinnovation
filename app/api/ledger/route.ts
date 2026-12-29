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
    // Do not mask a missing claims-table migration as a healthy empty ledger.
    if (rErr) throw new Error(`Incoming claims query failed (${rErr.code ?? "unknown"}): ${rErr.message}`);

    // Reconcile claim status by exact transaction IDs, not only the newest 100
    // activity rows. This keeps older legitimate claims verified indefinitely.
    const claimIds = (receipts ?? []).map((row) => row.id as string);
    const verifiedIds = new Set<string>();
    if (claimIds.length) {
      const { data: matchingTxns, error: matchError } = await supabase
        .from("offlinepay_transactions")
        .select("id, merchant, paise")
        .in("id", claimIds);
      if (matchError) throw new Error(`Claim reconciliation failed (${matchError.code ?? "unknown"}): ${matchError.message}`);
      const claimsById = new Map((receipts ?? []).map((row) => [row.id as string, row]));
      for (const txn of matchingTxns ?? []) {
        const claim = claimsById.get(txn.id as string);
        if (claim && txn.merchant === claim.merchant && Number(txn.paise) === Number(claim.paise)) {
          verifiedIds.add(txn.id as string);
        }
      }
      if (verifiedIds.size) {
        const { error: updateError } = await supabase
          .from("offlinepay_incoming_claims")
          .update({ status: "verified" })
          .in("id", [...verifiedIds]);
        if (updateError) throw new Error(`Claim status update failed (${updateError.code ?? "unknown"}): ${updateError.message}`);
      }
    }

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
      status: verifiedIds.has(row.id as string) || row.status === "verified" ? "verified" : "pending",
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
