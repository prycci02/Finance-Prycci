// Score Prycci — motor de cálculo (puro, sem banco de dados: testável com node --test).
//
// Regra de ouro (docs/VISAO-COPILOTO-IA.md): "a conta é do código". Todos os números, notas e textos
// de explicação saem daqui, com fórmulas fixas; a IA só recebe o resultado pronto.
//
// Critérios (total 1000):
//   Renda real ............ 150   média ponderada dos últimos 6 meses fechados (recentes pesam mais)
//   Comprometimento ....... 200   gastos reais ÷ renda real
//   Uso do crédito ........ 150   % do limite usado nos cartões com limite informado
//   Dívidas ............... 200   empréstimos em aberto, cheque especial, atrasos/encargos, faturas/boletos vencidos, cartão acima do limite
//   Regularidade .......... 150   meses com renda e estabilidade da renda
//   Reserva ............... 150   investimentos + saldo positivo; só pontua acima de 1 mês de gastos
//
// "Renda real" e "gastos reais" excluem: transferências entre as próprias contas (pares de mesmo valor
// entre contas diferentes em até 2 dias, e as categorias de transferência de mesma titularidade),
// pagamentos de fatura de cartão, aplicações/resgates de investimento e créditos no cartão (pagamento/estorno).
//
// Visão Pessoal x Empresa (accounts.usage — ver lib/account-usage.ts): o score usa só as contas da
// visão pedida (o plano Pro usa "pessoal"). Transferência entre contas de visões diferentes não é
// interna: Empresa → Pessoal é RENDA na visão Pessoal (pró-labore); Pessoal → Empresa é GASTO
// (aporte na empresa). A visão "empresa" já é calculável, para o plano Business no futuro.

export type Scope = "pessoal" | "empresa";

export interface ScoreTx {
  id: string;
  accountId: string;
  accountKind: "bank" | "card";
  scope?: Scope;              // uso da conta (padrão: pessoal)
  date: string;               // AAAA-MM-DD
  amount: number;             // saída negativa, entrada positiva (convenção do app)
  type: string | null;        // DEBIT | CREDIT
  category: string | null;    // categoria da Pluggy (em inglês)
  description: string | null;
}

export interface ScoreInput {
  today: string;              // AAAA-MM-DD
  scope?: Scope;              // visão calculada (padrão: pessoal). Os demais campos já vêm filtrados por ela,
  transactions: ScoreTx[];    // exceto transactions: TODAS as contas (para achar as transferências entre visões)
  credit: { percent: number | null; overLimitCards: number; usedWithoutLimit: number };
  loans: { outstanding: number }[];
  bills: { dueDate: string | null; status: string | null; amount: number }[];
  bankBalances: number[];     // saldos das contas que não são cartão
  investmentsTotal: number;
}

// cross_in / cross_out: transferência recebida de / enviada para uma conta da OUTRA visão
export type TxKind = "income" | "expense" | "own_transfer" | "card_payment" | "investment" | "card_credit" | "cross_in" | "cross_out";

export interface Criterion {
  id: "renda" | "comprometimento" | "credito" | "dividas" | "regularidade" | "reserva";
  nome: string;
  pontos: number;
  max: number;
  motivo: string;           // por que a nota
  comoMelhorar: string;     // o que fazer
}

export interface MonthSummary { mes: string; renda: number; gastos: number; peso: number }

export interface ScoreResult {
  score: number;
  label: "Excelente" | "Bom" | "Regular" | "Baixo" | "Indisponível";
  color: "green" | "yellow" | "orange" | "red";
  criterios: Criterion[];
  capacidade: {
    rendaMedia: number; gastosMedios: number; disponivelMensal: number; parcelaMaxSugerida: number;
    credito12x: number; credito24x: number; credito36x: number;
  };
  janela: { meses: MonthSummary[]; mesesComDados: number };
  exclusoes: Record<"transferenciasProprias" | "pagamentosFatura" | "investimentos" | "creditosCartao", { qtd: number; valor: number }>;
  // Transferências com a outra visão que ENTRARAM na conta: pró-labore (Pessoal) — já somado na renda
  entreVisoes: { recebido: { qtd: number; valor: number }; enviado: { qtd: number; valor: number } };
  // Gastos REAIS por categoria (média mensal na janela, maiores primeiro; categoria da Pluggy em inglês)
  categorias: { categoria: string; mediaMensal: number }[];
  scope: Scope;
}

