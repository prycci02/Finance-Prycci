// Score Prycci — motor de cálculo (lib/score/engine.ts). Dados fictícios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyTransactions, computeScore, monthlySeries, weightedAverage, windowMonths, type ScoreInput, type ScoreTx } from "../src/lib/score/engine.ts";

let n = 0;
const tx = (accountId: string, date: string, amount: number, extra: Partial<ScoreTx> = {}): ScoreTx => ({
  id: `t${++n}`, accountId, accountKind: "bank", date, amount, type: amount < 0 ? "DEBIT" : "CREDIT", category: null, description: null, ...extra,
});

// Três meses fechados (set–nov) com salário de 8.000 e gastos de 3.000
function baseMonths(): ScoreTx[] {
  return ["2026-09", "2026-10", "2026-11"].flatMap((m) => [
    tx("pf", `${m}-05`, 8000, { category: "Transfers" }),
    tx("card", `${m}-10`, -3000, { accountKind: "card", category: "Shopping" }),
  ]);
}
const base = (over: Partial<ScoreInput> = {}): ScoreInput => ({
  today: "2026-12-02",
  transactions: baseMonths(),
  credit: { percent: 20, overLimitCards: 0, usedWithoutLimit: 0 },
  loans: [], bills: [], bankBalances: [1000], investmentsTotal: 30000,
  ...over,
});

test("transferência entre as próprias contas não é renda nem gasto (par de mesmo valor, até 2 dias)", () => {
  const out = tx("pj", "2026-11-03", -2500, { category: "Transfer - PIX" });
  const inn = tx("pf", "2026-11-04", 2500, { category: "Transfer - PIX" });
  const longe = tx("pf", "2026-11-20", 2500); // sem par: renda
  const k = classifyTransactions([out, inn, longe]);
  assert.equal(k.get(out.id), "own_transfer");
  assert.equal(k.get(inn.id), "own_transfer");
  assert.equal(k.get(longe.id), "income");
});

test("mesma conta não forma par de transferência", () => {
  const a = tx("pf", "2026-11-03", -100), b = tx("pf", "2026-11-03", 100);
  const k = classifyTransactions([a, b]);
  assert.equal(k.get(a.id), "expense");
  assert.equal(k.get(b.id), "income");
});

test("pagamento de fatura (categoria, descrição ou par com crédito no cartão) não é gasto; compra no cartão é", () => {
  const pagCartao = tx("card", "2026-11-10", 1500, { accountKind: "card", category: "Credit card payment" });
  const debitoConta = tx("pf", "2026-11-09", -1500, { category: "Transfers" });
  const porTexto = tx("pf", "2026-11-15", -200, { description: "PAGAMENTO FATURA CARTAO" });
  const compra = tx("card", "2026-11-12", -80, { accountKind: "card", category: "Groceries" });
  const k = classifyTransactions([pagCartao, debitoConta, porTexto, compra]);
  assert.equal(k.get(pagCartao.id), "card_payment");
  assert.equal(k.get(debitoConta.id), "card_payment");
  assert.equal(k.get(porTexto.id), "card_payment");
  assert.equal(k.get(compra.id), "expense");
});

test("aplicação e resgate de investimento não são renda nem gasto", () => {
  const aplic = tx("pf", "2026-11-02", -10600, { category: "Fixed income" });
  const resg = tx("pf", "2026-11-20", 10600, { category: "Proceeds interests and dividends" });
  const k = classifyTransactions([aplic, resg]);
  assert.equal(k.get(aplic.id), "investment");
  assert.equal(k.get(resg.id), "investment");
});

