-- OfflinePay Production-Structured Supabase PostgreSQL Schema
-- Idempotent & non-destructive: safe to run on existing projects.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  email text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('customer', 'merchant')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  balance_paise bigint NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  offline_limit_paise bigint NOT NULL DEFAULT 50000 CHECK (offline_limit_paise >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL UNIQUE,
  sender_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  receiver_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'rejected')),
  payment_method text NOT NULL CHECK (payment_method IN ('qr', 'ble', 'online', 'offline')),
  device_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT transactions_no_self_transfer CHECK (sender_user_id <> receiver_user_id)
);

CREATE TABLE IF NOT EXISTS public.ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL REFERENCES public.transactions(transaction_id) ON DELETE RESTRICT,
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('debit', 'credit')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_entries_unique_leg UNIQUE (transaction_id, wallet_id, entry_type)
);

CREATE TABLE IF NOT EXISTS public.payment_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL UNIQUE,
  merchant_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'expired', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_identifier text NOT NULL,
  public_key text NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_user_device_unique UNIQUE (user_id, device_identifier)
);

CREATE TABLE IF NOT EXISTS public.sync_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL,
  device_id text NOT NULL,
  sync_status text NOT NULL CHECK (sync_status IN ('pending', 'synced', 'failed', 'duplicate')),
  error_message text,
  synced_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. INDEXES
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);
CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON public.wallets(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_sender_created ON public.transactions(sender_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_receiver_created ON public.transactions(receiver_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON public.transactions(status);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet_created ON public.ledger_entries(wallet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_user_created ON public.ledger_entries(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_requests_merchant ON public.payment_requests(merchant_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_requests_expires ON public.payment_requests(expires_at);
CREATE INDEX IF NOT EXISTS idx_devices_user ON public.devices(user_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_txn ON public.sync_logs(transaction_id, synced_at DESC);

-- ============================================================================
-- 3. UPDATED_AT & APPEND-ONLY TRIGGERS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_wallets_updated_at ON public.wallets;
CREATE TRIGGER trg_wallets_updated_at
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.prevent_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only and cannot be modified or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON public.ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

-- ============================================================================
-- 4. AUTH USER PROVISIONING TRIGGER
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_name text;
  v_initial_paise bigint;
BEGIN
  v_role := COALESCE(NEW.raw_user_meta_data->>'role', 'customer');
  IF v_role NOT IN ('customer', 'merchant') THEN
    v_role := 'customer';
  END IF;

  v_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''),
    split_part(COALESCE(NEW.email, 'User'), '@', 1)
  );

  v_initial_paise := CASE
    WHEN v_role = 'customer' AND COALESCE((NEW.raw_user_meta_data->>'demo_seed')::boolean, false) THEN 100000
    ELSE 0
  END;

  INSERT INTO public.profiles (id, full_name, email, role)
  VALUES (NEW.id, v_name, COALESCE(NEW.email, NEW.id::text || '@offlinepay.local'), v_role)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.wallets (user_id, balance_paise, currency)
  VALUES (NEW.id, v_initial_paise, 'INR')
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 5. ATOMIC PAYMENT PROCESSING & OFFLINE RECONCILIATION RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.process_wallet_transfer(
  p_sender_id uuid,
  p_receiver_id uuid,
  p_amount_paise bigint,
  p_transaction_id text,
  p_payment_method text DEFAULT 'qr',
  p_device_id text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid uuid := auth.uid();
  v_existing public.transactions%ROWTYPE;
  v_sender_wallet public.wallets%ROWTYPE;
  v_receiver_wallet public.wallets%ROWTYPE;
  v_receiver_profile public.profiles%ROWTYPE;
  v_completed_at timestamptz := now();
  v_new_sender_balance bigint;
  v_new_receiver_balance bigint;
BEGIN
  IF v_auth_uid IS NOT NULL AND v_auth_uid <> p_sender_id THEN
    RAISE EXCEPTION 'UNAUTHORIZED: sender does not match authenticated user';
  END IF;

  IF p_sender_id IS NULL OR p_receiver_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARTIES: sender and receiver are required';
  END IF;

  IF p_sender_id = p_receiver_id THEN
    RAISE EXCEPTION 'SELF_TRANSFER_UNSUPPORTED: cannot transfer to self';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: amount_paise must be positive';
  END IF;

  IF p_transaction_id IS NULL OR char_length(trim(p_transaction_id)) < 8 THEN
    RAISE EXCEPTION 'INVALID_TRANSACTION_ID: transaction_id is required';
  END IF;

  IF p_payment_method NOT IN ('qr', 'ble', 'online', 'offline') THEN
    RAISE EXCEPTION 'INVALID_METHOD: unsupported payment_method';
  END IF;

  SELECT * INTO v_receiver_profile
  FROM public.profiles
  WHERE id = p_receiver_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIVER_NOT_FOUND: receiver account does not exist';
  END IF;

  SELECT * INTO v_existing
  FROM public.transactions
  WHERE transaction_id = p_transaction_id;

  IF FOUND THEN
    IF v_existing.sender_user_id = p_sender_id
       AND v_existing.receiver_user_id = p_receiver_id
       AND v_existing.amount_paise = p_amount_paise THEN
      SELECT balance_paise INTO v_new_sender_balance
      FROM public.wallets
      WHERE user_id = p_sender_id;

      RETURN jsonb_build_object(
        'idempotent', true,
        'transaction_id', v_existing.transaction_id,
        'status', v_existing.status,
        'amount_paise', v_existing.amount_paise,
        'sender_user_id', v_existing.sender_user_id,
        'receiver_user_id', v_existing.receiver_user_id,
        'payment_method', v_existing.payment_method,
        'completed_at', v_existing.completed_at,
        'sender_balance_paise', v_new_sender_balance
      );
    ELSE
      RAISE EXCEPTION 'TXN_ID_CONFLICT: transaction_id already used with different payment details';
    END IF;
  END IF;

  IF p_sender_id < p_receiver_id THEN
    SELECT * INTO v_sender_wallet FROM public.wallets WHERE user_id = p_sender_id FOR UPDATE;
    SELECT * INTO v_receiver_wallet FROM public.wallets WHERE user_id = p_receiver_id FOR UPDATE;
  ELSE
    SELECT * INTO v_receiver_wallet FROM public.wallets WHERE user_id = p_receiver_id FOR UPDATE;
    SELECT * INTO v_sender_wallet FROM public.wallets WHERE user_id = p_sender_id FOR UPDATE;
  END IF;

  IF v_sender_wallet.id IS NULL THEN
    RAISE EXCEPTION 'SENDER_WALLET_NOT_FOUND: sender wallet does not exist';
  END IF;

  IF v_receiver_wallet.id IS NULL THEN
    RAISE EXCEPTION 'RECEIVER_WALLET_NOT_FOUND: receiver wallet does not exist';
  END IF;

  IF v_sender_wallet.balance_paise < p_amount_paise THEN
    RAISE EXCEPTION 'INSUFFICIENT_BALANCE: available balance is % paise', v_sender_wallet.balance_paise;
  END IF;

  v_new_sender_balance := v_sender_wallet.balance_paise - p_amount_paise;
  v_new_receiver_balance := v_receiver_wallet.balance_paise + p_amount_paise;

  UPDATE public.wallets
  SET balance_paise = v_new_sender_balance
  WHERE id = v_sender_wallet.id;

  UPDATE public.wallets
  SET balance_paise = v_new_receiver_balance
  WHERE id = v_receiver_wallet.id;

  INSERT INTO public.transactions (
    transaction_id,
    sender_user_id,
    receiver_user_id,
    amount_paise,
    status,
    payment_method,
    device_id,
    created_at,
    completed_at
  ) VALUES (
    p_transaction_id,
    p_sender_id,
    p_receiver_id,
    p_amount_paise,
    'completed',
    p_payment_method,
    p_device_id,
    v_completed_at,
    v_completed_at
  );

  INSERT INTO public.ledger_entries (transaction_id, wallet_id, user_id, entry_type, amount_paise)
  VALUES
    (p_transaction_id, v_sender_wallet.id, p_sender_id, 'debit', p_amount_paise),
    (p_transaction_id, v_receiver_wallet.id, p_receiver_id, 'credit', p_amount_paise);

  IF p_request_id IS NOT NULL THEN
    UPDATE public.payment_requests
    SET status = 'completed'
    WHERE request_id = p_request_id
      AND merchant_user_id = p_receiver_id
      AND status = 'pending';
  END IF;

  RETURN jsonb_build_object(
    'idempotent', false,
    'transaction_id', p_transaction_id,
    'status', 'completed',
    'amount_paise', p_amount_paise,
    'sender_user_id', p_sender_id,
    'receiver_user_id', p_receiver_id,
    'payment_method', p_payment_method,
    'completed_at', v_completed_at,
    'sender_balance_paise', v_new_sender_balance
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_offline_transfer(
  p_sender_id uuid,
  p_receiver_id uuid,
  p_amount_paise bigint,
  p_transaction_id text,
  p_device_id text,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_auth_uid IS NOT NULL AND v_auth_uid <> p_sender_id AND v_auth_uid <> p_receiver_id THEN
    RAISE EXCEPTION 'UNAUTHORIZED: caller is not a party to this offline transaction';
  END IF;

  v_result := public.process_wallet_transfer(
    p_sender_id,
    p_receiver_id,
    p_amount_paise,
    p_transaction_id,
    'offline',
    p_device_id,
    p_request_id
  );

  INSERT INTO public.sync_logs (transaction_id, device_id, sync_status, error_message)
  VALUES (
    p_transaction_id,
    COALESCE(p_device_id, 'unknown-device'),
    CASE WHEN (v_result->>'idempotent')::boolean THEN 'duplicate' ELSE 'synced' END,
    NULL
  );

  RETURN v_result;
EXCEPTION
  WHEN OTHERS THEN
    INSERT INTO public.sync_logs (transaction_id, device_id, sync_status, error_message)
    VALUES (p_transaction_id, COALESCE(p_device_id, 'unknown-device'), 'failed', SQLERRM);
    RAISE;
END;
$$;

-- ============================================================================
-- 6. ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select_own_or_merchant" ON public.profiles;
CREATE POLICY "profiles_select_own_or_merchant"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id OR role = 'merchant');

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "wallets_select_own" ON public.wallets;
CREATE POLICY "wallets_select_own"
  ON public.wallets FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "transactions_select_party" ON public.transactions;
CREATE POLICY "transactions_select_party"
  ON public.transactions FOR SELECT
  TO authenticated
  USING (auth.uid() = sender_user_id OR auth.uid() = receiver_user_id);

DROP POLICY IF EXISTS "ledger_entries_select_own" ON public.ledger_entries;
CREATE POLICY "ledger_entries_select_own"
  ON public.ledger_entries FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "payment_requests_select" ON public.payment_requests;
CREATE POLICY "payment_requests_select"
  ON public.payment_requests FOR SELECT
  TO authenticated
  USING (auth.uid() = merchant_user_id OR status = 'pending');

DROP POLICY IF EXISTS "payment_requests_insert_merchant" ON public.payment_requests;
CREATE POLICY "payment_requests_insert_merchant"
  ON public.payment_requests FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = merchant_user_id);

DROP POLICY IF EXISTS "payment_requests_update_merchant" ON public.payment_requests;
CREATE POLICY "payment_requests_update_merchant"
  ON public.payment_requests FOR UPDATE
  TO authenticated
  USING (auth.uid() = merchant_user_id)
  WITH CHECK (auth.uid() = merchant_user_id);

DROP POLICY IF EXISTS "devices_select_own" ON public.devices;
CREATE POLICY "devices_select_own"
  ON public.devices FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "devices_upsert_own" ON public.devices;
CREATE POLICY "devices_upsert_own"
  ON public.devices FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "devices_update_own" ON public.devices;
CREATE POLICY "devices_update_own"
  ON public.devices FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "sync_logs_select_party" ON public.sync_logs;
CREATE POLICY "sync_logs_select_party"
  ON public.sync_logs FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.transactions t
      WHERE t.transaction_id = sync_logs.transaction_id
        AND (t.sender_user_id = auth.uid() OR t.receiver_user_id = auth.uid())
    )
  );

REVOKE ALL ON FUNCTION public.process_wallet_transfer(uuid, uuid, bigint, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.process_wallet_transfer(uuid, uuid, bigint, text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.reconcile_offline_transfer(uuid, uuid, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reconcile_offline_transfer(uuid, uuid, bigint, text, text, text) TO authenticated;

-- ============================================================================
-- 7. REALTIME PUBLICATION
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'transactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.transactions;
  END IF;
END $$;
-- OfflinePay Shared Wallet & Transaction Synchronization Schema
-- Idempotent & safe to run in Supabase SQL Editor.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Shared demo wallets (matches existing OfflinePay accounts: customer & merchant)
CREATE TABLE IF NOT EXISTS public.offlinepay_wallets (
  account_id text PRIMARY KEY CHECK (account_id IN ('customer', 'merchant')),
  full_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('customer', 'merchant')),
  balance_paise bigint NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seed initial balances if not already present (Customer: ₹1,000 = 100000 paise, Merchant: ₹0 = 0 paise)
INSERT INTO public.offlinepay_wallets (account_id, full_name, role, balance_paise, currency)
VALUES
  ('customer', 'Rahul Sharma', 'customer', 100000, 'INR'),
  ('merchant', 'Gupta Store', 'merchant', 0, 'INR')
ON CONFLICT (account_id) DO NOTHING;

-- 2. Shared transactions table
CREATE TABLE IF NOT EXISTS public.offlinepay_transactions (
  id text PRIMARY KEY,
  v integer NOT NULL DEFAULT 1,
  sender_id text NOT NULL REFERENCES public.offlinepay_wallets(account_id),
  receiver_id text NOT NULL REFERENCES public.offlinepay_wallets(account_id),
  merchant text NOT NULL,
  paise bigint NOT NULL CHECK (paise > 0),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'pending', 'failed', 'rejected')),
  sync_status text NOT NULL DEFAULT 'synced' CHECK (sync_status IN ('synced', 'pending', 'failed')),
  expires_at bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offlinepay_no_self_transfer CHECK (sender_id <> receiver_id)
);

CREATE INDEX IF NOT EXISTS idx_offlinepay_txns_created
  ON public.offlinepay_transactions(created_at DESC);

-- Merchant-uploaded offline receipt claims. These are unverified and MUST NOT
-- affect spendable wallet balances until a trusted settlement proof exists.
CREATE TABLE IF NOT EXISTS public.offlinepay_incoming_claims (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{32}$'),
  merchant text NOT NULL CHECK (merchant = 'Gupta Store'),
  paise bigint NOT NULL CHECK (paise BETWEEN 100 AND 100000000),
  paid_at bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_offlinepay_incoming_claims_created
  ON public.offlinepay_incoming_claims(created_at DESC);

ALTER TABLE public.offlinepay_incoming_claims ENABLE ROW LEVEL SECURITY;

-- 3. Append-only double-entry ledger
CREATE TABLE IF NOT EXISTS public.offlinepay_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL REFERENCES public.offlinepay_transactions(id) ON DELETE RESTRICT,
  account_id text NOT NULL REFERENCES public.offlinepay_wallets(account_id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('debit', 'credit')),
  paise bigint NOT NULL CHECK (paise > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offlinepay_ledger_unique_leg UNIQUE (transaction_id, account_id, entry_type)
);

-- 4. Atomic payment processing RPC (with idempotency + row locking)
CREATE OR REPLACE FUNCTION public.offlinepay_process_payment(
  p_id text,
  p_merchant text,
  p_paise bigint,
  p_expires bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.offlinepay_transactions%ROWTYPE;
  v_customer public.offlinepay_wallets%ROWTYPE;
  v_merchant public.offlinepay_wallets%ROWTYPE;
  v_now_ms bigint := (extract(epoch FROM now()) * 1000)::bigint;
BEGIN
  IF p_id IS NULL OR p_id !~ '^[a-f0-9]{32}$' THEN
    RAISE EXCEPTION 'INVALID_REQUEST: This payment request ID is invalid.';
  END IF;

  IF p_paise IS NULL OR p_paise < 100 OR p_paise > 100000000 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: Enter an amount between ₹1 and ₹10,00,000.';
  END IF;

  -- Idempotency / replay check
  SELECT * INTO v_existing
  FROM public.offlinepay_transactions
  WHERE id = p_id;

  IF FOUND THEN
    IF v_existing.paise = p_paise AND v_existing.merchant = p_merchant THEN
      SELECT * INTO v_customer FROM public.offlinepay_wallets WHERE account_id = 'customer';
      SELECT * INTO v_merchant FROM public.offlinepay_wallets WHERE account_id = 'merchant';
      RETURN jsonb_build_object(
        'idempotent', true,
        'txn', jsonb_build_object(
          'v', v_existing.v,
          'id', v_existing.id,
          'merchant', v_existing.merchant,
          'paise', v_existing.paise,
          'expires', v_existing.expires_at,
          'at', (extract(epoch FROM v_existing.created_at) * 1000)::bigint,
          'status', v_existing.status,
          'syncStatus', v_existing.sync_status
        ),
        'customer', v_customer.balance_paise,
        'merchant', v_merchant.balance_paise
      );
    ELSE
      RAISE EXCEPTION 'REPLAY_CONFLICT: Replay rejected: this request ID was already used with different details.';
    END IF;
  END IF;

  IF p_expires < v_now_ms THEN
    RAISE EXCEPTION 'EXPIRED: This request expired. Ask the merchant for a new QR.';
  END IF;

  -- Lock both wallet rows in deterministic order to prevent concurrent double-spending
  SELECT * INTO v_customer FROM public.offlinepay_wallets WHERE account_id = 'customer' FOR UPDATE;
  SELECT * INTO v_merchant FROM public.offlinepay_wallets WHERE account_id = 'merchant' FOR UPDATE;

  IF v_customer.balance_paise < p_paise THEN
    RAISE EXCEPTION 'INSUFFICIENT_BALANCE: Not enough wallet balance.';
  END IF;

  UPDATE public.offlinepay_wallets
  SET balance_paise = balance_paise - p_paise, updated_at = now()
  WHERE account_id = 'customer'
  RETURNING * INTO v_customer;

  UPDATE public.offlinepay_wallets
  SET balance_paise = balance_paise + p_paise, updated_at = now()
  WHERE account_id = 'merchant'
  RETURNING * INTO v_merchant;

  INSERT INTO public.offlinepay_transactions (
    id, v, sender_id, receiver_id, merchant, paise, status, sync_status, expires_at
  ) VALUES (
    p_id, 1, 'customer', 'merchant', p_merchant, p_paise, 'completed', 'synced', p_expires
  )
  RETURNING * INTO v_existing;

  INSERT INTO public.offlinepay_ledger_entries (transaction_id, account_id, entry_type, paise)
  VALUES
    (p_id, 'customer', 'debit', p_paise),
    (p_id, 'merchant', 'credit', p_paise);

  -- Reconcile a previously uploaded claim only after the matching payment has
  -- been atomically settled into the shared wallet ledger.
  UPDATE public.offlinepay_incoming_claims
  SET status = 'verified'
  WHERE id = p_id AND merchant = p_merchant AND paise = p_paise;

  RETURN jsonb_build_object(
    'idempotent', false,
    'txn', jsonb_build_object(
      'v', v_existing.v,
      'id', v_existing.id,
      'merchant', v_existing.merchant,
      'paise', v_existing.paise,
      'expires', v_existing.expires_at,
      'at', (extract(epoch FROM v_existing.created_at) * 1000)::bigint,
      'status', v_existing.status,
      'syncStatus', v_existing.sync_status
    ),
    'customer', v_customer.balance_paise,
    'merchant', v_merchant.balance_paise
  );
END;
$$;

-- 5. Demo reset RPC (used by Profile -> Reset demo data)
CREATE OR REPLACE FUNCTION public.offlinepay_reset_demo()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.offlinepay_ledger_entries WHERE id IS NOT NULL;
  DELETE FROM public.offlinepay_transactions WHERE id IS NOT NULL;
  DELETE FROM public.offlinepay_incoming_claims WHERE id IS NOT NULL;
  UPDATE public.offlinepay_wallets SET balance_paise = 100000, updated_at = now() WHERE account_id = 'customer';
  UPDATE public.offlinepay_wallets SET balance_paise = 0, updated_at = now() WHERE account_id = 'merchant';
  RETURN jsonb_build_object('customer', 100000, 'merchant', 0);
END;
$$;

-- 6. RLS Policies (read-only for anon/authenticated Realtime; writes strictly via server-side service role / RPC)
ALTER TABLE public.offlinepay_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offlinepay_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offlinepay_ledger_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "offlinepay_wallets_read" ON public.offlinepay_wallets;
CREATE POLICY "offlinepay_wallets_read"
  ON public.offlinepay_wallets FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "offlinepay_transactions_read" ON public.offlinepay_transactions;
CREATE POLICY "offlinepay_transactions_read"
  ON public.offlinepay_transactions FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "offlinepay_ledger_read" ON public.offlinepay_ledger_entries;
CREATE POLICY "offlinepay_ledger_read"
  ON public.offlinepay_ledger_entries FOR SELECT
  TO anon, authenticated
  USING (true);

-- 7. Enable Supabase Realtime on wallets & transactions
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'offlinepay_wallets'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.offlinepay_wallets;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'offlinepay_transactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.offlinepay_transactions;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'offlinepay_incoming_claims'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.offlinepay_incoming_claims;
  END IF;
END $$;

