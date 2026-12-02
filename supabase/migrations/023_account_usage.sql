-- =====================================================================
-- Migration 023: uso de cada conta — Pessoal ou Empresa
--
-- accounts.usage: 'pessoal' | 'empresa' | NULL (NULL = automático: bancos com
-- "Empresas"/"PJ"/"Business" no nome contam como Empresa, os demais como Pessoal).
-- O usuário escolhe na tela Contas. O Score Prycci (plano Pro) usa só as contas
-- Pessoais; transferências Empresa → Pessoal contam como renda (pró-labore).
-- A visão Empresa fica para o plano Business.
-- Idempotente; não altera dados existentes.
-- =====================================================================

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS usage TEXT;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounts_usage_check') THEN
    ALTER TABLE accounts ADD CONSTRAINT accounts_usage_check CHECK (usage IS NULL OR usage IN ('pessoal', 'empresa'));
  END IF;
END $$;
