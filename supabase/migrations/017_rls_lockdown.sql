-- =====================================================================
-- Migration 017: Fechar o acesso direto pela API do Supabase (RLS)
--
-- Antes: várias tabelas tinham a policy "Allow all" (USING true) para o
-- papel public — qualquer pessoa com a chave anon (que é pública, vai no
-- navegador) conseguia ler e alterar todos os dados financeiros.
--
-- Agora:
--   * todas as policies antigas são removidas;
--   * RLS fica ligado em todas as tabelas do schema public;
--   * tabelas com user_id ganham UMA policy: o usuário logado só LÊ as
--     próprias linhas. Ninguém grava pela API (o app grava pelo servidor,
--     conectado como postgres, que não passa pelo RLS).
--   * loans / credit_score / credit_cards sem dono ('default') são ligados
--     ao dono do pluggy_item correspondente, quando possível.
--
-- Idempotente: pode ser rodada mais de uma vez.
-- =====================================================================

DO $$
DECLARE
  p record;
  t record;
BEGIN
  FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p.policyname, p.tablename);
  END LOOP;

  FOR t IN
    SELECT c.relname AS name,
           EXISTS (SELECT 1 FROM information_schema.columns i
                   WHERE i.table_schema = 'public' AND i.table_name = c.relname AND i.column_name = 'user_id') AS has_uid
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.name);
    IF t.has_uid THEN
      EXECUTE format(
        'CREATE POLICY users_read_own ON public.%I FOR SELECT TO authenticated USING (auth.uid()::text = user_id)',
        t.name);
    END IF;
  END LOOP;
END $$;

-- Empréstimos sem dono → dono do banco (pluggy_item) de onde vieram
UPDATE loans l SET user_id = pi.user_id
FROM pluggy_items pi
WHERE l.item_id = pi.id AND (l.user_id IS NULL OR l.user_id = 'default');

-- Cartões sem dono → dono da conta de onde vieram
UPDATE credit_cards cc SET user_id = a.user_id
FROM accounts a
WHERE cc.account_id = a.id AND (cc.user_id IS NULL OR cc.user_id = 'default');

-- Observação: em 30/11/2026 o único score com user_id 'default' foi passado
-- manualmente para a conta do dono (não há como deduzir o dono pelo banco).
