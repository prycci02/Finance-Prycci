import sql from "@/lib/db";
import { getCreditSummary } from "@/lib/credit";
import { computeScore, type ScoreResult, type ScoreTx } from "@/lib/score/engine";

// Busca os dados do usuário (só conexões ativas) e calcula o Score Prycci com o motor puro.
export async function loadScore(userId: string, today: string = todayBR()): Promise<ScoreResult> {
  const [tx, credit, loans, bills, balances, inv] = await Promise.all([
    sql<ScoreTx[]>`
      SELECT t.id, t.account_id AS "accountId",
             CASE WHEN a.type IN ('CREDIT', 'CREDIT_CARD') THEN 'card' ELSE 'bank' END AS "accountKind",
             t.date::text AS date, t.amount::float AS amount, t.type, t.category, t.description
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
      JOIN pluggy_items p ON p.id = a.item_id AND p.status <> 'DELETED'
      WHERE t.user_id = ${userId}
        AND t.date >= (DATE_TRUNC('month', ${today}::date) - INTERVAL '6 months')
        AND t.date < DATE_TRUNC('month', ${today}::date)`,
    getCreditSummary(userId),
    sql<{ outstanding: number }[]>`
      SELECT COALESCE(l.outstanding_balance, 0)::float AS outstanding
      FROM loans l JOIN pluggy_items p ON p.id = l.item_id AND p.status <> 'DELETED'
      WHERE l.user_id = ${userId}`,
    sql<{ dueDate: string | null; status: string | null; amount: number }[]>`
      SELECT due_date::text AS "dueDate", status, COALESCE(amount, 0)::float AS amount
      FROM bills WHERE user_id = ${userId}`,
    sql<{ b: number }[]>`
      SELECT a.balance::float AS b FROM accounts a
      LEFT JOIN pluggy_items p ON p.id = a.item_id
      WHERE a.user_id = ${userId} AND a.type NOT IN ('CREDIT', 'CREDIT_CARD') AND COALESCE(p.status, '') <> 'DELETED'`,
    sql<{ v: number }[]>`
      SELECT COALESCE(SUM(i.balance), 0)::float AS v
      FROM investments i JOIN pluggy_items p ON p.id = i.item_id AND p.status <> 'DELETED'
      WHERE i.user_id = ${userId}`,
  ]);

  return computeScore({
    today,
    transactions: tx.map((t) => ({ ...t, amount: Number(t.amount) || 0 })),
    credit: {
      percent: credit.percent,
      overLimitCards: credit.cards.filter((c) => c.limit !== null && c.used > c.limit).length,
      usedWithoutLimit: credit.usedWithoutLimit,
    },
    loans: loans.map((l) => ({ outstanding: Number(l.outstanding) || 0 })),
    bills,
    bankBalances: balances.map((r) => Number(r.b) || 0),
    investmentsTotal: Number(inv[0]?.v) || 0,
  });
}

function todayBR(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}
