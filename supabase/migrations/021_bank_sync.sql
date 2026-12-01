-- =====================================================================
-- Migration 021: Sincronização automática, avisos de reconexão e
--                importação de extrato (OFX/CSV)
--
-- pluggy_items ganha:
--   source            'pluggy' (conexão Open Finance) | 'manual' (extrato importado)
--   last_synced_at    última vez que os dados foram puxados com sucesso
--   last_sync_error   mensagem do último erro de sincronização (NULL = ok)
--   needs_reconnect   TRUE quando o usuário precisa refazer o login no banco
--   status_reason     código do problema (ex.: INVALID_CREDENTIALS, CONSENT_EXPIRED)
--   status_checked_at última vez que o status foi conferido na Pluggy
--
-- pluggy_webhook_events: cada aviso recebido da Pluggy (idempotência e histórico).
-- Idempotente.
-- =====================================================================

ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'pluggy';
ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;
ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS last_sync_error TEXT;
ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS needs_reconnect BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS status_reason TEXT;
ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS status_checked_at TIMESTAMPTZ;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pluggy_items_source_check') THEN
    ALTER TABLE pluggy_items ADD CONSTRAINT pluggy_items_source_check CHECK (source IN ('pluggy', 'manual'));
  END IF;
END $$;

-- Fila do sync diário: conexões Pluggy mais antigas primeiro
CREATE INDEX IF NOT EXISTS idx_pluggy_items_sync_queue
  ON pluggy_items (source, last_synced_at NULLS FIRST);

-- Conexões antigas: considerar a data de atualização das contas como "última sync"
UPDATE pluggy_items pi SET last_synced_at = sub.max_upd
FROM (SELECT item_id, MAX(updated_at) AS max_upd FROM accounts GROUP BY item_id) sub
WHERE sub.item_id = pi.id AND pi.last_synced_at IS NULL;

CREATE TABLE IF NOT EXISTS pluggy_webhook_events (
  event_id TEXT PRIMARY KEY,            -- eventId enviado pela Pluggy
  event TEXT NOT NULL,                  -- ex.: item/error
  item_id TEXT,                         -- id do item na Pluggy
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_pluggy_webhook_events_item ON pluggy_webhook_events (item_id, received_at DESC);

-- Segurança: sem policy → ninguém lê pela API pública (só o servidor)
ALTER TABLE pluggy_webhook_events ENABLE ROW LEVEL SECURITY;