test("janela: 6 meses fechados, mês atual fora; meses antes dos dados não viram renda zero; recentes pesam mais", () => {
  assert.deepEqual(windowMonths("2026-12-02"), ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
  const txs = [tx("pf", "2026-09-05", 3000), tx("pf", "2026-10-05", 3000), tx("pf", "2026-11-05", 6000), tx("pf", "2026-12-01", 99999)];
  const s = monthlySeries(txs, classifyTransactions(txs), "2026-12-02");
  assert.deepEqual(s.map((m) => [m.mes, m.peso]), [["2026-09", 4], ["2026-10", 5], ["2026-11", 6]]);
  // (3000×4 + 3000×5 + 6000×6) ÷ 15 = 4.200 (média simples seria 4.000)
  assert.equal(weightedAverage(s, "renda"), 4200);
});

test("perfil saudável → Excelente, com texto em todos os critérios", () => {
  const r = computeScore(base());
  assert.equal(r.label, "Excelente");
  assert.equal(r.score, 120 + 200 + 150 + 200 + 150 + 150);
  for (const c of r.criterios) { assert.ok(c.motivo.length > 10, c.id); assert.ok(c.comoMelhorar.length > 10, c.id); }
});

test("reserva só pontua a partir de 1 mês de gastos", () => {
  const r0 = computeScore(base({ investmentsTotal: 1500, bankBalances: [1000] })); // 2.500 < 3.000/mês
  assert.equal(r0.criterios.find((c) => c.id === "reserva")!.pontos, 0);
  const r1 = computeScore(base({ investmentsTotal: 2500, bankBalances: [1000] })); // 3.500 ≥ 1 mês
  assert.equal(r1.criterios.find((c) => c.id === "reserva")!.pontos, 75);
});

test("dívidas: empréstimo, cheque especial, encargos, boleto vencido e cartão estourado descontam", () => {
  const txs = [...baseMonths(), tx("pf", "2026-11-15", -50, { category: "Late payment and overdraft costs" })];
  const r = computeScore(base({
    transactions: txs,
    loans: [{ outstanding: 50000 }],                    // ≈ 0,5 ano de renda → −30
    bankBalances: [-200],                               // cheque especial → −30
    bills: [{ dueDate: "2026-11-20", status: "PENDING", amount: 300 }], // vencido → −40
    credit: { percent: 105, overLimitCards: 1, usedWithoutLimit: 0 },  // → −30
  }));
  const d = r.criterios.find((c) => c.id === "dividas")!;
  assert.equal(d.pontos, 200 - 30 - 30 - 30 - 40 - 30); // encargo em 1 dos 3 meses → −30
  assert.match(d.motivo, /cheque especial/);
  assert.match(d.motivo, /vencido/);
});

test("faixas coerentes: critério zerado nunca dá 'Bom' nem 'Excelente'", () => {
  // Renda alta e boa em tudo, mas gasta mais do que ganha (comprometimento 0) e sem reserva (0)
  const txs = ["2026-09", "2026-10", "2026-11"].flatMap((m) => [tx("pf", `${m}-05`, 12000), tx("card", `${m}-10`, -13000, { accountKind: "card" })]);
  const r = computeScore(base({ transactions: txs, investmentsTotal: 0, bankBalances: [0] }));
  assert.ok(r.criterios.some((c) => c.pontos === 0));
  assert.ok(r.score >= 550, `score ${r.score} cairia em "Bom" pela soma`);
  assert.equal(r.label, "Regular");
});

test("Pessoal x Empresa: só contas Pessoais contam; Empresa → Pessoal é renda (pró-labore); Pessoal → Empresa é gasto", () => {
  const txs = ["2026-09", "2026-10", "2026-11"].flatMap((m) => [
    tx("pj", `${m}-02`, 20000, { scope: "empresa" }),                        // receita da empresa: fora da visão Pessoal
    tx("pj", `${m}-05`, -5000, { scope: "empresa" }), tx("pf", `${m}-05`, 5000, { scope: "pessoal" }),   // pró-labore
    tx("pf", `${m}-08`, -1000, { scope: "pessoal" }), tx("pj", `${m}-08`, 1000, { scope: "empresa" }),   // aporte na empresa
    tx("pf", `${m}-12`, -2000, { scope: "pessoal", accountKind: "card" }), // compra no cartão pessoal
  ]);
  const k = classifyTransactions(txs);
  assert.equal(k.get(txs[2].id), "cross_in");
  assert.equal(k.get(txs[1].id), "cross_out");
  const r = computeScore(base({ transactions: txs }));
  assert.equal(r.capacidade.rendaMedia, 5000, "só o pró-labore é renda pessoal");
  assert.equal(r.capacidade.gastosMedios, 3000, "cartão 2.000 + aporte 1.000");
  assert.equal(r.entreVisoes.recebido.valor, 15000);
  assert.match(r.criterios[0].motivo, /pró-labore/);
  // Visão Empresa (plano Business): receita 20.000 + aporte não é receita; pró-labore é gasto
  const e = computeScore(base({ transactions: txs, scope: "empresa" }));
  assert.equal(e.capacidade.rendaMedia, 20000);
  assert.equal(e.capacidade.gastosMedios, 5000);
});

test("empresa pagando a fatura do cartão pessoal conta como renda Pessoal (não some como 'fatura')", () => {
  const pag = tx("pj", "2026-11-10", -1200, { scope: "empresa" });
  const credCartao = tx("pfcard", "2026-11-11", 1200, { scope: "pessoal", accountKind: "card" });
  const k = classifyTransactions([pag, credCartao]);
  assert.equal(k.get(pag.id), "cross_out");
  assert.equal(k.get(credCartao.id), "cross_in");
});

test("sem nenhum mês fechado de dados → Indisponível", () => {
  const r = computeScore(base({ transactions: [tx("pf", "2026-12-01", 5000)] }));
  assert.equal(r.label, "Indisponível");
  assert.equal(r.score, 0);
});

test("bloco da IA leva os números calculados pelo código (renda, nota, critérios, categorias)", async () => {
  const { scoreAIContext } = await import("../src/lib/score/ai-context.ts");
  const r = computeScore(base());
  const txt = scoreAIContext(r);
  assert.match(txt, /não refaça contas/);
  assert.match(txt, /Renda real média: R\$ 8\.000,00\/mês/);
  assert.match(txt, new RegExp(`SCORE PRYCCI: ${r.score}/1000 — ${r.label}`));
  assert.match(txt, /Reserva: 150\/150/);
  assert.match(txt, /Shopping: R\$ 3\.000,00\/mês/);
});
