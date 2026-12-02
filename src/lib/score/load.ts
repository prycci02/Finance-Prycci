import sql from "@/lib/db";
import { getCreditSummary, usageSql } from "@/lib/credit";
import { USAGE_REGEX_SQL } from "@/lib/account-usage";
import { computeScore, type Scope, type ScoreResult, type ScoreTx } from "@/lib/score/engine";

// Busca os dados do usuário (só conexões ativas) e calcula o Score Prycci com o motor puro.
// scope "pessoal" (plano Pro): só contas Pessoais; "empresa" fica pronto para o plano Business.
//
// Empréstimos, investimentos e boletos pertencem à CONEXÃO (não a uma conta): a conexão é da
// Empresa só se todas as contas dela forem Empresa (sem contas: regra automática pelo nome do banco).
const itemScopeSql = () => sql`
  CASE
    WHEN EXISTS (SELECT 1 FROM accounts a WHERE a.item_id = p.id AND ${usageSql()} = 'pessoal') THEN 'pessoal'
    WHEN EXISTS (SELECT 1 FROM accounts a WHERE a.item_id = p.id) THEN 'empresa'
    WHEN p.institution_name ~* ${USAGE_REGEX_SQL} THEN 'empresa'
    ELSE 'pessoal'
  END`;

export async function loadScore(userId: string, scope: Scope = "pessoal", today: string = todayBR()): Promise<ScoreResult> {
  const [tx, credit, loans, bills, balances, inv] = await Promise.all([
    // TODAS as contas (as duas visões): o motor precisa delas para achar as transferências Empresa ↔ Pessoal
    sql<ScoreTx[]>`
      SELECT t.id, t.account_id AS "accountId",
             CASE WHEN a.type IN ('CREDIT', 'CREDIT_CARD') THEN 'card' ELSE 'bank' END AS "accountKind",
             ${usageSql()} AS scope,
             t.date::text AS date, t.amount::float AS amount, t.type, t.category, t.description
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
      JOIN pluggy_items p ON p.id = a.item_id AND p.status <> 'DELETED'
      WHERE t.user_id = ${userId}
        AND t.date >= (DATE_TRUNC('month', ${today}::date) - INTERVAL '6 months')
        AND t.date < DATE_TRUNC('month', ${today}::date)`,
    getCreditSummary(userId, scope),
    sql<{ outstanding: number }[]>`
      SELECT COALESCE(l.outstanding_balance, 0)::float AS outstanding
      FROM loans l JOIN pluggy_items p ON p.id = l.item_id AND p.status <> 'DELETED'
      WHERE l.user_id = ${userId} AND ${itemScopeSql()} = ${scope}`,
    sql<{ dueDate: string | null; status: string | null; amount: number }[]>`
      SELECT b.due_date::text AS "dueDate", b.status, COALESCE(b.amount, 0)::float AS amount
      FROM bills b JOIN pluggy_items p ON p.id = b.item_id AND p.status <> 'DELETED'
      WHERE b.user_id = ${userId} AND ${itemScopeSql()} = ${scope}`,
    sql<{ b: number }[]>`
      SELECT a.balance::float AS b FROM accounts a
      LEFT JOIN pluggy_items p ON p.id = a.item_id
      WHERE a.user_id = ${userId} AND a.type NOT IN ('CREDIT', 'CREDIT_CARD')
        AND COALESCE(p.status, '') <> 'DELETED' AND ${usageSql()} = ${scope}`,
    sql<{ v: number }[]>`
      SELECT COALESCE(SUM(i.balance), 0)::float AS v
      FROM investments i JOIN pluggy_items p ON p.id = i.item_id AND p.status <> 'DELETED'
      WHERE i.user_id = ${userId} AND ${itemScopeSql()} = ${scope}`,
  ]);

  return computeScore({
    today,
    scope,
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
