"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import Scanner from "../components/Scanner";
import { DemoTransport, isWebBluetoothAvailable, WebBluetoothTransport } from "../lib/transport";
import {
  fresh,
  inr,
  load,
  newRequest,
  parseRequest,
  pay,
  createPaymentReceipt,
  parsePaymentReceipt,
  saveIncomingReceipt,
  save,
  subscribeLedger,
  type IncomingReceipt,
  type Ledger,
  type Request,
  type Role,
  type Txn,
} from "../lib/ledger";

type Tab = "home" | "activity" | "wallet" | "profile";
type Step = "dashboard" | "scan" | "connecting" | "confirm" | "success" | "receive" | "receive-scan" | "transfer";

type BankTransfer = {
  id: string;
  direction: "bank_to_wallet" | "wallet_to_bank";
  role: Role;
  paise: number;
  at: number;
  bankLabel: string;
};

type BankUiState = {
  customerBankPaise: number;
  customerTopUpPaise: number;
  merchantBankPaise: number;
  merchantSettledPaise: number;
  transfers: BankTransfer[];
};

type IconName =
  | "home"
  | "activity"
  | "wallet"
  | "user"
  | "scan"
  | "arrow"
  | "plus"
  | "bluetooth"
  | "wifi"
  | "shield"
  | "clock"
  | "store"
  | "refresh"
  | "bank"
  | "eye"
  | "eyeOff"
  | "arrowDown"
  | "arrowUp"
  | "swap"
  | "check"
  | "chevron";

const BANK_UI_KEY = "offlinepay-ui-bank-v1";

const BANK_META: Record<Role, { name: string; short: string; masked: string; ifsc: string; holder: string }> = {
  customer: {
    name: "State Bank of India",
    short: "SBI",
    masked: "•••• 4821",
    ifsc: "SBIN0004821",
    holder: "Rahul Sharma",
  },
  merchant: {
    name: "HDFC Bank",
    short: "HDFC",
    masked: "•••• 9012",
    ifsc: "HDFC0009012",
    holder: "Gupta Store",
  },
};

function defaultBankUi(): BankUiState {
  return {
    customerBankPaise: 1000000, // ₹10,000.00
    customerTopUpPaise: 0,
    merchantBankPaise: 2500000, // ₹25,000.00
    merchantSettledPaise: 0,
    transfers: [],
  };
}

function loadBankUi(): BankUiState {
  if (typeof window === "undefined") return defaultBankUi();
  try {
    const raw = window.localStorage.getItem(BANK_UI_KEY);
    if (!raw) return defaultBankUi();
    const parsed = JSON.parse(raw) as Partial<BankUiState>;
    if (
      !Number.isSafeInteger(parsed.customerBankPaise) ||
      !Number.isSafeInteger(parsed.customerTopUpPaise) ||
      !Number.isSafeInteger(parsed.merchantBankPaise) ||
      !Number.isSafeInteger(parsed.merchantSettledPaise) ||
      !Array.isArray(parsed.transfers)
    ) {
      return defaultBankUi();
    }
    return {
      customerBankPaise: Math.max(0, parsed.customerBankPaise as number),
      customerTopUpPaise: Math.max(0, parsed.customerTopUpPaise as number),
      merchantBankPaise: Math.max(0, parsed.merchantBankPaise as number),
      merchantSettledPaise: Math.max(0, parsed.merchantSettledPaise as number),
      transfers: parsed.transfers,
    };
  } catch {
    return defaultBankUi();
  }
}

function saveBankUi(state: BankUiState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BANK_UI_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted demo browsers.
  }
}

function makeTransferRef(): string {
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `OP${Date.now().toString(36).slice(-4).toUpperCase()}${rand}`;
}

function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    home: (
      <>
        <path d="m3 10 9-7 9 7" />
        <path d="M5 9v11h14V9M9 20v-6h6v6" />
      </>
    ),
    activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
    wallet: (
      <>
        <rect x="3" y="5" width="18" height="15" rx="3" />
        <path d="M3 9h18M16 14h2" />
      </>
    ),
    user: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </>
    ),
    scan: <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M7 12h10M7 15h5" />,
    arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
    plus: <path d="M12 5v14M5 12h14" />,
    bluetooth: <path d="m7 7 10 10-5 4V3l5 4L7 17" />,
    wifi: (
      <>
        <path d="M5 9a11 11 0 0 1 14 0M8 12a6 6 0 0 1 8 0M11 16a2 2 0 0 1 2 0" />
        <path d="M12 20h.01" />
      </>
    ),
    shield: (
      <>
        <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" />
        <path d="m9 12 2 2 4-4" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    store: <path d="M3 10h18l-2-6H5l-2 6ZM5 10v10h14V10M9 20v-6h6v6" />,
    refresh: (
      <>
        <path d="M20 7v5h-5M4 17v-5h5" />
        <path d="M5.5 9A7 7 0 0 1 18 6l2 1M4 17l2 1a7 7 0 0 0 12.5-3" />
      </>
    ),
    bank: (
      <>
        <path d="M3 9.5 12 4l9 5.5" />
        <path d="M4 10v8M9 10v8M15 10v8M20 10v8" />
        <path d="M2 20h20M3 9.5h18" />
      </>
    ),
    eye: (
      <>
        <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
        <circle cx="12" cy="12" r="2.8" />
      </>
    ),
    eyeOff: (
      <>
        <path d="M10.6 5.6A10.6 10.6 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17.5 17.5 0 0 1-3.2 4.1" />
        <path d="M6.6 6.7C3.8 8.6 2 12 2 12s3.5 6.5 10 6.5c1.7 0 3.2-.4 4.6-1.1" />
        <path d="m3 3 18 18" />
      </>
    ),
    arrowDown: <path d="M12 5v14M6 13l6 6 6-6" />,
    arrowUp: <path d="M12 19V5M6 11l6-6 6 6" />,
    swap: <path d="M7 16V4m0 0-3 3m3-3 3 3M17 8v12m0 0-3-3m3 3 3-3" />,
    check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
    chevron: <path d="m9 6 6 6-6 6" />,
  };

  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function BrandMark() {
  return (
    <span className="brand-mark">
      <span>o</span>
    </span>
  );
}

type FeedEntry =
  | { kind: "txn"; id: string; at: number; paise: number; txn: Txn }
  | { kind: "transfer"; id: string; at: number; paise: number; transfer: BankTransfer };

