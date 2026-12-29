import { createClient } from "@supabase/supabase-js";

export type Role = "customer" | "merchant";
export type Request = { v: 1; id: string; merchant: string; paise: number; expires: number };
export type Txn = Request & { at: number; status: "completed"; syncStatus: "pending" | "synced" };
export type IncomingReceipt = {
  v: 1;
  kind: "offlinepay-receipt";
  id: string;
  merchant: string;
  paise: number;
  at: number;
  status: "pending" | "verified";
  storageState?: "local" | "server";
  uploadError?: string;
};
export type Ledger = { customer: number; merchant: number; txns: Txn[]; incomingReceipts?: IncomingReceipt[]; syncMode?: "synced" | "local" };

const DB_NAME = "offlinepay-local";
const DB_VERSION = 1;
const STORE = "state";
const STATE_KEY = "demo-ledger";
const LEGACY_KEY = "offlinepay-demo";

export const fresh = (): Ledger => ({ customer: 100000, merchant: 0, txns: [], syncMode: "local" });
export const inr = (p: number) => (p / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });

function openDB(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser does not support IndexedDB."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local wallet storage."));
  });
}

async function syncPendingIncomingReceipts(local: Ledger): Promise<{
  uploadedIds: Set<string>;
  rejectedErrors: Map<string, string>;
}> {
  const uploadedIds = new Set<string>();
  const rejectedErrors = new Map<string, string>();
  for (const receipt of local.incomingReceipts ?? []) {
    try {
      const res = await fetch("/api/ledger/receipts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: receipt.id, merchant: receipt.merchant, paise: receipt.paise, at: receipt.at }),
      });
      const result = await res.json().catch(() => null) as { saved?: boolean; error?: string } | null;
      if (!res.ok || result?.saved !== true) {
        const errMsg = result?.error ?? `Receipt upload failed (HTTP ${res.status}).`;
        console.warn("Offline receipt upload rejected:", receipt.id, res.status, errMsg);
        rejectedErrors.set(receipt.id, errMsg);
        // A malformed/expired receipt must not block later valid receipts.
        // Stop only for server failures; transient connectivity is handled below.
        if (res.status >= 500) break;
        continue;
      }
      // A successful insert or idempotent duplicate response is the server's
      // acknowledgement that this receipt is durable outside IndexedDB.
      uploadedIds.add(receipt.id);
    } catch (error) {
      console.warn("Offline receipt upload could not reach the server:", receipt.id, error);
      break;
    }
  }
  return { uploadedIds, rejectedErrors };
}

export function createPaymentReceipt(txn: Txn): IncomingReceipt {
  return { v: 1, kind: "offlinepay-receipt", id: txn.id, merchant: txn.merchant, paise: txn.paise, at: txn.at, status: "pending" };
}

export function parsePaymentReceipt(text: string): IncomingReceipt {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("This is not an OfflinePay payment confirmation QR."); }
  if (!raw || typeof raw !== "object") throw new Error("This payment confirmation is invalid.");
  const r = raw as Partial<IncomingReceipt>;
  if (r.v !== 1 || r.kind !== "offlinepay-receipt" || typeof r.id !== "string" || !/^[a-f0-9]{32}$/.test(r.id) ||
      typeof r.merchant !== "string" || r.merchant.trim().length < 2 || r.merchant.length > 80 ||
      !Number.isSafeInteger(r.paise) || (r.paise as number) < 100 || (r.paise as number) > 100000000 ||
      !Number.isSafeInteger(r.at) || (r.at as number) > Date.now() + 5 * 60_000 || Date.now() - (r.at as number) > 24 * 60 * 60_000) {
    throw new Error("This payment confirmation is invalid or too old.");
  }
  return { v: 1, kind: "offlinepay-receipt", id: r.id, merchant: r.merchant, paise: r.paise as number, at: r.at as number, status: "pending", storageState: "local" };
}

export async function saveIncomingReceipt(receipt: IncomingReceipt, knownIds: Set<string> = new Set()): Promise<void> {
  const local = await loadLocal();
  const existing = local.incomingReceipts ?? [];
  if (knownIds.has(receipt.id) || existing.some((item) => item.id === receipt.id) || local.txns.some((item) => item.id === receipt.id)) {
    throw new Error("Duplicate confirmation rejected: this payment is already recorded.");
  }
  const localReceipt: IncomingReceipt = { ...receipt, storageState: "local" };
  delete localReceipt.uploadError;
  await writeLocalState({ ...local, incomingReceipts: [localReceipt, ...existing], syncMode: "local" });
}

