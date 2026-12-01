-- =====================================================================
-- Migration 020: Ordem dos avisos de assinatura
--
-- provider_updated_at = "last_modified" da assinatura no Mercado Pago.
-- Uma gravação só acontece se o estado lido for igual ou mais novo que o
-- já salvo — assim, avisos que chegam fora de ordem (ou duas leituras ao
-- mesmo tempo) nunca colocam um estado velho por cima de um novo.
-- Idempotente.
-- =====================================================================

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_updated_at TIMESTAMPTZ;
