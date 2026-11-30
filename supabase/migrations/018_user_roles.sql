-- =====================================================================
-- Migration 018: Papel do usuário (user | owner)
--
-- O dono do app (role = 'owner') tem acesso total sempre, sem depender de
-- assinatura, e é quem pode usar rotas administrativas.
-- Todo mundo começa como 'user'.
-- Idempotente.
-- =====================================================================

ALTER TABLE user_plans ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_plans_role_check') THEN
    ALTER TABLE user_plans ADD CONSTRAINT user_plans_role_check CHECK (role IN ('user', 'owner'));
  END IF;
END $$;

-- Garante a linha do dono e marca como owner
INSERT INTO user_plans (user_id, plan, status, role)
SELECT id::text, 'business', 'active', 'owner' FROM auth.users WHERE email = 'prycci02@gmail.com'
ON CONFLICT (user_id) DO UPDATE SET role = 'owner';
