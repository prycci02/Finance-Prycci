// Cálculo do crédito utilizado (sem dependências: testável com node --test).
//
// Regras (bug "Crédito Utilizado 140%"):
//  1. Cada cartão conta UMA vez: contas de conexões apagadas (status DELETED) ficam de fora —
//     ao reconectar um banco, a conexão antiga e a nova tinham o mesmo cartão e a fatura
//     era somada duas vezes. (Filtro na consulta: ver lib/credit.ts.)
//  2. Sinal: na Pluggy, saldo POSITIVO do cartão = valor devido; NEGATIVO = crédito a favor
//     (pagou a mais / estorno) e não é dívida. Em extratos importados o arquivo costuma trazer
//     a dívida negativa, então ali vale o valor absoluto.
//  3. Cartão sem limite informado (limite 0/nulo): o valor usado entra no total, mas não no
//     percentual — senão a dívida dele seria dividida pelo limite dos outros cartões.

export interface CreditCardInput {
  id: string;
  name: string;
  institution: string;
  balance: number;
  creditLimit: number | null;
  source: "pluggy" | "manual";
}

export interface CreditCardSummary extends CreditCardInput {
  used: number;
  limit: number | null;       // null = limite não informado
  available: number | null;
  percent: number | null;
}

export interface CreditSummary {
  used: number;                // total devido em todos os cartões
  limit: number;               // soma dos limites informados
  usedWithLimit: number;       // devido nos cartões com limite (base do percentual)
  usedWithoutLimit: number;    // devido nos cartões sem limite informado
  available: number;
  percent: number | null;      // usedWithLimit / limit; null se nenhum cartão tem limite
  cardsWithoutLimit: { name: string; institution: string; used: number }[];
  cards: CreditCardSummary[];
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function cardUsed(balance: number, source: "pluggy" | "manual"): number {
  const b = Number(balance) || 0;
  return source === "manual" ? Math.abs(b) : Math.max(b, 0);
}

export function summarizeCredit(cards: CreditCardInput[]): CreditSummary {
  const out: CreditCardSummary[] = cards.map((c) => {
    const used = round2(cardUsed(c.balance, c.source));
    const limit = c.creditLimit && c.creditLimit > 0 ? c.creditLimit : null;
    return {
      ...c,
      used,
      limit,
      available: limit === null ? null : round2(Math.max(limit - used, 0)),
      percent: limit === null ? null : Math.round((used / limit) * 100),
    };
  });

  const withLimit = out.filter((c) => c.limit !== null);
  const withoutLimit = out.filter((c) => c.limit === null && c.used > 0);
  const sum = (xs: number[]) => round2(xs.reduce((s, x) => s + x, 0));

  const limit = sum(withLimit.map((c) => c.limit as number));
  const usedWithLimit = sum(withLimit.map((c) => c.used));
  return {
    used: sum(out.map((c) => c.used)),
    limit,
    usedWithLimit,
    usedWithoutLimit: sum(withoutLimit.map((c) => c.used)),
    available: sum(withLimit.map((c) => c.available as number)),
    percent: limit > 0 ? Math.round((usedWithLimit / limit) * 100) : null,
    cardsWithoutLimit: withoutLimit.map((c) => ({ name: c.name, institution: c.institution, used: c.used })),
    cards: out,
  };
}

// Limite do cartão na hora de gravar: se o banco não informa o limite mas informa o
// disponível, limite = devido + disponível. Sem nenhum dos dois: 0 (= "não informado").
export function inferCreditLimit(cd: { creditLimit?: number | null; availableCreditLimit?: number | null } | null | undefined, balance: number): number {
  const lim = Number(cd?.creditLimit) || 0;
  if (lim > 0) return lim;
  const avail = Number(cd?.availableCreditLimit);
  if (Number.isFinite(avail) && avail > 0) return Math.round((Math.max(Number(balance) || 0, 0) + avail) * 100) / 100;
  return 0;
}
