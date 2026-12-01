-- =====================================================================
-- Migration 022: sinal das transações coerente com o tipo
--
-- Convenção do app: saída NEGATIVA, entrada POSITIVA (como nos extratos importados).
-- A Pluggy manda compras de cartão de crédito com valor POSITIVO; até esta correção o
-- sync gravava assim e o dashboard somava essas compras como RECEITA.
-- O sync novo já grava normalizado; aqui corrigimos as linhas antigas.
-- Idempotente (rodar de novo não muda nada).
-- =====================================================================

UPDATE transactions
SET amount = CASE WHEN type = 'DEBIT' THEN -ABS(amount) ELSE ABS(amount) END
WHERE type IN ('DEBIT', 'CREDIT')
  AND ((type = 'DEBIT' AND amount > 0) OR (type = 'CREDIT' AND amount < 0));