function readState(db: IDBDatabase): Promise<Ledger | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(STATE_KEY);
    request.onsuccess = () => resolve(request.result as Ledger | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function writeLocalState(ledger: Ledger): Promise<void> {
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(ledger, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Could not save wallet data."));
      tx.onabort = () => reject(tx.error ?? new Error("Wallet storage transaction was aborted."));
    });
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel("offlinepay-ledger");
      channel.postMessage({ type: "ledger-updated" });
      channel.close();
    }
  } finally { db.close(); }
}

async function loadLocal(): Promise<Ledger> {
  const db = await openDB();
  try {
    const stored = await readState(db);
    if (stored && Number.isSafeInteger(stored.customer) && Number.isSafeInteger(stored.merchant) && Array.isArray(stored.txns)) return stored;
    let migrated = fresh();
    try {
      const old = localStorage.getItem(LEGACY_KEY);
      if (old) {
        const parsed = JSON.parse(old) as Ledger;
        if (Number.isSafeInteger(parsed.customer) && Number.isSafeInteger(parsed.merchant) && Array.isArray(parsed.txns)) migrated = parsed;
      }
    } catch { /* Ignore malformed legacy data and initialize a clean demo wallet. */ }
    await writeLocalState(migrated);
    return migrated;
  } finally { db.close(); }
}

async function syncPendingOfflineTxns(local: Ledger): Promise<void> {
  const pending = local.txns.filter((t) => t.syncStatus === "pending");
  if (!pending.length) return;

  for (const item of pending) {
    try {
      const res = await fetch("/api/ledger/pay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          merchant: item.merchant,
          paise: item.paise,
          expires: item.expires,
        }),
      });
      if (res.ok) {
        item.syncStatus = "synced";
      }
    } catch {
      break;
    }
  }
}

let loadInFlight: Promise<Ledger> | null = null;
let loadQueued = false;

export function load(): Promise<Ledger> {
  if (loadInFlight) {
    loadQueued = true;
    return loadInFlight;
  }
  loadInFlight = (async () => {
    let result = await loadLedger();
    while (loadQueued) {
      loadQueued = false;
      result = await loadLedger();
    }
    return result;
  })().finally(() => {
    loadInFlight = null;
  });
  return loadInFlight;
}