// ---------- Classificação das transações ----------

const OWN_TRANSFER_CATEGORIES = new Set(["Same person transfer", "Transfer - Internal"]);
const CARD_PAYMENT_CATEGORIES = new Set(["Credit card payment"]);
const INVESTMENT_CATEGORIES = new Set(["Investments", "Fixed income", "Variable income", "Proceeds interests and dividends", "Investment funds", "Pension"]);
const DEBT_COST_CATEGORIES = new Set(["Late payment and overdraft costs", "Interests charged"]);
const CARD_PAYMENT_TEXT = /fatura|pagamento (de )?cart|pgto\.? ?cart|pag(amento)? fatura/i;

const dayNum = (d: string) => Math.floor(Date.parse(d + "T12:00:00Z") / 86_400_000);
const near = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) < 0.01;

export function classifyTransactions(txs: ScoreTx[]): Map<string, TxKind> {
  const kind = new Map<string, TxKind>();
  const isCredit = (t: ScoreTx) => (t.type ? t.type === "CREDIT" : t.amount > 0);

  // 1. Regras diretas por categoria / tipo de conta
  for (const t of txs) {
    if (t.category && INVESTMENT_CATEGORIES.has(t.category)) kind.set(t.id, "investment");
    else if (t.category && OWN_TRANSFER_CATEGORIES.has(t.category)) kind.set(t.id, "own_transfer");
    else if (t.category && CARD_PAYMENT_CATEGORIES.has(t.category)) kind.set(t.id, "card_payment");
    else if (t.accountKind === "card" && isCredit(t)) kind.set(t.id, "card_credit"); // pagamento/estorno no cartão
    else if (t.accountKind === "bank" && !isCredit(t) && t.description && CARD_PAYMENT_TEXT.test(t.description)) kind.set(t.id, "card_payment");
  }

  // 2. Pagamento de fatura pela conta: débito em conta com o mesmo valor de um crédito no cartão (até 3 dias)
  const cardCredits = txs.filter((t) => t.accountKind === "card" && isCredit(t));
  const usedCard = new Set<string>();
  for (const d of txs.filter((t) => t.accountKind === "bank" && !isCredit(t) && !kind.has(t.id))) {
    const m = cardCredits.find((c) => !usedCard.has(c.id) && near(c.amount, d.amount) && Math.abs(dayNum(c.date) - dayNum(d.date)) <= 3);
    if (!m) continue;
    usedCard.add(m.id);
    if ((m.scope ?? "pessoal") === (d.scope ?? "pessoal")) {
      kind.set(d.id, "card_payment");
    } else {
      // Conta de uma visão pagando o cartão da outra (ex.: a empresa paga a fatura do cartão pessoal):
      // é dinheiro passando de uma visão para a outra, como o pró-labore.
      kind.set(m.id, "cross_in"); kind.set(d.id, "cross_out");
    }
  }

  // 3. Transferência entre as próprias contas: crédito numa conta + débito de mesmo valor em OUTRA conta (até 2 dias)
  const free = (t: ScoreTx) => !kind.has(t.id) && t.accountKind === "bank";
  const credits = txs.filter((t) => free(t) && isCredit(t)).sort((a, b) => a.date.localeCompare(b.date));
  const debits = txs.filter((t) => free(t) && !isCredit(t));
  const usedDebit = new Set<string>();
  for (const c of credits) {
    let best: ScoreTx | null = null, bestGap = 99;
    for (const d of debits) {
      if (usedDebit.has(d.id) || d.accountId === c.accountId || !near(d.amount, c.amount)) continue;
      const gap = Math.abs(dayNum(d.date) - dayNum(c.date));
      if (gap <= 2 && gap < bestGap) { best = d; bestGap = gap; }
    }
    if (!best) continue;
    usedDebit.add(best.id);
    if ((c.scope ?? "pessoal") === (best.scope ?? "pessoal")) {
      kind.set(c.id, "own_transfer"); kind.set(best.id, "own_transfer");
    } else {
      kind.set(c.id, "cross_in"); kind.set(best.id, "cross_out"); // ex.: Empresa → Pessoal (pró-labore)
    }
  }

  // 4. O resto: entrada = renda, saída = gasto
  for (const t of txs) if (!kind.has(t.id)) kind.set(t.id, isCredit(t) ? "income" : "expense");
  return kind;
}