export default function App() {
  const [role, setRole] = useState<Role | null>(null);
  const [ledger, setLedger] = useState<Ledger>(fresh());
  const [bankUi, setBankUi] = useState<BankUiState>(defaultBankUi());
  const [tab, setTab] = useState<Tab>("home");
  const [step, setStep] = useState<Step>("dashboard");
  const [request, setRequest] = useState<Request | null>(null);
  const [txn, setTxn] = useState<Txn | null>(null);
  const [amount, setAmount] = useState("350");
  const [transferAmount, setTransferAmount] = useState("500");
  const [completedTransfer, setCompletedTransfer] = useState<BankTransfer | null>(null);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [showBalance, setShowBalance] = useState(true);
  const [bleAvailable, setBleAvailable] = useState(false);
  const [connectionLabel, setConnectionLabel] = useState("Not connected");

  useEffect(() => {
    setBleAvailable(isWebBluetoothAvailable());
    setRole(sessionStorage.getItem("role") as Role | null);
    setBankUi(loadBankUi());
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch(() => {
        // The app remains usable online if service-worker registration is unavailable.
      });
    }
    let mounted = true;
    const sync = () => {
      void load()
        .then((next) => {
          if (mounted) setLedger(next);
        })
        .catch((error) => {
          if (mounted) setMessage((error as Error).message);
        });
    };
    sync();
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("offlinepay-ledger") : null;
    channel?.addEventListener("message", sync);
    const unsubscribeRealtime = subscribeLedger(sync);
    window.addEventListener("storage", sync);
    window.addEventListener("focus", sync);
    return () => {
      mounted = false;
      channel?.close();
      unsubscribeRealtime();
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", sync);
    };
  }, [role]);

  const connectDemo = async () => {
    try {
      setConnectionLabel("Starting simulated transport…");
      await new DemoTransport().connect();
      setConnectionLabel("Demo transport connected");
      setStep("confirm");
    } catch (error) {
      setMessage((error as Error).message);
    }
  };

  const connectBluetooth = async () => {
    const transport = new WebBluetoothTransport();
    try {
      setConnectionLabel("Waiting for Bluetooth device selection…");
      await transport.connect();
      setConnectionLabel("Compatible BLE peripheral connected");
      setStep("confirm");
    } catch (error) {
      setConnectionLabel("Bluetooth connection not established");
      setMessage((error as Error).message);
      await transport.disconnect().catch(() => undefined);
    }
  };

  const login = (nextRole: Role | null) => {
    if (nextRole) sessionStorage.setItem("role", nextRole);
    else sessionStorage.removeItem("role");
    setRole(nextRole);
    setTab("home");
    setStep("dashboard");
    setRequest(null);
    setTxn(null);
    setCompletedTransfer(null);
    setMessage("");
  };

  const accept = useCallback(async (raw: string) => {
    try {
      const storedRole = typeof window !== "undefined" ? sessionStorage.getItem("role") : null;
      const activeRole: Role | null =
        storedRole === "customer" || storedRole === "merchant" ? storedRole : role;

      let isPaymentReceipt = false;
      try {
        const payload: unknown = JSON.parse(raw);
        isPaymentReceipt =
          !!payload &&
          typeof payload === "object" &&
          "kind" in payload &&
          payload.kind === "offlinepay-receipt";
      } catch {
        // Let the appropriate parser provide the user-facing invalid-QR message.
      }

      if (isPaymentReceipt) {
        if (activeRole !== "merchant") {
          throw new Error("This is a customer payment confirmation. Open the merchant account to scan it.");
        }
        const receipt = parsePaymentReceipt(raw);
        if (receipt.merchant !== "Gupta Store") throw new Error("This confirmation is for a different merchant.");
        const knownReceiptIds = new Set([
          ...(ledger.incomingReceipts ?? []).map((item) => item.id),
          ...ledger.txns.map((item) => item.id),
        ]);
        await saveIncomingReceipt(receipt, knownReceiptIds);
        setLedger(await load());
        setMessage("Offline receipt saved. It uploads automatically when this merchant device is online and remains unverified until independently confirmed.");
        setStep("receive");
        return;
      }

      if (activeRole === "merchant") {
        throw new Error("This is not a customer payment confirmation QR. Ask the customer to show the confirmation QR from their payment success screen.");
      }

      const parsed = parseRequest(raw);
      setRequest(parsed);
      setMessage("");
      setConnectionLabel("Choose a connection method");
      setStep("connecting");
    } catch (error) {
      setMessage((error as Error).message);
    }
  }, [role, ledger.incomingReceipts, ledger.txns]);

  const settle = async () => {
    if (!request) return;
    try {
      const completed = await pay(request);
      setTxn(completed);
      setLedger(await load());
      setMessage("");
      setStep("success");
    } catch (error) {
      setMessage((error as Error).message);
      setLedger(await load().catch(() => ledger));
    }
  };

  const copyPaymentRequest = async () => {
    if (!request) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(request));
      setMessage("Payment code copied. Paste it in the customer scanner if needed.");
    } catch {
      setMessage("Clipboard access is unavailable. The QR code is still ready to scan.");
    }
  };

  const downloadPaymentQr = () => {
    const svg = document.querySelector("#offlinepay-payment-qr svg");
    if (!(svg instanceof SVGSVGElement)) {
      setMessage("QR image is not ready yet. Please try again.");
      return;
    }
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const blob = new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `offlinepay-${request?.id ?? "payment"}.svg`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setMessage("QR image downloaded. Show it on another screen or print it for scanning.");
  };

  const isCustomer = role === "customer";
  const bankInfo = role ? BANK_META[role] : BANK_META.customer;
  const bankBalance = isCustomer ? bankUi.customerBankPaise : bankUi.merchantBankPaise;
  const displayWalletBalance = isCustomer
    ? ledger.customer + bankUi.customerTopUpPaise
    : Math.max(0, ledger.merchant - bankUi.merchantSettledPaise);
  const pendingIncomingPaise = !isCustomer
    ? (ledger.incomingReceipts ?? []).filter((item) => item.status === "pending").reduce((sum, item) => sum + item.paise, 0)
    : 0;
  const roleTransfers = useMemo(
    () => (role ? bankUi.transfers.filter((item) => item.role === role) : []),
    [bankUi.transfers, role],
  );
  const combinedFeed = useMemo<FeedEntry[]>(() => {
    const txEntries: FeedEntry[] = ledger.txns.map((item) => ({
      kind: "txn",
      id: `tx-${item.id}`,
      at: item.at,
      paise: item.paise,
      txn: item,
    }));
    const transferEntries: FeedEntry[] = roleTransfers.map((item) => ({
      kind: "transfer",
      id: `tr-${item.id}`,
      at: item.at,
      paise: item.paise,
      transfer: item,
    }));
    return [...txEntries, ...transferEntries].sort((a, b) => b.at - a.at);
  }, [ledger.txns, roleTransfers]);
  const recentFeed = useMemo(() => combinedFeed.slice(0, 5), [combinedFeed]);
  const alreadyPaid = request ? ledger.txns.some((item) => item.id === request.id) : false;

  const openTransfer = () => {
    setMessage("");
    setCompletedTransfer(null);
    if (isCustomer) {
      setTransferAmount("500");
    } else {
      const maxRupees = Math.floor(displayWalletBalance / 100);
      setTransferAmount(maxRupees > 0 ? String(maxRupees) : "0");
    }
    setStep("transfer");
  };

  const transferPaise = Number.isFinite(Number(transferAmount)) && Number(transferAmount) > 0
    ? Math.round(Number(transferAmount) * 100)
    : 0;
  const maxTransferPaise = isCustomer ? bankBalance : displayWalletBalance;
  const canSubmitTransfer = transferPaise >= 100 && transferPaise <= maxTransferPaise;

  const executeTransfer = () => {
    if (!role || !canSubmitTransfer) return;
    const entry: BankTransfer = {
      id: makeTransferRef(),
      direction: isCustomer ? "bank_to_wallet" : "wallet_to_bank",
      role,
      paise: transferPaise,
      at: Date.now(),
      bankLabel: `${bankInfo.short} ${bankInfo.masked}`,
    };
    const nextState: BankUiState = isCustomer
      ? {
          ...bankUi,
          customerBankPaise: bankUi.customerBankPaise - transferPaise,
          customerTopUpPaise: bankUi.customerTopUpPaise + transferPaise,
          transfers: [entry, ...bankUi.transfers],
        }
      : {
          ...bankUi,
          merchantBankPaise: bankUi.merchantBankPaise + transferPaise,
          merchantSettledPaise: bankUi.merchantSettledPaise + transferPaise,
          transfers: [entry, ...bankUi.transfers],
        };
    setBankUi(nextState);
    saveBankUi(nextState);
    setCompletedTransfer(entry);
    setMessage("");
  };

  if (!role) {
    return (
      <main className="login-screen">
        <div className="login-glow login-glow-one" />
        <div className="login-glow login-glow-two" />
        <section className="login-panel">
          <div className="login-brand">
            <BrandMark />
            <span>offlinepay</span>
          </div>
          <div className="login-copy">
            <span className="eyebrow">
              <span className="live-dot" /> BANK & OFFLINE WALLET
            </span>
            <h1>
              Your money.
              <br />
              <em>Your way.</em>
            </h1>
            <p>Load from your bank, pay nearby phones offline, and settle collections right back to your bank.</p>
          </div>
          <div className="login-actions">
            <button type="button" className="primary-button" onClick={() => login("customer")}>
              Continue as customer <Icon name="arrow" />
            </button>
            <button type="button" className="secondary-button" onClick={() => login("merchant")}>
              Open merchant account <Icon name="store" />
            </button>
          </div>
          <div className="login-foot">
            <Icon name="shield" /> Demo environment · Simulated bank & wallet funds
          </div>
        </section>
        <aside className="login-art" aria-label="OfflinePay wallet preview">
          <div className="art-orbit orbit-a" />
          <div className="art-orbit orbit-b" />
          <div className="floating-card card-back">
            <span>LINKED BANK · SBI</span>
            <b>•••• 4821</b>
            <i>INSTANT TOP-UP READY</i>
          </div>
          <div className="floating-card card-front">
            <div className="card-top">
              <BrandMark />
              <span>OFFLINEPAY</span>
              <span className="card-chip" />
            </div>
            <small>OFFLINE WALLET</small>
            <strong>
              ₹1,000<span>.00</span>
            </strong>
            <div className="card-bottom">
              <span>RAHUL SHARMA</span>
              <span>•••• 2048</span>
            </div>
          </div>
          <div className="art-caption">
            <span className="live-dot" /> DESIGNED FOR LIFE OFF THE GRID
          </div>
        </aside>
      </main>
    );
  }

  const navItems: { id: Tab; label: string; icon: "home" | "activity" | "wallet" | "user" }[] = [
    { id: "home", label: "Home", icon: "home" },
    { id: "activity", label: "Activity", icon: "activity" },
    { id: "wallet", label: "Wallet", icon: "wallet" },
    { id: "profile", label: "Profile", icon: "user" },
  ];

  const maskedAmount = (value: number) => (showBalance ? inr(value) : "₹ ••••••");

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <BrandMark />
          <span>offlinepay</span>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <div className="role-card">
          <div className="avatar">{isCustomer ? "R" : "G"}</div>
          <div>
            <b>{isCustomer ? "Rahul Sharma" : "Gupta Store"}</b>
            <small>{isCustomer ? "Personal wallet" : "Merchant account"}</small>
          </div>
          <span className="role-dot" />
        </div>
        <nav className="side-nav" aria-label="Main navigation">
          {navItems.map((item) => (
            <button
              type="button"
              key={item.id}
              className={tab === item.id ? "nav-link active" : "nav-link"}
              onClick={() => {
                setTab(item.id);
                setStep("dashboard");
                setMessage("");
              }}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {tab === item.id && <i />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="connection-card">
            <span className="connection-icon">
              <Icon name="bluetooth" />
            </span>
            <div>
              <b>Nearby connection</b>
              <small>Demo mode · Not connected</small>
            </div>
            <span className="connection-indicator" />
          </div>
          <div className="sidebar-note">
            PAYMENTS, WITHOUT PAUSE.
            <br />
            <span>Built for the moments you&apos;re offline.</span>
          </div>
        </div>
      </aside>

      <section className="main-area">
        <header className="topbar">
          <button
            type="button"
            className="topbar-brand"
            onClick={() => {
              setTab("home");
              setStep("dashboard");
              setMessage("");
            }}
          >
            <BrandMark />
            <span>OfflinePay</span>
          </button>
          <div className="topbar-right">
            <span className="network-pill">
              <i /> Offline-ready
            </span>
            <button type="button" className="top-avatar" aria-label="Open profile" onClick={() => { setTab("profile"); setStep("dashboard"); }}>
              {isCustomer ? "R" : "G"}
            </button>
          </div>
        </header>

        <div className="content-wrap">
          {message && (
            <div className="alert-message" role="alert">
              <span>{message}</span>
              <button type="button" aria-label="Dismiss message" onClick={() => setMessage("")}>
                ×
              </button>
            </div>
          )}

          {step === "dashboard" && tab === "home" && (
            <>
              <div className="welcome-row">
                <div>
                  <span className="eyebrow">{isCustomer ? "YOUR PERSONAL SPACE" : "MERCHANT OVERVIEW"}</span>
                  <h1>
                    {isCustomer ? "Good evening, Rahul" : "Welcome back, Gupta Store"}
                    <span className="wave">✦</span>
                  </h1>
                  <p>
                    {isCustomer
                      ? "Move funds from your bank to pay seamlessly offline."
                      : "Track collections and settle wallet funds to your bank."}
                  </p>
                </div>
                <div className="date-chip">
                  <span className="live-dot" /> DEMO SESSION
                </div>
              </div>

              <section className="accounts-hub" aria-label="Bank and Offline Wallet accounts">
                <div className="bank-band">
                  <div className="bank-band-head">
                    <div className="bank-identity">
                      <span className="bank-badge">
                        <Icon name="bank" />
                      </span>
                      <div>
                        <span className="account-eyebrow">LINKED BANK ACCOUNT</span>
                        <b>
                          {bankInfo.short} Bank <span>{bankInfo.masked}</span>
                        </b>
                      </div>
                    </div>
                    <span className="bank-live-pill">
                      <i /> Active
                    </span>
                  </div>
                  <div className="bank-band-foot">
                    <div>
                      <strong className="bank-balance-value">{maskedAmount(bankBalance)}</strong>
                      <small>{bankInfo.name} · Primary savings</small>
                    </div>
                    <button
                      type="button"
                      className="visibility-chip"
                      aria-label={showBalance ? "Hide balances" : "Show balances"}
                      onClick={() => setShowBalance((value) => !value)}
                    >
                      <Icon name={showBalance ? "eyeOff" : "eye"} />
                      <span>{showBalance ? "Hide" : "Show"}</span>
                    </button>
                  </div>
                </div>

                <div className="transfer-seam">
                  <button
                    type="button"
                    className={isCustomer ? "transfer-seam-btn to-wallet" : "transfer-seam-btn to-bank"}
                    onClick={openTransfer}
                  >
                    <span className="seam-icon">
                      <Icon name={isCustomer ? "arrowDown" : "arrowUp"} />
                    </span>
                    <span className="seam-copy">
                      <b>{isCustomer ? "Transfer from Bank to Wallet" : "Transfer from Wallet to Bank"}</b>
                      <small>{isCustomer ? "Add money for offline payments" : "Settle available balance to bank"}</small>
                    </span>
                    <span className="seam-arrow">
                      <Icon name="chevron" />
                    </span>
                  </button>
                </div>

                <div className="wallet-band">
                  <div className="balance-card-orb" />
                  <div className="balance-head">
                    <span>{isCustomer ? "OFFLINE WALLET" : "MERCHANT OFFLINE WALLET"}</span>
                    <span className="balance-status">
                      <i /> Available
                    </span>
                  </div>
                  <div className="balance-value">{maskedAmount(displayWalletBalance)}</div>
                  {!isCustomer && pendingIncomingPaise > 0 && (
                    <div className="wallet-pending-row">
                      <span>Pending incoming · not spendable</span>
                      <b>{maskedAmount(pendingIncomingPaise)}</b>
                    </div>
                  )}
                  <div className="balance-footer">
                    <span>
                      <Icon name="shield" /> Protected demo wallet
                    </span>
                    <span>{ledger.syncMode === "synced" ? "SYNCED LIVE" : "SAVED LOCALLY"}</span>
                  </div>
                </div>
              </section>

              <div className="quick-actions-grid">
                <button
                  type="button"
                  className="action-tile action-primary action-span"
                  onClick={() => {
                    setMessage("");
                    setStep(isCustomer ? "scan" : "receive");
                  }}
                >
                  <span className="action-icon">
                    <Icon name={isCustomer ? "scan" : "plus"} />
                  </span>
                  <span className="action-copy">
                    <b>{isCustomer ? "Scan & Pay" : "Receive payment"}</b>
                    <small>{isCustomer ? "Pay a nearby merchant offline" : "Generate a payment QR or scan receipt"}</small>
                  </span>
                  <Icon name="arrow" />
                </button>
                <button type="button" className="action-tile action-compact" onClick={openTransfer}>
                  <span className={isCustomer ? "action-icon bank-tile-icon" : "action-icon settle-tile-icon"}>
                    <Icon name="swap" />
                  </span>
                  <span className="action-copy">
                    <b>{isCustomer ? "Bank → Wallet" : "Wallet → Bank"}</b>
                    <small>{isCustomer ? "Load wallet" : "Send to bank"}</small>
                  </span>
                </button>
                <button type="button" className="action-tile action-compact" onClick={() => setTab("activity")}>
                  <span className="action-icon secondary-icon">
                    <Icon name="activity" />
                  </span>
                  <span className="action-copy">
                    <b>View activity</b>
                    <small>{combinedFeed.length} entries</small>
                  </span>
                </button>
              </div>

              <div className="section-heading">
                <div>
                  <h2>Recent activity</h2>
                  <p>Bank transfers and offline wallet movements</p>
                </div>
                <button type="button" onClick={() => setTab("activity")}>
                  View all <Icon name="arrow" />
                </button>
              </div>
              <ActivityList items={recentFeed} isCustomer={isCustomer} />

              {!isCustomer && (ledger.incomingReceipts ?? []).length > 0 && (
                <ConfirmationsCard
                  receipts={ledger.incomingReceipts ?? []}
                  pendingTotal={pendingIncomingPaise}
                  showBalance={showBalance}
                />
              )}

              <div className="info-strip">
                <span className="info-icon">
                  <Icon name="wifi" />
                </span>
                <div>
                  <b>{ledger.syncMode === "synced" ? "Shared wallet synchronized" : "Offline-ready demo wallet"}</b>
                  <p>
                    {ledger.syncMode === "synced"
                      ? "Wallet balances sync via Supabase. Bank transfers are UI-only demo simulations stored on this device."
                      : "Server unreachable. Changes remain on this device until connection returns. Bank transfers stay local."}
                  </p>
                </div>
              </div>
            </>
          )}

          {step === "dashboard" && tab === "activity" && (
            <>
              <PageHeading eyebrow="YOUR MONEY, IN MOTION" title="Activity" subtitle="Every bank transfer and offline wallet payment in one place." />
              <div className="stat-row stat-row-two">
                <div className="stat-card">
                  <small>TOTAL ENTRIES</small>
                  <b>{combinedFeed.length}</b>
                  <span>{roleTransfers.length} bank transfer{roleTransfers.length === 1 ? "" : "s"}</span>
                </div>
                <div className="stat-card">
                  <small>{isCustomer ? "OFFLINE SPENT" : "OFFLINE COLLECTED"}</small>
                  <b>{inr(ledger.txns.reduce((sum, item) => sum + item.paise, 0))}</b>
                  <span>Demo ledger</span>
                </div>
              </div>
              <ActivityList items={combinedFeed} isCustomer={isCustomer} />
            </>
          )}

          {step === "dashboard" && tab === "wallet" && (
            <>
              <PageHeading
                eyebrow="BANK & OFFLINE WALLET"
                title="Accounts"
                subtitle="Manage your linked bank account and offline wallet balance."
              />
              <section className="wallet-large">
                <span>OFFLINE WALLET AVAILABLE</span>
                <strong>{inr(displayWalletBalance)}</strong>
                <small>
                  <Icon name="shield" /> Simulated wallet funds
                </small>
              </section>
              {!isCustomer && pendingIncomingPaise > 0 && (
                <ConfirmationsCard
                  receipts={ledger.incomingReceipts ?? []}
                  pendingTotal={pendingIncomingPaise}
                  showBalance={true}
                />
              )}
              <div className="detail-card">
                <div>
                  <span>Linked bank</span>
                  <b>
                    {bankInfo.short} {bankInfo.masked}
                  </b>
                </div>
                <div>
                  <span>Bank balance</span>
                  <b>{inr(bankBalance)}</b>
                </div>
                <div>
                  <span>Account holder</span>
                  <b>{bankInfo.holder}</b>
                </div>
                <div>
                  <span>IFSC code</span>
                  <b>{bankInfo.ifsc}</b>
                </div>
                <div>
                  <span>Sync status</span>
                  <b className={ledger.syncMode === "synced" ? "status-pill status-verified" : "status-pill status-pending"}>
                    {ledger.syncMode === "synced" ? "Synced" : "Local only"}
                  </b>
                </div>
              </div>
              <button type="button" className="primary-button full-button transfer-cta-spacer" onClick={openTransfer}>
                {isCustomer ? "Transfer from Bank to Wallet" : "Transfer from Wallet to Bank"} <Icon name="arrow" />
              </button>
            </>
          )}

          {step === "dashboard" && tab === "profile" && (
            <>
              <PageHeading eyebrow="ACCOUNT & PREFERENCES" title="Profile" subtitle="Manage your linked bank, identity, and demo settings." />
              <div className="profile-card">
                <div className="profile-avatar">{isCustomer ? "R" : "G"}</div>
                <div>
                  <h2>{isCustomer ? "Rahul Sharma" : "Gupta Store"}</h2>
                  <p>{isCustomer ? "Customer account" : "Merchant account"}</p>
                </div>
                <span className="verified-tag">
                  <Icon name="shield" /> Demo
                </span>
              </div>
              <div className="detail-card">
                <div>
                  <span>Linked bank</span>
                  <b>
                    {bankInfo.name} ({bankInfo.masked})
                  </b>
                </div>
                <div>
                  <span>Bank balance</span>
                  <b>{inr(bankBalance)}</b>
                </div>
                <div>
                  <span>Wallet balance</span>
                  <b>{inr(displayWalletBalance)}</b>
                </div>
                <div>
                  <span>Bluetooth</span>
                  <b>{bleAvailable ? "Browser BLE available" : "Not available in this browser"}</b>
                </div>
                <div>
                  <span>Data storage</span>
                  <b>{ledger.syncMode === "synced" ? "Supabase · IndexedDB" : "IndexedDB · Local"}</b>
                </div>
              </div>
              <button type="button" className="wide-outline" onClick={openTransfer}>
                <Icon name="swap" /> {isCustomer ? "Transfer from Bank to Wallet" : "Transfer from Wallet to Bank"}
              </button>
              <button
                type="button"
                className="wide-outline"
                onClick={async () => {
                  try {
                    const initial = fresh();
                    await save(initial);
                    setLedger(await load());
                    const resetBank = defaultBankUi();
                    setBankUi(resetBank);
                    saveBankUi(resetBank);
                    setRequest(null);
                    setTxn(null);
                    setCompletedTransfer(null);
                    setMessage("Demo data reset. Wallet and simulated bank balances restored.");
                    setTab("home");
                  } catch (error) {
                    setMessage((error as Error).message);
                  }
                }}
              >
                <Icon name="refresh" /> Reset demo data
              </button>
              <button type="button" className="logout-button" onClick={() => login(null)}>
                Log out of OfflinePay
              </button>
            </>
          )}

          {step === "transfer" && !completedTransfer && (
            <>
              <PageHeading
                eyebrow={isCustomer ? "LOAD OFFLINE WALLET" : "SETTLE TO BANK"}
                title={isCustomer ? "Bank to Wallet" : "Wallet to Bank"}
                subtitle={
                  isCustomer
                    ? "Move money from your linked bank into your OfflinePay wallet."
                    : "Transfer your spendable wallet collections into your linked bank account."
                }
              />

              <div className="route-card">
                <div className="route-node">
                  <span className={isCustomer ? "route-icon route-bank" : "route-icon route-wallet"}>
                    <Icon name={isCustomer ? "bank" : "wallet"} />
                  </span>
                  <div>
                    <small>FROM</small>
                    <b>{isCustomer ? `${bankInfo.short} ${bankInfo.masked}` : "Offline Wallet"}</b>
                    <span>{inr(isCustomer ? bankBalance : displayWalletBalance)} available</span>
                  </div>
                </div>
                <div className="route-connector" aria-hidden="true">
                  <span className="route-connector-dot">
                    <Icon name="arrowDown" />
                  </span>
                </div>
                <div className="route-node">
                  <span className={isCustomer ? "route-icon route-wallet" : "route-icon route-bank"}>
                    <Icon name={isCustomer ? "wallet" : "bank"} />
                  </span>
                  <div>
                    <small>TO</small>
                    <b>{isCustomer ? "Offline Wallet" : `${bankInfo.short} ${bankInfo.masked}`}</b>
                    <span>{inr(isCustomer ? displayWalletBalance : bankBalance)} current</span>
                  </div>
                </div>
              </div>

              {!isCustomer && pendingIncomingPaise > 0 && (
                <div className="transfer-lock-note">
                  <Icon name="clock" />
                  <span>
                    <b>{inr(pendingIncomingPaise)} pending offline</b> cannot be transferred until verified by server.
                  </span>
                </div>
              )}

              <div className="payment-card">
                <label htmlFor="transfer-amount">Transfer amount (INR)</label>
                <div className="amount-input">
                  <span>₹</span>
                  <input
                    id="transfer-amount"
                    type="number"
                    min="1"
                    max={Math.max(1, Math.floor(maxTransferPaise / 100))}
                    step="1"
                    inputMode="numeric"
                    value={transferAmount}
                    onChange={(event) => setTransferAmount(event.target.value)}
                  />
                </div>
                <div className="amount-presets">
                  {(isCustomer ? [100, 200, 500, 1000, 2000] : [50, 100, 250, 500]).map((value) => (
                    <button
                      type="button"
                      key={value}
                      disabled={value * 100 > maxTransferPaise}
                      className={transferAmount === String(value) ? "preset selected" : "preset"}
                      onClick={() => setTransferAmount(String(value))}
                    >
                      ₹{value}
                    </button>
                  ))}
                  {maxTransferPaise >= 100 && (
                    <button
                      type="button"
                      className={transferPaise === maxTransferPaise ? "preset selected" : "preset"}
                      onClick={() => setTransferAmount(String(Math.floor(maxTransferPaise / 100)))}
                    >
                      Max
                    </button>
                  )}
                </div>

                {maxTransferPaise < 100 ? (
                  <p className="transfer-error-note">
                    {isCustomer
                      ? "Your simulated bank balance is too low for a transfer. Reset demo data in Profile to refill."
                      : "No spendable wallet balance is available to transfer yet. Receive and verify a payment first."}
                  </p>
                ) : transferPaise > maxTransferPaise ? (
                  <p className="transfer-error-note">
                    Amount exceeds your available {isCustomer ? "bank" : "wallet"} balance ({inr(maxTransferPaise)}).
                  </p>
                ) : transferPaise > 0 ? (
                  <div className="transfer-preview">
                    <div>
                      <span>{isCustomer ? "Bank after transfer" : "Wallet after transfer"}</span>
                      <b>{inr((isCustomer ? bankBalance : displayWalletBalance) - transferPaise)}</b>
                    </div>
                    <div>
                      <span>{isCustomer ? "Wallet after transfer" : "Bank after transfer"}</span>
                      <b className="preview-positive">{inr((isCustomer ? displayWalletBalance : bankBalance) + transferPaise)}</b>
                    </div>
                  </div>
                ) : null}

                <button type="button" className="primary-button full-button" disabled={!canSubmitTransfer} onClick={executeTransfer}>
                  {isCustomer
                    ? `Transfer ${transferPaise > 0 ? inr(transferPaise) : ""} to Wallet`
                    : `Transfer ${transferPaise > 0 ? inr(transferPaise) : ""} to Bank`}{" "}
                  <Icon name="arrow" />
                </button>
                <small className="security-note">
                  <Icon name="shield" /> UI-only prototype transfer · Stored locally on this device
                </small>
              </div>
              <button
                type="button"
                className="back-link"
                onClick={() => {
                  setStep("dashboard");
                  setMessage("");
                }}
              >
                ← Back to overview
              </button>
            </>
          )}

          {step === "transfer" && completedTransfer && (
            <div className="success-card">
              <div className="success-check">
                <Icon name="check" />
              </div>
              <span className="eyebrow">
                {completedTransfer.direction === "bank_to_wallet" ? "BANK TO WALLET COMPLETE" : "WALLET TO BANK COMPLETE"}
              </span>
              <h2>Transfer successful.</h2>
              <strong>{inr(completedTransfer.paise)}</strong>
              <p>
                {completedTransfer.direction === "bank_to_wallet"
                  ? `${completedTransfer.bankLabel} → Offline Wallet`
                  : `Offline Wallet → ${completedTransfer.bankLabel}`}
              </p>
              <div className="receipt-box">
                <div>
                  <span>Reference ID</span>
                  <b>{completedTransfer.id}</b>
                </div>
                <div>
                  <span>Date & time</span>
                  <b>{formatShortTime(completedTransfer.at)}</b>
                </div>
                <div>
                  <span>Updated Bank</span>
                  <b>{inr(bankBalance)}</b>
                </div>
                <div>
                  <span>Updated Wallet</span>
                  <b>{inr(displayWalletBalance)}</b>
                </div>
                <div>
                  <span>Mode</span>
                  <b className="status-pill status-ui">UI simulation</b>
                </div>
              </div>
              <button
                type="button"
                className="primary-button full-button"
                onClick={() => {
                  setCompletedTransfer(null);
                  setStep("dashboard");
                  setTab("home");
                }}
              >
                Back to home <Icon name="arrow" />
              </button>
              <button type="button" className="text-button" onClick={openTransfer}>
                Make another transfer
              </button>
            </div>
          )}

          {step === "receive" && (
            <>
              <PageHeading eyebrow="GET PAID OFFLINE" title="Create payment" subtitle="Set an amount and share your payment QR with the customer." />
              {pendingIncomingPaise > 0 && (
                <div className="transfer-lock-note">
                  <Icon name="clock" />
                  <span>
                    <b>{inr(pendingIncomingPaise)} pending offline claim</b> · Not spendable until verified
                  </span>
                </div>
              )}
              <button
                type="button"
                className="wide-outline receive-scan-btn"
                onClick={() => {
                  setCode("");
                  setStep("receive-scan");
                }}
              >
                <Icon name="scan" /> Scan customer&apos;s payment confirmation
              </button>
              {(ledger.incomingReceipts ?? []).length > 0 && (
                <ConfirmationsCard
                  receipts={ledger.incomingReceipts ?? []}
                  pendingTotal={pendingIncomingPaise}
                  showBalance={true}
                />
              )}
              <div className="payment-card">
                <label htmlFor="payment-amount">Payment amount (INR)</label>
                <div className="amount-input">
                  <span>₹</span>
                  <input
                    id="payment-amount"
                    type="number"
                    min="1"
                    max="1000000"
                    step="1"
                    inputMode="numeric"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                </div>
                <div className="amount-presets">
                  {[50, 100, 200, 350, 500, 1000].map((value) => (
                    <button
                      type="button"
                      key={value}
                      className={amount === String(value) ? "preset selected" : "preset"}
                      onClick={() => setAmount(String(value))}
                    >
                      ₹{value}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="primary-button full-button"
                  disabled={!Number.isFinite(Number(amount)) || Number(amount) < 1 || Number(amount) > 1000000}
                  onClick={() => {
                    try {
                      setRequest(newRequest(Math.round(Number(amount) * 100)));
                      setMessage("");
                    } catch (error) {
                      setMessage((error as Error).message);
                    }
                  }}
                >
                  Generate payment QR <Icon name="arrow" />
                </button>
              </div>
              {request && (
                <div className="qr-result">
                  <div className="qr-label">
                    <span className="live-dot" /> PAYMENT REQUEST READY
                  </div>
                  <div id="offlinepay-payment-qr" className="qr-image">
                    <QRCodeSVG value={JSON.stringify(request)} size={220} marginSize={3} bgColor="#ffffff" fgColor="#101c2d" level="H" />
                  </div>
                  <b>{inr(request.paise)}</b>
                  <span>Gupta Store · Valid for 5 minutes</span>
                  <small>Request ID: {request.id}</small>
                  <div className="qr-actions">
                    <button type="button" className="wide-outline" onClick={copyPaymentRequest}>
                      Copy payment code
                    </button>
                    <button type="button" className="wide-outline" onClick={downloadPaymentQr}>
                      Download QR
                    </button>
                  </div>
                  <p className="qr-share-hint">Show this QR on your screen or download it so the customer can scan it from another phone.</p>
                  <button type="button" className="text-button" onClick={() => setRequest(null)}>
                    Create another request
                  </button>
                </div>
              )}
              <button
                type="button"
                className="back-link"
                onClick={() => {
                  setStep("dashboard");
                  setRequest(null);
                }}
              >
                ← Back to overview
              </button>
            </>
          )}

          {step === "receive-scan" && (
            <>
              <PageHeading eyebrow="CONFIRM OFFLINE PAYMENT" title="Scan payment receipt" subtitle="Ask the customer to display the confirmation QR shown after their offline payment." />
              <div className="scanner-card">
                <div className="scanner-frame">
                  <Scanner onText={accept} />
                </div>
                <div className="scanner-hint">
                  <Icon name="scan" />
                  <span>Scan the customer&apos;s confirmation QR</span>
                </div>
                <div className="or-divider">
                  <span>OR ENTER CONFIRMATION CODE</span>
                </div>
                <textarea
                  className="code-input"
                  aria-label="Payment confirmation code"
                  placeholder="Paste the confirmation code here"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
                <button type="button" className="primary-button full-button" disabled={!code.trim()} onClick={() => accept(code)}>
                  Record incoming payment <Icon name="arrow" />
                </button>
              </div>
              <p className="demo-caption">The amount is shown as pending and does not increase your available balance until server verification succeeds.</p>
              <button type="button" className="back-link" onClick={() => setStep("receive")}>
                ← Back
              </button>
            </>
          )}

          {step === "scan" && (
            <>
              <PageHeading eyebrow="PAY A NEARBY MERCHANT" title="Scan to pay" subtitle="Scan the merchant's OfflinePay QR code to get started." />
              <div className="scanner-card">
                <div className="scanner-frame">
                  <Scanner onText={accept} />
                </div>
                <div className="scanner-hint">
                  <Icon name="scan" />
                  <span>Align the QR code inside the frame</span>
                </div>
                <div className="or-divider">
                  <span>OR ENTER PAYMENT CODE</span>
                </div>
                <textarea
                  className="code-input"
                  aria-label="Payment code"
                  placeholder="Paste the payment code here"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
                <button type="button" className="primary-button full-button" disabled={!code.trim()} onClick={() => accept(code)}>
                  Continue <Icon name="arrow" />
                </button>
              </div>
              <button type="button" className="back-link" onClick={() => setStep("dashboard")}>
                ← Back to overview
              </button>
            </>
          )}

          {step === "connecting" && (
            <div className="state-card">
              <div className="connecting-rings">
                <span />
                <span />
                <span />
                <div>
                  <Icon name="bluetooth" />
                </div>
              </div>
              <span className="eyebrow">NEARBY CONNECTION</span>
              <h2>Connect to {request?.merchant}</h2>
              <p>{connectionLabel}</p>
              {bleAvailable ? (
                <button type="button" className="primary-button full-button" onClick={connectBluetooth}>
                  Connect compatible BLE device <Icon name="bluetooth" />
                </button>
              ) : (
                <p className="demo-caption">Web Bluetooth is not available in this browser. Use a supported Chromium browser over HTTPS or localhost.</p>
              )}
              <button type="button" className="secondary-light-button" onClick={connectDemo}>
                Continue with demo connection
              </button>
              <small className="security-note">A real connection requires a compatible BLE peripheral implementing the OfflinePay GATT service.</small>
              <button type="button" className="text-button" onClick={() => setStep("scan")}>
                Cancel
              </button>
            </div>
          )}

          {step === "confirm" && request && (
            <div className="confirm-card">
              <button type="button" className="back-link" onClick={() => setStep("scan")}>
                ← Cancel payment
              </button>
              <span className="eyebrow">REVIEW YOUR PAYMENT</span>
              <div className="merchant-avatar">
                <Icon name="store" />
              </div>
              <h2>{request.merchant}</h2>
              <p>OfflinePay merchant</p>
              <strong>{inr(request.paise)}</strong>
              <div className="confirm-details">
                <div>
                  <span>Paying from</span>
                  <b>Rahul&apos;s wallet</b>
                </div>
                <div>
                  <span>On-ledger balance</span>
                  <b>{inr(ledger.customer)}</b>
                </div>
                {bankUi.customerTopUpPaise > 0 && (
                  <div>
                    <span>Demo UI top-up</span>
                    <b className="status-pill status-ui">+{inr(bankUi.customerTopUpPaise)} (UI only)</b>
                  </div>
                )}
                <div>
                  <span>Connection</span>
                  <b className="status-pill status-pending">{connectionLabel}</b>
                </div>
              </div>
              <button type="button" className="primary-button full-button" disabled={alreadyPaid} onClick={settle}>
                {alreadyPaid ? "Already paid" : "Confirm demo payment"} <Icon name="arrow" />
              </button>
              <small className="security-note">
                <Icon name="shield" /> Demo settlement only. Real BLE data exchange and cryptographic settlement are not yet wired into this payment action.
              </small>
            </div>
          )}

          {step === "success" && txn && (
            <div className="success-card">
              <div className="success-check">
                <Icon name="check" />
              </div>
              <span className="eyebrow">{txn.syncStatus === "synced" ? "SERVER PAYMENT RECORDED" : "LOCAL PAYMENT RECORDED"}</span>
              <h2>{txn.syncStatus === "synced" ? "Payment synchronized." : "Payment saved on this device."}</h2>
              <strong>{inr(txn.paise)}</strong>
              <p>Payee: {txn.merchant}</p>
              {txn.syncStatus === "pending" && (
                <div className="qr-result">
                  <div className="qr-label">
                    <span className="live-dot" /> SHOW THIS TO THE MERCHANT
                  </div>
                  <div className="qr-image">
                    <QRCodeSVG value={JSON.stringify(createPaymentReceipt(txn))} size={220} marginSize={3} bgColor="#ffffff" fgColor="#101c2d" level="H" />
                  </div>
                  <b>Payment confirmation QR</b>
                  <span>Merchant scans this to record the incoming amount.</span>
                  <small>Transaction ID: {txn.id}</small>
                  <p className="qr-share-hint">Keep this screen open and let the merchant scan this QR. It is a pending claim, not proof of settlement.</p>
                </div>
              )}
              <div className="receipt-box">
                <div>
                  <span>Transaction ID</span>
                  <b>{txn.id}</b>
                </div>
                <div>
                  <span>Date & time</span>
                  <b>{new Date(txn.at).toLocaleString("en-IN")}</b>
                </div>
                <div>
                  <span>Verification</span>
                  <b>{txn.syncStatus === "synced" ? "Server-side payment RPC" : "Local demo checks"}</b>
                </div>
                <div>
                  <span>Storage</span>
                  <b>{txn.syncStatus === "synced" ? "Supabase + IndexedDB cache" : "IndexedDB · This device"}</b>
                </div>
                <div>
                  <span>Sync status</span>
                  <b className={txn.syncStatus === "synced" ? "status-pill status-verified" : "status-pill status-pending"}>
                    {txn.syncStatus === "synced" ? "Synchronized" : "Not synchronized"}
                  </b>
                </div>
              </div>
              <p className="demo-caption">
                {txn.syncStatus === "synced"
                  ? "This demo transfer was recorded in the shared Supabase wallet ledger. It is simulated money, not a bank or UPI payment."
                  : "This transaction is only stored locally. The merchant's scanned confirmation remains pending until this transaction is verified by the server."}
              </p>
              <button
                type="button"
                className="primary-button full-button"
                onClick={() => {
                  setStep("dashboard");
                  setTab("home");
                  setCode("");
                  setRequest(null);
                }}
              >
                Back to home <Icon name="arrow" />
              </button>
              <button type="button" className="text-button" onClick={settle}>
                Test duplicate payment rejection
              </button>
            </div>
          )}
        </div>
        <footer className="app-footer">
          <span>OFFLINEPAY © 2026</span>
          <span>
            <i /> DEMO ENVIRONMENT · NOT REAL MONEY
          </span>
        </footer>
      </section>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        {navItems.map((item) => {
          const isPay = item.id === "wallet";
          const active = isPay ? step === "scan" || step === "receive" : tab === item.id && step === "dashboard";
          return (
            <button
              type="button"
              key={item.id}
              aria-current={active ? "page" : undefined}
              className={active ? "mobile-nav-item active" : "mobile-nav-item"}
              onClick={() => {
                if (isPay) setStep(isCustomer ? "scan" : "receive");
                else {
                  setTab(item.id);
                  setStep("dashboard");
                }
                setMessage("");
              }}
            >
              <Icon name={isPay ? (isCustomer ? "scan" : "plus") : item.icon} />
              <span>{isPay ? (isCustomer ? "Scan" : "Receive") : item.label}</span>
            </button>
          );
        })}
      </nav>
    </main>
  );
}

function PageHeading({ eyebrow, title, subtitle }: { eyebrow: string; title: string; subtitle: string }) {
  return (
    <div className="page-heading">
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </div>
  );
}

function ConfirmationsCard({
  receipts,
  pendingTotal,
  showBalance,
}: {
  receipts: IncomingReceipt[];
  pendingTotal: number;
  showBalance: boolean;
}) {
  const localQueuedCount = receipts.filter((item) => item.status !== "verified" && item.storageState !== "server").length;
  return (
    <section className="confirmations-card" aria-label="Scanned offline confirmations">
      <div className="confirmations-head">
        <div>
          <h3>Scanned offline confirmations</h3>
          <p>
            {localQueuedCount > 0
              ? `${localQueuedCount} queued on device · uploaded claims are cleared from IndexedDB`
              : "Uploaded claims are cleared from this device and await customer sync"}
          </p>
        </div>
        <span className={pendingTotal > 0 ? "status-pill status-pending" : "status-pill status-verified"}>
          {showBalance ? inr(pendingTotal) : "₹ •••"} pending
        </span>
      </div>
      <div className="confirmations-list">
        {receipts.slice(0, 5).map((item) => {
          const isVerified = item.status === "verified";
          const hasError = !isVerified && !!item.uploadError;
          const isUploaded = !isVerified && !hasError && item.storageState === "server";
          const badgeClass = isVerified
            ? "status-pill status-verified"
            : hasError
              ? "status-pill status-error"
              : isUploaded
                ? "status-pill status-ui"
                : "status-pill status-pending";
          const badgeLabel = isVerified
            ? "Verified"
            : hasError
              ? "Upload failed"
              : isUploaded
                ? "Uploaded · pending"
                : "Queued on device";
          const stateNote = isVerified
            ? "Verified by server"
            : hasError
              ? item.uploadError
              : isUploaded
                ? "In Supabase · cleared from device"
                : "In IndexedDB · awaiting upload";

          return (
            <div className="confirmations-row" key={item.id}>
              <div>
                <b>{showBalance ? inr(item.paise) : "₹ •••"}</b>
                <span>
                  {formatShortTime(item.at)} · {stateNote}
                </span>
              </div>
              <span className={badgeClass}>
                <i />
                {badgeLabel}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ActivityList({ items, isCustomer }: { items: FeedEntry[]; isCustomer: boolean }) {
  if (!items.length) {
    return (
      <div className="empty-state">
        <div className="empty-icon">
          <Icon name="activity" />
        </div>
        <b>No transactions yet</b>
        <p>Your bank transfers and offline payments will appear here.</p>
      </div>
    );
  }
  return (
    <div className="transaction-list">
      {items.map((entry) => {
        if (entry.kind === "transfer") {
          const isTopUp = entry.transfer.direction === "bank_to_wallet";
          return (
            <div className="transaction-row" key={entry.id}>
              <div className={isTopUp ? "transaction-icon transfer-in" : "transaction-icon transfer-out"}>
                <Icon name={isTopUp ? "arrowDown" : "arrowUp"} />
              </div>
              <div className="transaction-info">
                <b>{isTopUp ? "Bank to Wallet" : "Wallet to Bank"}</b>
                <span className="tx-meta">
                  {formatShortTime(entry.at)} · <em className="tx-pill tx-pill-ui">{entry.transfer.bankLabel}</em>
                </span>
              </div>
              <div className={isTopUp ? "transaction-amount tx-blue" : "transaction-amount tx-teal"}>
                {isTopUp ? "+" : "→"}
                {inr(entry.paise)}
              </div>
            </div>
          );
        }

        const item = entry.txn;
        return (
          <div className="transaction-row" key={entry.id}>
            <div className={isCustomer ? "transaction-icon outgoing" : "transaction-icon incoming"}>
              {isCustomer ? "↗" : "↙"}
            </div>
            <div className="transaction-info">
              <b>{isCustomer ? item.merchant : "Rahul Sharma"}</b>
              <span className="tx-meta">
                {formatShortTime(item.at)} ·{" "}
                <em className={item.syncStatus === "synced" ? "tx-pill tx-pill-synced" : "tx-pill tx-pill-pending"}>
                  {item.syncStatus === "synced" ? "Synced" : "Pending"}
                </em>
              </span>
            </div>
            <div className={isCustomer ? "transaction-amount debit" : "transaction-amount credit"}>
              {isCustomer ? "−" : "+"}
              {inr(item.paise)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