async function loadLedger(): Promise<Ledger> {
  const local = await loadLocal();
  let latestAvailable = local;

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ...local, syncMode: "local" };
  }

  try {
    await syncPendingOfflineTxns(local);
    const { uploadedIds: uploadedReceiptIds, rejectedErrors } = await syncPendingIncomingReceipts(local);
    // Persist the server acknowledgement immediately. A later GET failure must
    // not cause already-uploaded receipts to remain queued in IndexedDB.
    let afterUpload = await loadLocal();
    if (uploadedReceiptIds.size > 0 || rejectedErrors.size > 0) {
      let localChanged = false;
      const nextReceipts = (afterUpload.incomingReceipts ?? [])
        .filter((item) => {
          if (uploadedReceiptIds.has(item.id)) {
            localChanged = true;
            return false;
          }
          return true;
        })
        .map((item) => {
          const err = rejectedErrors.get(item.id);
          if (err && item.uploadError !== err) {
            localChanged = true;
            return { ...item, uploadError: err };
          }
          return item;
        });
      if (localChanged) {
        afterUpload = { ...afterUpload, incomingReceipts: nextReceipts };
        await writeLocalState(afterUpload);
      }
    }
    latestAvailable = afterUpload;
    const res = await fetch("/api/ledger", { cache: "no-store" });
    if (!res.ok) return { ...afterUpload, syncMode: "local" };
    const remote = (await res.json()) as Ledger;
    if (Number.isSafeInteger(remote.customer) && Number.isSafeInteger(remote.merchant) && Array.isArray(remote.txns)) {
      // Re-read IndexedDB after the network request so a receipt or offline payment
      // saved while the request was in flight is not overwritten by an old snapshot.
      const latestLocal = await loadLocal();
      const verifiedTxns = new Map(remote.txns.map((item) => [item.id, item]));
      const serverReceipts = Array.isArray(remote.incomingReceipts) ? remote.incomingReceipts : [];
      const serverReceiptIds = new Set(serverReceipts.map((item) => item.id));
      // Keep only claims not yet acknowledged by Supabase in IndexedDB. Once
      // the server has the claim, the server copy is the durable source of truth.
      const unuploadedLocalReceipts = (latestLocal.incomingReceipts ?? []).filter((item) => !serverReceiptIds.has(item.id));
      const allReceipts = new Map<string, IncomingReceipt>();
      // Keep newly queued local scans visible ahead of older server claims.
      for (const item of unuploadedLocalReceipts) allReceipts.set(item.id, item);
      for (const item of serverReceipts) allReceipts.set(item.id, item);
      const incomingReceipts = [...allReceipts.values()].map((item) => {
        const match = verifiedTxns.get(item.id);
        const verified =
          item.status === "verified" ||
          (!!match && match.merchant === item.merchant && match.paise === item.paise);
        return {
          ...item,
          status: verified ? "verified" as const : "pending" as const,
          storageState: serverReceiptIds.has(item.id) ? "server" as const : "local" as const,
        };
      });
      // Never discard a local payment that the server has not acknowledged.
      const pendingTxns = latestLocal.txns.filter((item) =>
        item.syncStatus === "pending" && !verifiedTxns.has(item.id)
      );
      const synchronized: Ledger = {
        ...remote,
        // A stale local customer transaction must never freeze the merchant's
        // server-authoritative balance on a shared browser.
        ...(pendingTxns.length ? { customer: latestLocal.customer } : {}),
        txns: [...pendingTxns, ...remote.txns],
        incomingReceipts,
        syncMode: pendingTxns.length || unuploadedLocalReceipts.length ? "local" : "synced",
      };
      // Avoid broadcasting an unchanged snapshot: the page listens to this channel
      // and would otherwise trigger another load indefinitely.
      const localCache: Ledger = {
        ...synchronized,
        // Server-acknowledged receipts are no longer duplicated in IndexedDB.
        incomingReceipts: unuploadedLocalReceipts,
      };
      if (JSON.stringify(latestLocal) !== JSON.stringify(localCache)) {
        await writeLocalState(localCache);
      }
      return synchronized;
    }
  } catch {
    // Offline or unreachable: preserve local IndexedDB state.
  }

  return { ...latestAvailable, syncMode: "local" };
}

export async function save(ledger: Ledger): Promise<void> {
  let next: Ledger = { ...ledger, syncMode: "local" };
  if (ledger.txns.length === 0 && ledger.customer === 100000 && ledger.merchant === 0) {
    if (typeof navigator === "undefined" || navigator.onLine) {
      let response: Response;
      try {
        response = await fetch("/api/ledger/reset", { method: "POST" });
      } catch {
        throw new Error("Could not reach Supabase. The demo wallet was not reset.");
      }

      const result = await response.json().catch(() => null) as {
        error?: string;
        customer?: number;
        merchant?: number;
      } | null;

      if (!response.ok || result?.customer !== 100000 || result?.merchant !== 0) {
        throw new Error(result?.error ?? "Supabase could not reset the demo wallet. Please try again.");
      }

      next = { ...next, syncMode: "synced" };
    }
  }
  await writeLocalState(next);
}

export function newRequest(paise: number): Request {
  if (!Number.isSafeInteger(paise) || paise < 100 || paise > 100000000) throw new Error("Enter an amount between ₹1 and ₹10,00,000.");
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  return { v: 1, id, merchant: "Gupta Store", paise, expires: Date.now() + 5 * 60_000 };
}

export function parseRequest(text: string): Request {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("This isn’t an OfflinePay QR."); }
  if (!raw || typeof raw !== "object") throw new Error("This isn’t an OfflinePay QR.");
  const r = raw as Partial<Request>;
  if (r.v !== 1 || typeof r.id !== "string" || !/^[a-f0-9]{32}$/.test(r.id) ||
      typeof r.merchant !== "string" || r.merchant.trim().length < 2 || r.merchant.length > 80 ||
      !Number.isSafeInteger(r.paise) || (r.paise as number) < 100 || (r.paise as number) > 100000000 ||
      !Number.isSafeInteger(r.expires)) throw new Error("This payment request is invalid.");
  if ((r.expires as number) < Date.now()) throw new Error("This request expired. Ask the merchant for a new QR.");
  if ((r.expires as number) > Date.now() + 6 * 60_000) throw new Error("This request has an invalid expiry time.");
  return r as Request;
}

