export type Role = "customer" | "merchant";
export type Request = { v: 1; id: string; merchant: string; paise: number; expires: number };
export type Txn = Request & { at: number; status: "completed"; syncStatus: "pending" };
export type Ledger = { customer: number; merchant: number; txns: Txn[] };

const DB_NAME = "offlinepay-local";
const DB_VERSION = 1;
const STORE = "state";
const STATE_KEY = "demo-ledger";
const LEGACY_KEY = "offlinepay-demo";

export const fresh = (): Ledger => ({ customer: 100000, merchant: 0, txns: [] });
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

function readState(db: IDBDatabase): Promise<Ledger | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(STATE_KEY);
    request.onsuccess = () => resolve(request.result as Ledger | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function load(): Promise<Ledger> {
  const db = await openDB();
  try {
    const stored = await readState(db);
    if (stored && Number.isSafeInteger(stored.customer) && Number.isSafeInteger(stored.merchant) && Array.isArray(stored.txns)) return stored;
    // One-time migration from the first prototype's localStorage ledger.
    let migrated = fresh();
    try {
      const old = localStorage.getItem(LEGACY_KEY);
      if (old) {
        const parsed = JSON.parse(old) as Ledger;
        if (Number.isSafeInteger(parsed.customer) && Number.isSafeInteger(parsed.merchant) && Array.isArray(parsed.txns)) migrated = parsed;
      }
    } catch { /* Ignore malformed legacy data and initialize a clean demo wallet. */ }
    await save(migrated);
    return migrated;
  } finally { db.close(); }
}

export async function save(ledger: Ledger): Promise<void> {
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

/** Atomic local demo settlement. It is not issuer-backed money or a secure offline-value protocol. */
export async function pay(r: Request): Promise<Txn> {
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
        store.put({ customer: ledger.customer - r.paise, merchant: ledger.merchant + r.paise, txns: [completed, ...ledger.txns] }, STATE_KEY);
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