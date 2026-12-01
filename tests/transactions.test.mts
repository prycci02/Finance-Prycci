// Bug 2 — "Últimos 30 dias" zerado: gravação das transações vindas da Pluggy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeAmount, toBrazilDate, transactionsFrom } from "../src/lib/pluggy/transactions.ts";

test("sinal segue o type: saída negativa, entrada positiva — inclusive no cartão", () => {
  // Cartão na Pluggy: compra vem DEBIT com valor POSITIVO; pagamento/estorno vem CREDIT NEGATIVO
  assert.equal(normalizeAmount(120.5, "DEBIT"), -120.5);
  assert.equal(normalizeAmount(-300, "CREDIT"), 300);
  // Conta corrente já vem coerente: não muda
  assert.equal(normalizeAmount(-45, "DEBIT"), -45);
  assert.equal(normalizeAmount(1000, "CREDIT"), 1000);
  // Sem type: mantém
  assert.equal(normalizeAmount(-7, null), -7);
});

test("data da transação no fuso de Brasília", () => {
  assert.equal(toBrazilDate("2026-11-15T03:00:00.000Z"), "2026-11-15", "meia-noite em Brasília");
  assert.equal(toBrazilDate("2026-11-15T01:30:00.000Z"), "2026-11-14", "22h30 de 14/11 em Brasília (em UTC já é 15/11)");
  assert.equal(toBrazilDate(new Date("2026-11-15T23:24:38.545Z")), "2026-11-15");
  assert.equal(toBrazilDate("2026-11-15"), "2026-11-15");
  assert.throws(() => toBrazilDate("lixo"));
});

test("janela de busca: 90 dias na primeira vez, 30 depois", () => {
  const now = new Date("2026-12-01T15:00:00Z");
  assert.equal(transactionsFrom(null, now), "2026-09-02");
  assert.equal(transactionsFrom("2026-11-30T10:00:00Z", now), "2026-11-01");
});
