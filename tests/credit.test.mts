// Bug 3 — "Crédito Utilizado 140%": cálculo do crédito usado.
// Valores fictícios que reproduzem o cenário real (cartões duplicados por reconexão,
// cartão sem limite informado, saldo negativo = crédito a favor).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardUsed, inferCreditLimit, summarizeCredit, type CreditCardInput } from "../src/lib/credit-summary.ts";

const card = (id: string, balance: number, creditLimit: number | null, source: "pluggy" | "manual" = "pluggy"): CreditCardInput =>
  ({ id, name: `Cartão ${id}`, institution: `Banco ${id}`, balance, creditLimit, source });

// Como era: soma de |saldo| de TODOS os cartões (inclusive conexões apagadas) ÷ soma dos limites
const oldPercent = (cards: CreditCardInput[]) =>
  Math.round((cards.reduce((s, c) => s + Math.abs(c.balance), 0) / cards.reduce((s, c) => s + (c.creditLimit || 0), 0)) * 100);

test("cenário do bug: antes inflado (123%); depois só cartões ativos e com limite (70%)", () => {
  const ativos = [card("A", 1000, 1000), card("B", 1500, 0), card("C", 400, 1000)];
  const apagados = [card("A-antigo", 1000, 1000), card("C-antigo", 1000, 1000)]; // conexão antiga do mesmo banco
  assert.equal(oldPercent([...ativos, ...apagados]), 123); // 4.900 ÷ 4.000

  const s = summarizeCredit(ativos); // a consulta já tira os apagados (lib/credit.ts)
  assert.equal(s.used, 2900, "tudo o que se deve");
  assert.equal(s.limit, 2000, "só limites informados");
  assert.equal(s.usedWithLimit, 1400);
  assert.equal(s.percent, 70, "1.400 de 2.000 — o cartão sem limite não infla o percentual");
  assert.equal(s.usedWithoutLimit, 1500);
  assert.deepEqual(s.cardsWithoutLimit.map((c) => c.institution), ["Banco B"]);
  assert.equal(s.available, 600);
});

test("sinal: saldo negativo no cartão da Pluggy é crédito a favor, não dívida", () => {
  assert.equal(cardUsed(-250, "pluggy"), 0);
  assert.equal(cardUsed(800, "pluggy"), 800);
  // Extrato importado: o arquivo traz a dívida negativa
  assert.equal(cardUsed(-800, "manual"), 800);
  const s = summarizeCredit([card("X", -250, 1000), card("Y", 500, 1000)]);
  assert.equal(s.used, 500);
  assert.equal(s.percent, 25);
});

test("cartão acima do limite mostra o percentual real (pode passar de 100%)", () => {
  const s = summarizeCredit([card("Z", 2100, 2000)]);
  assert.equal(s.percent, 105);
  assert.equal(s.cards[0].available, 0);
});

test("nenhum cartão com limite → percentual nulo (tela mostra 'limite não informado')", () => {
  const s = summarizeCredit([card("B", 1500, null)]);
  assert.equal(s.percent, null);
  assert.equal(s.limit, 0);
  assert.equal(s.used, 1500);
});

test("limite deduzido quando o banco só informa o disponível", () => {
  assert.equal(inferCreditLimit({ creditLimit: 700, availableCreditLimit: 0 }, 736.12), 700);
  assert.equal(inferCreditLimit({ creditLimit: 0, availableCreditLimit: 300 }, 1200), 1500);
  assert.equal(inferCreditLimit({ creditLimit: 0, availableCreditLimit: 0 }, 3298.52), 0, "sem dado nenhum: não inventa");
  assert.equal(inferCreditLimit(null, 100), 0);
});
