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
  type Ledger,
  type Request,
  type Role,
  type Txn,
} from "../lib/ledger";

type Tab = "home" | "activity" | "wallet" | "profile";
type Step = "dashboard" | "scan" | "connecting" | "confirm" | "success" | "receive" | "receive-scan";

function Icon({ name }: { name: "home" | "activity" | "wallet" | "user" | "scan" | "arrow" | "plus" | "bluetooth" | "wifi" | "shield" | "clock" | "store" | "refresh" }) {
  const paths: Record<string, React.ReactNode> = {
    home: <><path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9M9 20v-6h6v6"/></>,
    activity: <><path d="M3 12h4l3-8 4 16 3-8h4"/></>,
    wallet: <><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18M16 14h2"/></>,
    user: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,
    scan: <><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M7 12h10M7 15h5"/></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6"/></>,
    plus: <><path d="M12 5v14M5 12h14"/></>,
    bluetooth: <><path d="m7 7 10 10-5 4V3l5 4L7 17"/></>,
    wifi: <><path d="M5 9a11 11 0 0 1 14 0M8 12a6 6 0 0 1 8 0M11 16a2 2 0 0 1 2 0"/><path d="M12 20h.01"/></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    store: <><path d="M3 10h18l-2-6H5l-2 6ZM5 10v10h14V10M9 20v-6h6v6"/></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 18 6l2 1M4 17l2 1a7 7 0 0 0 12.5-3"/></>,
  };

  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function BrandMark() {
  return <span className="brand-mark"><span>o</span></span>;
}

export default function App() {
  const [role, setRole] = useState<Role | null>(null);
  const [ledger, setLedger] = useState<Ledger>(fresh());
  const [tab, setTab] = useState<Tab>("home");
  const [step, setStep] = useState<Step>("dashboard");
  const [request, setRequest] = useState<Request | null>(null);
  const [txn, setTxn] = useState<Txn | null>(null);
  const [amount, setAmount] = useState("350");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [showBalance, setShowBalance] = useState(true);
  const [bleAvailable, setBleAvailable] = useState(false);
  const [connectionLabel, setConnectionLabel] = useState("Not connected");

  useEffect(() => {
    setBleAvailable(isWebBluetoothAvailable());
    setRole(sessionStorage.getItem("role") as Role | null);
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch(() => {
        // The app remains usable online if service-worker registration is unavailable.
      });
    }
    let mounted = true;
    const sync = () => { void load().then((next) => { if (mounted) setLedger(next); }).catch((error) => { if (mounted) setMessage((error as Error).message); }); };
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
    setMessage("");
  };

  const accept = useCallback(async (raw: string) => {
    try {
      // Read the persisted role as well as React state. This avoids routing a
      // receipt through parseRequest if the scanner callback runs during a
      // role-state transition or was retained by the scanner component.
      const storedRole = typeof window !== "undefined" ? sessionStorage.getItem("role") : null;
      const activeRole: Role | null =
        storedRole === "customer" || storedRole === "merchant" ? storedRole : role;

      // Route by the QR's own protocol marker first. A confirmation QR is
      // never a payment request, regardless of which scanner callback receives it.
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
  }, [role]);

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
  const balance = role ? ledger[role] : 0;
  const pendingIncomingPaise = !isCustomer
    ? (ledger.incomingReceipts ?? []).filter((item) => item.status === "pending").reduce((sum, item) => sum + item.paise, 0)
    : 0;
  const recent = useMemo(() => ledger.txns.slice(0, 5), [ledger.txns]);
  const alreadyPaid = request ? ledger.txns.some((item) => item.id === request.id) : false;

  if (!role) {
    return (
      <main className="login-screen">
        <div className="login-glow login-glow-one" />
        <div className="login-glow login-glow-two" />
        <section className="login-panel">
          <div className="login-brand"><BrandMark /><span>offlinepay</span></div>
          <div className="login-copy">
            <span className="eyebrow"><span className="live-dot" /> THE OFFLINE WALLET</span>
            <h1>Your money.<br /><em>Your way.</em></h1>
            <p>Move money between nearby phones, even when the internet takes a break.</p>
          </div>
          <div className="login-actions">
            <button className="primary-button" onClick={() => login("customer")}>Continue as customer <Icon name="arrow" /></button>
            <button className="secondary-button" onClick={() => login("merchant")}>Open merchant account <Icon name="store" /></button>
          </div>
          <div className="login-foot"><Icon name="shield" /> Demo environment · Simulated funds only</div>
        </section>
        <aside className="login-art" aria-label="OfflinePay wallet preview">
          <div className="art-orbit orbit-a" /><div className="art-orbit orbit-b" />
          <div className="floating-card card-back"><span>OFFLINE WALLET</span><b>•••• 2048</b><i>READY WHEN YOU ARE</i></div>
          <div className="floating-card card-front"><div className="card-top"><BrandMark /><span>OFFLINEPAY</span><span className="card-chip" /></div><small>AVAILABLE BALANCE</small><strong>₹1,000<span>.00</span></strong><div className="card-bottom"><span>RAHUL SHARMA</span><span>•••• 2048</span></div></div>
          <div className="art-caption"><span className="live-dot" /> DESIGNED FOR LIFE OFF THE GRID</div>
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

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand"><BrandMark /><span>offlinepay</span></div>
        <div className="workspace-label">WORKSPACE</div>
        <div className="role-card"><div className="avatar">{isCustomer ? "R" : "G"}</div><div><b>{isCustomer ? "Rahul Sharma" : "Gupta Store"}</b><small>{isCustomer ? "Personal wallet" : "Merchant account"}</small></div><span className="role-dot" /></div>
        <nav className="side-nav" aria-label="Main navigation">
          {navItems.map((item) => <button key={item.id} className={tab === item.id ? "nav-link active" : "nav-link"} onClick={() => { setTab(item.id); setStep("dashboard"); setMessage(""); }}><Icon name={item.icon} /><span>{item.label}</span>{tab === item.id && <i />}</button>)}
        </nav>
        <div className="sidebar-bottom"><div className="connection-card"><span className="connection-icon"><Icon name="bluetooth" /></span><div><b>Nearby connection</b><small>Demo mode · Not connected</small></div><span className="connection-indicator" /></div><div className="sidebar-note">PAYMENTS, WITHOUT PAUSE.<br /><span>Built for the moments you're offline.</span></div></div>
      </aside>

      <section className="main-area">
        <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>{navItems.find((item) => item.id === tab)?.label ?? "Home"}</b></div><div className="topbar-right"><span className="network-pill"><i /> Offline-ready</span><button className="top-avatar" onClick={() => setTab("profile")}>{isCustomer ? "R" : "G"}</button></div></header>

        <div className="content-wrap">
          {message && <div className="alert-message" role="alert">{message}<button onClick={() => setMessage("")}>×</button></div>}

          {step === "dashboard" && tab === "home" && <>
            <div className="welcome-row"><div><span className="eyebrow">{isCustomer ? "YOUR PERSONAL SPACE" : "MERCHANT OVERVIEW"}</span><h1>{isCustomer ? "Good evening, Rahul" : "Welcome back, Gupta Store"}<span className="wave">✦</span></h1><p>{isCustomer ? "Your wallet is ready whenever you are." : "Here's what's happening with your collections."}</p></div><div className="date-chip"><span className="live-dot" /> DEMO SESSION</div></div>

            <section className="balance-card">
              <div className="balance-card-orb" /><div className="balance-head"><span>{isCustomer ? "TOTAL WALLET BALANCE" : "TOTAL RECEIVED OFFLINE"}</span><button onClick={() => setShowBalance((value) => !value)}>{showBalance ? "Hide balance" : "Show balance"}</button></div>
              <div className="balance-value">{showBalance ? inr(balance) : "₹ ••••••"}<span className="balance-status"><i /> Available</span></div>
              {!isCustomer && pendingIncomingPaise > 0 && <div className="balance-footer"><span>Pending incoming (not spendable)</span><b className="pending-text">{showBalance ? inr(pendingIncomingPaise) : "₹ ••••••"}</b></div>}
              <div className="balance-footer"><span><Icon name="shield" /> Protected demo wallet</span><span>UPDATED JUST NOW</span></div>
            </section>

            <div className="quick-actions"><button className="action-tile action-primary" onClick={() => { setMessage(""); setStep(isCustomer ? "scan" : "receive"); }}><span className="action-icon"><Icon name={isCustomer ? "scan" : "plus"} /></span><span><b>{isCustomer ? "Scan & Pay" : "Receive payment"}</b><small>{isCustomer ? "Pay a nearby merchant" : "Create a payment QR"}</small></span><Icon name="arrow" /></button><button className="action-tile" onClick={() => setTab("activity")}><span className="action-icon secondary-icon"><Icon name="activity" /></span><span><b>View activity</b><small>Track your transactions</small></span><Icon name="arrow" /></button></div>

            <div className="section-heading"><div><h2>Recent activity</h2><p>Your latest wallet movements</p></div><button onClick={() => setTab("activity")}>View all <Icon name="arrow" /></button></div>
            <TransactionList items={recent} isCustomer={isCustomer} />
            {!isCustomer && (ledger.incomingReceipts ?? []).length > 0 && <div className="receipt-box"><b>Scanned offline confirmations</b><div><span>Pending offline claims · not spendable</span><b className="pending-text">{inr(pendingIncomingPaise)}</b></div>{(ledger.incomingReceipts ?? []).slice(0, 5).map((item) => <div key={item.id}><span>{inr(item.paise)} · {new Date(item.at).toLocaleString("en-IN")}</span><b className={item.status === "verified" ? "verified-tag" : "pending-text"}>{item.status === "verified" ? "Verified by server" : "Pending verification"}</b></div>)}</div>}
            <div className="info-strip"><span className="info-icon"><Icon name="wifi" /></span><div><b>{ledger.syncMode === "synced" ? "Shared wallet synchronized" : "Offline-ready demo wallet"}</b><p>{ledger.syncMode === "synced" ? "Wallet balances and transactions are loaded from the shared Supabase ledger. Updates are checked automatically across devices." : "Supabase is not currently reachable. Changes remain on this device until a server connection is restored."}</p></div><span className="info-arrow">↗</span></div>
          </>}

          {step === "dashboard" && tab === "activity" && <><PageHeading eyebrow="YOUR MONEY, IN MOTION" title="Activity" subtitle="A clear record of every wallet movement." /><div className="stat-row"><div className="stat-card"><small>TRANSACTIONS</small><b>{ledger.txns.length}</b><span>All time</span></div><div className="stat-card"><small>{isCustomer ? "TOTAL SPENT" : "TOTAL COLLECTED"}</small><b>{inr(ledger.txns.reduce((sum, item) => sum + item.paise, 0))}</b><span>Demo transactions</span></div></div><TransactionList items={ledger.txns} isCustomer={isCustomer} /></>}

          {step === "dashboard" && tab === "wallet" && <><PageHeading eyebrow="YOUR OFFLINE MONEY" title="Wallet" subtitle="Your demo balance and wallet details, all in one place." /><section className="wallet-large"><span>AVAILABLE BALANCE</span><strong>{inr(balance)}</strong><small><Icon name="shield" /> Simulated wallet funds</small></section>{!isCustomer && pendingIncomingPaise > 0 && <div className="receipt-box"><b>Pending incoming collection</b><div><span>Synced from scanned offline receipts · not spendable</span><b className="pending-text">{inr(pendingIncomingPaise)}</b></div></div>}<div className="detail-card"><div><span>Wallet owner</span><b>{isCustomer ? "Rahul Sharma" : "Gupta Store"}</b></div><div><span>Wallet type</span><b>Offline demo wallet</b></div><div><span>Currency</span><b>Indian Rupee (INR)</b></div><div><span>Sync status</span><b className={ledger.syncMode === "synced" ? "verified-tag" : "pending-text"}><i /> {ledger.syncMode === "synced" ? "Synced with Supabase" : "Saved locally · awaiting sync"}</b></div></div></>}

          {step === "dashboard" && tab === "profile" && <><PageHeading eyebrow="ACCOUNT & PREFERENCES" title="Profile" subtitle="Manage your demo identity and app preferences." /><div className="profile-card"><div className="profile-avatar">{isCustomer ? "R" : "G"}</div><div><h2>{isCustomer ? "Rahul Sharma" : "Gupta Store"}</h2><p>{isCustomer ? "Customer account" : "Merchant account"}</p></div><span className="verified-tag"><Icon name="shield" /> Demo</span></div><div className="detail-card"><div><span>Account mode</span><b>Hackathon demo</b></div><div><span>Bluetooth</span><b>{bleAvailable ? "Browser BLE available" : "Not available in this browser"}</b></div><div><span>Data storage</span><b>{ledger.syncMode === "synced" ? "Supabase · IndexedDB cache" : "IndexedDB · This device only"}</b></div></div><button className="wide-outline" onClick={async () => { try { const initial = fresh(); await save(initial); setLedger(await load()); setRequest(null); setTxn(null); setMessage("Demo wallet reset. Customer ₹1,000 · Merchant ₹0."); setTab("home"); } catch (error) { setMessage((error as Error).message); } }}> <Icon name="refresh" /> Reset demo data</button><button className="logout-button" onClick={() => login(null)}>Log out of OfflinePay</button></>}

          {step === "receive" && <><PageHeading eyebrow="GET PAID OFFLINE" title="Create payment" subtitle="Set an amount and share your payment QR with the customer." />{pendingIncomingPaise > 0 && <div className="receipt-box"><b>Pending offline collection</b><div><span>Shared claim · not spendable until verified</span><b className="pending-text">{inr(pendingIncomingPaise)}</b></div></div>}<button className="wide-outline" onClick={() => { setCode(""); setStep("receive-scan"); }}>Scan customer's payment confirmation</button>{(ledger.incomingReceipts ?? []).length > 0 && <div className="receipt-box"><b>Scanned offline confirmations</b>{(ledger.incomingReceipts ?? []).slice(0, 5).map((item) => <div key={item.id}><span>{inr(item.paise)} · {new Date(item.at).toLocaleString("en-IN")}</span><b className={item.status === "verified" ? "verified-tag" : "pending-text"}>{item.status === "verified" ? "Verified by server" : "Pending verification"}</b></div>)}</div>}<div className="payment-card"><label htmlFor="payment-amount">Payment amount (INR)</label><div className="amount-input"><span>₹</span><input id="payment-amount" type="number" min="1" max="1000000" step="1" inputMode="numeric" value={amount} onChange={(event) => setAmount(event.target.value)} /></div><div className="amount-presets">{[50, 100, 200, 350, 500, 1000].map((value) => <button type="button" key={value} className={amount === String(value) ? "preset selected" : "preset"} onClick={() => setAmount(String(value))}>₹{value}</button>)}</div><button className="primary-button full-button" disabled={!Number.isFinite(Number(amount)) || Number(amount) < 1 || Number(amount) > 1000000} onClick={() => { try { setRequest(newRequest(Math.round(Number(amount) * 100))); setMessage(""); } catch (error) { setMessage((error as Error).message); } }}>Generate payment QR <Icon name="arrow" /></button></div>{request && <div className="qr-result"><div className="qr-label"><span className="live-dot" /> PAYMENT REQUEST READY</div><div id="offlinepay-payment-qr" className="qr-image"><QRCodeSVG value={JSON.stringify(request)} size={220} marginSize={3} bgColor="#ffffff" fgColor="#101c2d" level="H" /></div><b>{inr(request.paise)}</b><span>Gupta Store · Valid for 5 minutes</span><small>Request ID: {request.id}</small><div className="qr-actions"><button className="wide-outline" onClick={copyPaymentRequest}>Copy payment code</button><button className="wide-outline" onClick={downloadPaymentQr}>Download QR</button></div><p className="qr-share-hint">Show this QR on your screen or download it so the customer can scan it from another phone.</p><button className="text-button" onClick={() => setRequest(null)}>Create another request</button></div>}<button className="back-link" onClick={() => { setStep("dashboard"); setRequest(null); }}>← Back to overview</button></>}

          {step === "receive-scan" && <><PageHeading eyebrow="CONFIRM OFFLINE PAYMENT" title="Scan payment receipt" subtitle="Ask the customer to display the confirmation QR shown after their offline payment." /><div className="scanner-card"><div className="scanner-frame"><Scanner onText={accept} /></div><div className="scanner-hint"><Icon name="scan" /><span>Scan the customer's confirmation QR</span></div><div className="or-divider"><span>OR ENTER CONFIRMATION CODE</span></div><textarea className="code-input" aria-label="Payment confirmation code" placeholder="Paste the confirmation code here" value={code} onChange={(event) => setCode(event.target.value)} /><button className="primary-button full-button" disabled={!code.trim()} onClick={() => accept(code)}>Record incoming payment <Icon name="arrow" /></button></div><p className="demo-caption">The amount is shown as pending and does not increase your available balance until server verification succeeds.</p><button className="back-link" onClick={() => setStep("receive")}>← Back</button></>}

          {step === "scan" && <><PageHeading eyebrow="PAY A NEARBY MERCHANT" title="Scan to pay" subtitle="Scan the merchant's OfflinePay QR code to get started." /><div className="scanner-card"><div className="scanner-frame"><Scanner onText={accept} /></div><div className="scanner-hint"><Icon name="scan" /><span>Align the QR code inside the frame</span></div><div className="or-divider"><span>OR ENTER PAYMENT CODE</span></div><textarea className="code-input" aria-label="Payment code" placeholder="Paste the payment code here" value={code} onChange={(event) => setCode(event.target.value)} /><button className="primary-button full-button" disabled={!code.trim()} onClick={() => accept(code)}>Continue <Icon name="arrow" /></button></div><button className="back-link" onClick={() => setStep("dashboard")}>← Back to overview</button></>}

          {step === "connecting" && <div className="state-card"><div className="connecting-rings"><span /><span /><span /><div><Icon name="bluetooth" /></div></div><span className="eyebrow">NEARBY CONNECTION</span><h2>Connect to {request?.merchant}</h2><p>{connectionLabel}</p>{bleAvailable ? <button className="primary-button full-button" onClick={connectBluetooth}>Connect compatible BLE device <Icon name="bluetooth" /></button> : <p className="demo-caption">Web Bluetooth is not available in this browser. Use a supported Chromium browser over HTTPS or localhost.</p>}<button className="secondary-light-button" onClick={connectDemo}>Continue with demo connection</button><small className="security-note">A real connection requires a compatible BLE peripheral implementing the OfflinePay GATT service.</small><button className="text-button" onClick={() => setStep("scan")}>Cancel</button></div>}

          {step === "confirm" && request && <div className="confirm-card"><button className="back-link" onClick={() => setStep("scan")}>← Cancel payment</button><span className="eyebrow">REVIEW YOUR PAYMENT</span><div className="merchant-avatar"><Icon name="store" /></div><h2>{request.merchant}</h2><p>OfflinePay merchant</p><strong>{inr(request.paise)}</strong><div className="confirm-details"><div><span>Paying from</span><b>Rahul's wallet</b></div><div><span>Available balance</span><b>{inr(ledger.customer)}</b></div><div><span>Connection</span><b className="pending-text">{connectionLabel}</b></div></div><button className="primary-button full-button" disabled={alreadyPaid} onClick={settle}>{alreadyPaid ? "Already paid" : "Confirm demo payment"} <Icon name="arrow" /></button><small className="security-note"><Icon name="shield" /> Demo settlement only. Real BLE data exchange and cryptographic settlement are not yet wired into this payment action.</small></div>}

          {step === "success" && txn && <div className="success-card"><div className="success-check">✓</div><span className="eyebrow">{txn.syncStatus === "synced" ? "SERVER PAYMENT RECORDED" : "LOCAL PAYMENT RECORDED"}</span><h2>{txn.syncStatus === "synced" ? "Payment synchronized." : "Payment saved on this device."}</h2><strong>{inr(txn.paise)}</strong><p>Payee: {txn.merchant}</p>{txn.syncStatus === "pending" && <div className="qr-result"><div className="qr-label"><span className="live-dot" /> SHOW THIS TO THE MERCHANT</div><div className="qr-image"><QRCodeSVG value={JSON.stringify(createPaymentReceipt(txn))} size={220} marginSize={3} bgColor="#ffffff" fgColor="#101c2d" level="H" /></div><b>Payment confirmation QR</b><span>Merchant scans this to record the incoming amount.</span><small>Transaction ID: {txn.id}</small><p className="qr-share-hint">Keep this screen open and let the merchant scan this QR. It is a pending claim, not proof of settlement.</p></div>}<div className="receipt-box"><div><span>Transaction ID</span><b>{txn.id}</b></div><div><span>Date & time</span><b>{new Date(txn.at).toLocaleString("en-IN")}</b></div><div><span>Verification</span><b>{txn.syncStatus === "synced" ? "Server-side payment RPC" : "Local demo checks"}</b></div><div><span>Storage</span><b>{txn.syncStatus === "synced" ? "Supabase + IndexedDB cache" : "IndexedDB · This device"}</b></div><div><span>Sync status</span><b className={txn.syncStatus === "synced" ? "verified-tag" : "pending-text"}>{txn.syncStatus === "synced" ? "Synchronized" : "Not synchronized"}</b></div></div><p className="demo-caption">{txn.syncStatus === "synced" ? "This demo transfer was recorded in the shared Supabase wallet ledger. It is simulated money, not a bank or UPI payment." : "This transaction is only stored locally. The merchant's scanned confirmation remains pending until this transaction is verified by the server."}</p><button className="primary-button full-button" onClick={() => { setStep("dashboard"); setTab("home"); setCode(""); setRequest(null); }}>Back to home <Icon name="arrow" /></button><button className="text-button" onClick={settle}>Test duplicate payment rejection</button></div>}
        </div>
        <footer className="app-footer"><span>OFFLINEPAY © 2026</span><span><i /> DEMO ENVIRONMENT · NOT REAL MONEY</span></footer>
      </section>

      <nav className="mobile-nav" aria-label="Mobile navigation">{navItems.map((item) => {
        const isPay = item.id === "wallet";
        const active = isPay ? step === "scan" || step === "receive" : tab === item.id && step === "dashboard";
        return <button key={item.id} aria-current={active ? "page" : undefined} className={active ? "mobile-nav-item active" : "mobile-nav-item"} onClick={() => { if (isPay) setStep(isCustomer ? "scan" : "receive"); else { setTab(item.id); setStep("dashboard"); } setMessage(""); }}><Icon name={isPay ? (isCustomer ? "scan" : "plus") : item.icon} /><span>{isPay ? (isCustomer ? "Scan" : "Receive") : item.label}</span></button>;
      })}</nav>
    </main>
  );
}

function PageHeading({ eyebrow, title, subtitle }: { eyebrow: string; title: string; subtitle: string }) {
  return <div className="page-heading"><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div>;
}

function TransactionList({ items, isCustomer }: { items: Txn[]; isCustomer: boolean }) {
  if (!items.length) return <div className="empty-state"><div className="empty-icon"><Icon name="activity" /></div><b>No transactions yet</b><p>Your payment activity will appear here.</p></div>;
  return <div className="transaction-list">{items.map((item) => <div className="transaction-row" key={item.id}><div className={isCustomer ? "transaction-icon outgoing" : "transaction-icon incoming"}>{isCustomer ? "↗" : "↙"}</div><div className="transaction-info"><b>{isCustomer ? item.merchant : "Rahul Sharma"}</b><span>{new Date(item.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })} · {item.syncStatus === "synced" ? "Synced to server" : "Pending sync"}</span></div><div className={isCustomer ? "transaction-amount debit" : "transaction-amount credit"}>{isCustomer ? "−" : "+"}{inr(item.paise)}</div></div>)}</div>;
}