import sql from "@/lib/db";
import { summarizeCredit, type CreditCardInput, type CreditSummary } from "@/lib/credit-summary";
import { USAGE_REGEX_SQL, type AccountUsage } from "@/lib/account-usage";

// Uso efetivo da conta em SQL (escolha do usuário ou automático pelo nome do banco).
// Precisa dos aliases a (accounts) e p (pluggy_items). Mesma regra de lib/account-usage.ts.
export const usageSql = () => sql`COALESCE(a.usage, CASE WHEN p.institution_name ~* ${USAGE_REGEX_SQL} THEN 'empresa' ELSE 'pessoal' END)`;
const scopeFilter = (scope?: AccountUsage) => (scope ? sql`AND ${usageSql()} = ${scope}` : sql``);

// Cartões de crédito ATIVOS do usuário (fora as conexões apagadas, que duplicavam cartões
// depois de reconectar o banco) e o resumo de uso. Usado por dashboard, crédito, cartões e cache.
// scope: só cartões Pessoais ou da Empresa (sem scope: todos — visão do dashboard).
export async function getCreditSummary(userId: string, scope?: AccountUsage): Promise<CreditSummary> {
  const rows = await sql<{ id: string; name: string; institution_name: string; balance: number; credit_limit: number; source: string }[]>`
    SELECT a.id, a.name, COALESCE(p.institution_name, 'Desconhecido') AS institution_name,
           a.balance::float AS balance, COALESCE(a.credit_limit, 0)::float AS credit_limit,
           COALESCE(p.source, 'pluggy') AS source
    FROM accounts a
    LEFT JOIN pluggy_items p ON a.item_id = p.id
    WHERE a.user_id = ${userId}
      AND a.type IN ('CREDIT', 'CREDIT_CARD')
      AND COALESCE(p.status, '') <> 'DELETED'
      ${scopeFilter(scope)}
    ORDER BY a.credit_limit DESC NULLS LAST`;

  const cards: CreditCardInput[] = rows.map((r) => ({
    id: r.id,
    name: (r.name || "").trim() || r.institution_name,
    institution: r.institution_name,
    balance: Number(r.balance) || 0,
    creditLimit: Number(r.credit_limit) || null,
    source: r.source === "manual" ? "manual" : "pluggy",
  }));
  return summarizeCredit(cards);
}

// Par "usado de limite" no formato de linha das consultas antigas ({ used, lim }), para telas e
// textos que mostram "R$ X de R$ Y (Z%)": usado = só cartões COM limite informado, para o
// percentual fazer sentido. total_used = tudo o que se deve, inclusive cartões sem limite.
export async function creditTotalsRow(userId: string, scope?: AccountUsage): Promise<[{ used: number; lim: number; total_used: number }]> {
  const s = await getCreditSummary(userId, scope);
  return [{ used: s.usedWithLimit, lim: s.limit, total_used: s.used }];
}

// Saldo das contas (não cartão) das conexões ativas — conexões apagadas também duplicavam o saldo
export async function getActiveBalance(userId: string, scope?: AccountUsage): Promise<number> {
  const [row] = await sql<{ v: number }[]>`
    SELECT COALESCE(SUM(a.balance), 0)::float AS v
    FROM accounts a LEFT JOIN pluggy_items p ON a.item_id = p.id
    WHERE a.user_id = ${userId} AND a.type NOT IN ('CREDIT', 'CREDIT_CARD')
      AND COALESCE(p.status, '') <> 'DELETED'
      ${scopeFilter(scope)}`;
  return Number(row?.v) || 0;
}
