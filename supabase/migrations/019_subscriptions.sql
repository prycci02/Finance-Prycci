-- =====================================================================
-- Migration 019: Assinaturas (Mercado Pago — API de Assinaturas/preapproval)
--
-- subscriptions   : uma linha por assinatura criada no provedor.
-- billing_events  : cada aviso (webhook) recebido, para não processar o
--                   mesmo aviso duas vezes (idempotência).
-- user_plans.plan_expires_at : até quando o plano pago vale. Passou da
--                   data → o app trata como Free, mesmo sem novo webhook.
--                   NULL = sem vencimento (planos dados à mão, ex.: dono).
-- Idempotente.
-- =====================================================================

CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'mercadopago',
  provider_customer_id TEXT,             -- payer_id no Mercado Pago
  provider_subscription_id TEXT UNIQUE,  -- id do preapproval
  plan TEXT NOT NULL CHECK (plan IN ('pro', 'business')),
  status TEXT NOT NULL DEFAULT 'pending', -- pending | authorized | paused | cancelled
  amount NUMERIC(10, 2),
  current_period_end TIMESTAMPTZ,        -- próxima cobrança / fim do período pago
  last_payment_status TEXT,              -- approved | rejected | refunded | charged_back ...
  last_payment_at TIMESTAMPTZ,
  cancel_at TIMESTAMPTZ,                 -- quando o acesso pago termina após cancelar
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,                   -- provedor:id do aviso
  provider TEXT NOT NULL DEFAULT 'mercadopago',
  type TEXT,
  resource_id TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  error TEXT
);

ALTER TABLE user_plans ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ;
ALTER TABLE user_plans ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();

-- Segurança: mesmas regras da migration 017
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_read_own ON subscriptions;
CREATE POLICY users_read_own ON subscriptions FOR SELECT TO authenticated USING (auth.uid()::text = user_id);
-- billing_events: sem policy → ninguém lê pela API pública