async function payOfflineLocal(r: Request): Promise<Txn> {
  const db = await openDB();
  try {
    return await new Promise<Txn>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const get = store.get(STATE_KEY);
      let completed: Txn | undefined;
      get.onsuccess = () => {
        const ledger = (get.result as Ledger | undefined) ?? fresh();
        if (ledger.txns.some((item) => item.id === r.id)) {
          tx.abort();
          reject(new Error("Replay rejected: this request was already paid."));
          return;
        }
        if (r.expires < Date.now()) {
          tx.abort();
          reject(new Error("This request expired. Ask the merchant for a new QR."));
          return;
        }
        if (ledger.customer < r.paise) {
          tx.abort();
          reject(new Error("Not enough wallet balance."));
          return;
        }
        completed = { ...r, at: Date.now(), status: "completed", syncStatus: "pending" };
        store.put({
          customer: ledger.customer - r.paise,
          merchant: ledger.merchant + r.paise,
          txns: [completed, ...ledger.txns],
          incomingReceipts: ledger.incomingReceipts ?? [],
          syncMode: "local",
        }, STATE_KEY);
      };
      tx.oncomplete = () => {
        if (completed) {
          if (typeof BroadcastChannel !== "undefined") {
            const channel = new BroadcastChannel("offlinepay-ledger");
            channel.postMessage({ type: "ledger-updated" });
            channel.close();
          }
          resolve(completed);
        } else reject(new Error("Payment could not be completed."));
      };
      tx.onerror = () => reject(tx.error ?? new Error("Payment storage failed."));
      tx.onabort = () => { /* The validation path already rejects with a useful message. */ };
    });
  } finally { db.close(); }
}

export async function pay(r: Request): Promise<Txn> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return payOfflineLocal(r);
  }

  let res: Response;
  try {
    res = await fetch("/api/ledger/pay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: r.id,
        merchant: r.merchant,
        paise: r.paise,
        expires: r.expires,
      }),
    });
  } catch {
    // Network unreachable: record locally as pending offline payment.
    return payOfflineLocal(r);
  }

  const data = (await res.json().catch(() => null)) as {
    error?: string;
    txn?: Txn;
    customer?: number;
    merchant?: number;
  } | null;

  if (!res.ok || !data?.txn) {
    throw new Error(data?.error ?? "Payment could not be completed.");
  }

  // Sync local IndexedDB snapshot immediately with authoritative server state
  const local = await loadLocal();
  const nextTxns = [data.txn, ...local.txns.filter((t) => t.id !== data.txn!.id)];
  await writeLocalState({
    customer: Number.isSafeInteger(data.customer) ? (data.customer as number) : local.customer,
    merchant: Number.isSafeInteger(data.merchant) ? (data.merchant as number) : local.merchant,
    txns: nextTxns,
    incomingReceipts: local.incomingReceipts ?? [],
    syncMode: "synced",
  });

  return data.txn;
}

export function subscribeLedger(onUpdate: () => void): () => void {
  let cancelled = false;
  let cleanupChannel: (() => void) | undefined;

  const handleOnline = () => onUpdate();
  const handleVisibility = () => {
    if (document.visibilityState === "visible") onUpdate();
  };
  window.addEventListener("online", handleOnline);
  document.addEventListener("visibilitychange", handleVisibility);
  // Realtime is the fast path; polling keeps two devices fresh if a Realtime
  // subscription is unavailable or the browser temporarily drops the channel.
  const pollId = window.setInterval(() => {
    if (document.visibilityState === "visible" && navigator.onLine) onUpdate();
  }, 5000);

  const setupRealtime = async () => {
    try {
      const res = await fetch("/api/config");
      if (!res.ok || cancelled) return;
      const { url, publishableKey } = (await res.json()) as { url: string; publishableKey: string };
      if (!url || !publishableKey || cancelled) return;

      const supabase = createClient(url, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const channel = supabase
        .channel("offlinepay-shared-sync")
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "offlinepay_wallets" },
          () => onUpdate()
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "offlinepay_transactions" },
          () => onUpdate()
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "offlinepay_incoming_claims" },
          () => onUpdate()
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            onUpdate();
          }
        });

      cleanupChannel = () => {
        void supabase.removeChannel(channel);
      };
    } catch {
      // Realtime unavailable; focus/online listeners remain active.
    }
  };

  void setupRealtime();

  return () => {
    cancelled = true;
    window.removeEventListener("online", handleOnline);
    document.removeEventListener("visibilitychange", handleVisibility);
    window.clearInterval(pollId);
    cleanupChannel?.();
  };
}