// ---------- Janela de 6 meses ----------

// Os 6 meses FECHADOS antes do mês de hoje (o mês corrente fica de fora: está incompleto).
export function windowMonths(today: string, n = 6): string[] {
  const [y, m] = today.split("-").map(Number);
  const out: string[] = [];
  for (let i = n; i >= 1; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out; // do mais antigo para o mais recente
}

// Peso maior nos meses recentes: 1, 2, 3, 4, 5, 6 (do mais antigo ao mais recente).
// Meses antes do início dos dados não contam (não viram "renda zero").
// O que conta como renda/gasto na visão: além de income/expense, transferência recebida da outra
// visão é renda na Pessoal (pró-labore) e aporte (não é receita) na Empresa; enviada é gasto nas duas.
export function countsAs(k: TxKind | undefined, scope: Scope): "renda" | "gasto" | null {
  if (k === "income") return "renda";
  if (k === "expense" || k === "cross_out") return "gasto";
  if (k === "cross_in") return scope === "pessoal" ? "renda" : null;
  return null;
}

export function monthlySeries(allTxs: ScoreTx[], kinds: Map<string, TxKind>, today: string, scope: Scope = "pessoal"): MonthSummary[] {
  const months = windowMonths(today);
  const txs = allTxs.filter((t) => (t.scope ?? "pessoal") === scope);
  const first = txs.reduce<string | null>((min, t) => (min === null || t.date < min ? t.date : min), null);
  return months.flatMap((mes, i) => {
    // O mês conta se os dados começam até o dia 7 dele
    if (!first || first > `${mes}-07`) return [];
    let renda = 0, gastos = 0;
    for (const t of txs) {
      if (!t.date.startsWith(mes)) continue;
      const c = countsAs(kinds.get(t.id), scope);
      if (c === "renda") renda += Math.abs(t.amount);
      else if (c === "gasto") gastos += Math.abs(t.amount);
    }
    return [{ mes, renda: round2(renda), gastos: round2(gastos), peso: i + 1 }];
  });
}

export function weightedAverage(series: MonthSummary[], key: "renda" | "gastos"): number {
  const w = series.reduce((s, m) => s + m.peso, 0);
  return w > 0 ? round2(series.reduce((s, m) => s + m[key] * m.peso, 0) / w) : 0;
}

// ---------- Notas ----------

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: number) => `${Math.round(v * 100)}%`;
function round2(v: number) { return Math.round(v * 100) / 100; }

export function computeScore(input: ScoreInput): ScoreResult {
  const scope: Scope = input.scope ?? "pessoal";
  const kinds = classifyTransactions(input.transactions);
  const series = monthlySeries(input.transactions, kinds, input.today, scope);
  const renda = weightedAverage(series, "renda");
  const gastos = weightedAverage(series, "gastos");
  // Daqui em diante, só as transações das contas da visão
  const scopeTxs = input.transactions.filter((t) => (t.scope ?? "pessoal") === scope);

  const exclusoes = { transferenciasProprias: { qtd: 0, valor: 0 }, pagamentosFatura: { qtd: 0, valor: 0 }, investimentos: { qtd: 0, valor: 0 }, creditosCartao: { qtd: 0, valor: 0 } };
  const entreVisoes = { recebido: { qtd: 0, valor: 0 }, enviado: { qtd: 0, valor: 0 } };
  const bucket: Partial<Record<TxKind, keyof typeof exclusoes>> = { own_transfer: "transferenciasProprias", card_payment: "pagamentosFatura", investment: "investimentos", card_credit: "creditosCartao" };
  const inWindow = new Set(series.map((m) => m.mes));
  for (const t of scopeTxs) {
    if (!inWindow.has(t.date.slice(0, 7))) continue;
    const k = kinds.get(t.id) as TxKind;
    const b = bucket[k];
    if (b) { exclusoes[b].qtd++; exclusoes[b].valor = round2(exclusoes[b].valor + Math.abs(t.amount)); }
    const x = k === "cross_in" ? entreVisoes.recebido : k === "cross_out" ? entreVisoes.enviado : null;
    if (x) { x.qtd++; x.valor = round2(x.valor + Math.abs(t.amount)); }
  }

  const porCategoria = new Map<string, number>();
  for (const t of scopeTxs) {
    if (!inWindow.has(t.date.slice(0, 7)) || countsAs(kinds.get(t.id), scope) !== "gasto") continue;
    const cat = t.category || "Outros";
    porCategoria.set(cat, (porCategoria.get(cat) ?? 0) + Math.abs(t.amount));
  }
  const categorias = Array.from(porCategoria.entries())
    .map(([categoria, total]) => ({ categoria, mediaMensal: round2(total / Math.max(series.length, 1)) }))
    .sort((a, b) => b.mediaMensal - a.mediaMensal)
    .slice(0, 10);

  const capacidade = (() => {
    const disponivel = Math.max(renda - gastos, 0);
    const parcela = round2(disponivel * 0.3);
    return { rendaMedia: renda, gastosMedios: gastos, disponivelMensal: round2(disponivel), parcelaMaxSugerida: parcela, credito12x: round2(parcela * 12), credito24x: round2(parcela * 24), credito36x: round2(parcela * 36) };
  })();

  if (series.length === 0) {
    return {
      score: 0, label: "Indisponível", color: "red", capacidade, janela: { meses: [], mesesComDados: 0 }, exclusoes, entreVisoes, categorias, scope,
      criterios: [{ id: "renda", nome: "Dados insuficientes", pontos: 0, max: 1000, motivo: "Ainda não há um mês fechado de transações nos bancos conectados.", comoMelhorar: "Conecte seus bancos e sincronize; o score aparece depois do primeiro mês completo." }],
    };
  }
  const nMeses = series.length;
  const janelaTxt = nMeses === 1 ? "no último mês" : `na média ponderada dos últimos ${nMeses} meses`;

  const criterios: Criterion[] = [];

  // 1. Renda real (150)
  {
    const pontos = renda > 10000 ? 150 : renda > 6000 ? 120 : renda > 3500 ? 90 : renda > 1800 ? 60 : renda > 0 ? 30 : 0;
    const excl = exclusoes.transferenciasProprias.valor + exclusoes.pagamentosFatura.valor + exclusoes.investimentos.valor;
    criterios.push({
      id: "renda", nome: "Renda real", pontos, max: 150,
      motivo: `Sua renda real é ${brl(renda)}/mês ${janelaTxt}${scope === "pessoal" && entreVisoes.recebido.valor > 0 ? `, incluindo ${brl(entreVisoes.recebido.valor)} vindos das contas da empresa (pró-labore) no período` : ""}${excl > 0 ? `; fora ${brl(excl)} de transferências entre suas contas, faturas e investimentos` : ""}.`,
      comoMelhorar: pontos === 150 ? "Mantenha a renda entrando pelos bancos conectados." : "Conecte todas as contas onde você recebe; renda que entra em banco não conectado não aparece aqui.",
    });
  }

  // 2. Comprometimento (200)
  {
    const ratio = renda > 0 ? gastos / renda : Infinity;
    const pontos = !isFinite(ratio) ? 0 : ratio < 0.5 ? 200 : ratio < 0.7 ? 150 : ratio < 0.85 ? 100 : ratio <= 1 ? 50 : 0;
    criterios.push({
      id: "comprometimento", nome: "Comprometimento", pontos, max: 200,
      motivo: renda > 0
        ? `Você gasta ${brl(gastos)}/mês, ${pct(ratio)} da renda real${ratio > 1 ? " — gasta mais do que recebe" : ""}.`
        : `Sem renda real identificada; gastos de ${brl(gastos)}/mês.`,
      comoMelhorar: pontos === 200 ? "Ótimo: continue gastando menos da metade do que recebe."
        : `Para subir de faixa, gaste até ${brl(renda * (ratio > 1 ? 1 : ratio >= 0.85 ? 0.85 : ratio >= 0.7 ? 0.7 : 0.5))}/mês (corte de ${brl(Math.max(gastos - renda * (ratio > 1 ? 1 : ratio >= 0.85 ? 0.85 : ratio >= 0.7 ? 0.7 : 0.5), 0))}).`,
    });
  }

  // 3. Uso do crédito (150)
  {
    const p = input.credit.percent;
    const pontos = p === null ? 75 : p < 30 ? 150 : p < 50 ? 110 : p < 70 ? 75 : p < 90 ? 40 : p < 100 ? 15 : 0;
    criterios.push({
      id: "credito", nome: "Uso do crédito", pontos, max: 150,
      motivo: p === null ? "Nenhum cartão com limite informado pelo banco; nota neutra." : `Você usa ${p}% do limite dos cartões${input.credit.usedWithoutLimit > 0 ? ` (fora ${brl(input.credit.usedWithoutLimit)} em cartão sem limite informado)` : ""}.`,
      comoMelhorar: p === null ? "Se o banco passar a informar o limite, o critério será calculado." : p < 30 ? "Ótimo: mantenha abaixo de 30% do limite." : "Pague a fatura antes do fechamento ou concentre menos gastos no cartão; abaixo de 30% do limite dá a nota máxima.",
    });
  }

  // 4. Dívidas (200)
  {
    let pontos = 200;
    const motivos: string[] = [];
    const acoes: string[] = [];
    const saldoDevedor = round2(input.loans.reduce((s, l) => s + Math.max(l.outstanding, 0), 0));
    if (saldoDevedor > 0) {
      const anos = renda > 0 ? saldoDevedor / (renda * 12) : Infinity;
      const d = anos <= 1 ? 30 : anos <= 3 ? 60 : anos <= 6 ? 90 : 120;
      pontos -= d;
      motivos.push(`empréstimos em aberto de ${brl(saldoDevedor)}${isFinite(anos) ? ` (${anos.toFixed(1).replace(".", ",")} anos de renda)` : ""}`);
      acoes.push("amortize os empréstimos de juros mais altos");
    }
    const negativos = input.bankBalances.filter((b) => b < 0);
    if (negativos.length) {
      pontos -= 30;
      motivos.push(`conta no cheque especial (${brl(negativos.reduce((s, b) => s + b, 0))})`);
      acoes.push("cubra o saldo negativo — o cheque especial tem os juros mais caros");
    }
    const recentes = new Set(series.slice(-3).map((m) => m.mes));
    const mesesEncargo = new Set(scopeTxs.filter((t) => t.category && DEBT_COST_CATEGORIES.has(t.category) && recentes.has(t.date.slice(0, 7))).map((t) => t.date.slice(0, 7)));
    if (mesesEncargo.size) {
      pontos -= mesesEncargo.size >= 3 ? 50 : 30;
      motivos.push(`juros/multas por atraso ou cheque especial em ${mesesEncargo.size} dos últimos ${recentes.size} meses`);
      acoes.push("pague as contas até o vencimento para zerar multas e juros");
    }
    const vencidos = input.bills.filter((b) => b.dueDate && b.dueDate < input.today && !/^(PAID|PAGO|PAGA)$/i.test(b.status ?? ""));
    if (vencidos.length) {
      pontos -= 40;
      motivos.push(`${vencidos.length} fatura(s)/boleto(s) vencido(s) em aberto`);
      acoes.push("quite os boletos/faturas vencidos");
    }
    if (input.credit.overLimitCards > 0) {
      pontos -= 30;
      motivos.push(`${input.credit.overLimitCards} cartão(ões) acima do limite`);
      acoes.push("traga os cartões para dentro do limite");
    }
    pontos = Math.max(pontos, 0);
    criterios.push({
      id: "dividas", nome: "Dívidas", pontos, max: 200,
      motivo: motivos.length ? `Pesam contra: ${motivos.join("; ")}.` : "Sem empréstimos, cheque especial, atrasos ou cartão estourado.",
      comoMelhorar: acoes.length ? capitalize(acoes.join("; ")) + "." : "Ótimo: continue sem atrasos e sem cheque especial.",
    });
  }

  // 5. Regularidade (150)
  {
    const comRenda = series.filter((m) => m.renda > 0).length;
    let pontos = Math.round(150 * (comRenda / nMeses));
    const valores = series.map((m) => m.renda);
    const media = valores.reduce((s, v) => s + v, 0) / valores.length;
    const cv = media > 0 ? Math.sqrt(valores.reduce((s, v) => s + (v - media) ** 2, 0) / valores.length) / media : 0;
    if (cv > 0.6) pontos -= 40; else if (cv > 0.35) pontos -= 20;
    const curto = nMeses < 3;
    if (curto) pontos = Math.min(pontos, 90);
    pontos = Math.max(pontos, 0);
    criterios.push({
      id: "regularidade", nome: "Regularidade", pontos, max: 150,
      motivo: `Renda em ${comRenda} de ${nMeses} mês(es) com dados; variação de ${pct(cv)} entre os meses${curto ? "; histórico ainda curto" : ""}.`,
      comoMelhorar: curto ? "Com 3 meses ou mais de histórico a nota deixa de ser limitada."
        : cv > 0.35 ? "Uma renda mais estável de um mês para o outro (ex.: pró-labore fixo) melhora esta nota."
        : comRenda < nMeses ? "Ter renda entrando todos os meses melhora esta nota." : "Ótimo: renda constante.",
    });
  }

  // 6. Reserva (150) — só pontua a partir de 1 mês de gastos guardado
  {
    const reserva = round2(input.investmentsTotal + input.bankBalances.reduce((s, b) => s + Math.max(b, 0), 0));
    const meses = gastos > 0 ? reserva / gastos : reserva > 0 ? 6 : 0;
    const pontos = meses < 1 ? 0 : meses < 3 ? 75 : meses < 6 ? 110 : 150;
    const alvo = meses < 1 ? 1 : meses < 3 ? 3 : 6;
    criterios.push({
      id: "reserva", nome: "Reserva", pontos, max: 150,
      motivo: `Você tem ${brl(reserva)} entre investimentos e saldo, ${meses.toFixed(1).replace(".", ",")} mês(es) dos seus gastos${meses < 1 ? " — abaixo do mínimo de 1 mês, não pontua" : ""}.`,
      comoMelhorar: pontos === 150 ? "Ótimo: reserva de 6 meses ou mais." : `Junte mais ${brl(Math.max(gastos * alvo - reserva, 0))} para chegar a ${alvo} ${alvo === 1 ? "mês" : "meses"} de gastos.`,
    });
  }

  const score = Math.min(1000, criterios.reduce((s, c) => s + c.pontos, 0));
  // Faixas coerentes: critério zerado nunca resulta em "Bom"; "Excelente" exige todos com ao menos metade.
  const algumZerado = criterios.some((c) => c.pontos === 0);
  const todosMetade = criterios.every((c) => c.pontos >= c.max / 2);
  let label: ScoreResult["label"] = score >= 750 ? "Excelente" : score >= 550 ? "Bom" : score >= 350 ? "Regular" : "Baixo";
  if (label === "Excelente" && !todosMetade) label = "Bom";
  if ((label === "Excelente" || label === "Bom") && algumZerado) label = "Regular";
  const color = label === "Excelente" ? "green" : label === "Bom" ? "yellow" : label === "Regular" ? "orange" : "red";

  return { score, label, color, criterios, capacidade, janela: { meses: series, mesesComDados: nMeses }, exclusoes, entreVisoes, categorias, scope };
}

function capitalize(s: string) { return s.charAt(0).toUpperCase() + s.slice(1); }
