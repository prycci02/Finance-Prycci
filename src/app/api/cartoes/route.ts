import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { clampStartDate, getUserPlan } from "@/lib/plan-guard";
import { translateCategory } from "@/lib/categories";
import { translateInstitution } from "@/lib/institutions";
import { cardUsed, summarizeCredit } from "@/lib/credit-summary";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

// Retorna cartões de crédito
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const { searchParams } = new URL(request.url);
    const cardId = searchParams.get("cardId");
    const now = new Date();
    const rawStart = searchParams.get("start") ?? new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split("T")[0];
    // Free: histórico limitado (historyDays)
    const start = clampStartDate(rawStart, (await getUserPlan(userId)).limits);
    const end = searchParams.get("end") ?? new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0];

    const cards = await sql`
      SELECT a.id, a.pluggy_account_id, a.name, a.type,
             a.balance::float as balance,
             COALESCE(a.credit_limit, 0)::float as credit_limit,
             a.updated_at,
             COALESCE(p.institution_name, 'Desconhecido') as institution_name,
             COALESCE(p.source, 'pluggy') as source
      FROM accounts a
      LEFT JOIN pluggy_items p ON a.item_id = p.id
      WHERE a.user_id = ${userId}
        AND (a.type IN ('CREDIT', 'CREDIT_CARD') OR COALESCE(a.credit_limit, 0) > 0)
        -- Conexões apagadas: o mesmo cartão aparecia de novo ao reconectar o banco
        AND COALESCE(p.status, '') <> 'DELETED'
      ORDER BY a.credit_limit DESC NULLS LAST`;

    const enrichedCards = cards.map((c) => {
      // Saldo positivo = valor devido; negativo = crédito a favor (não é dívida)
      const usedBalance = cardUsed(num(c.balance), c.source === "manual" ? "manual" : "pluggy");
      const creditLimit = num(c.credit_limit);
      const availableLimit = Math.max(creditLimit - usedBalance, 0);
      const last4 = c.pluggy_account_id?.slice(-4) || "****";
      const banco = translateInstitution(c.institution_name);
      const cardName = (c.name || "").trim() || banco;

      return {
        id: c.id,
        account_id: c.id,
        name: cardName,
        last4,
        balance: usedBalance,
        credit_limit: creditLimit,
        available_limit: availableLimit,
        limit_unknown: creditLimit <= 0,
        updated_at: c.updated_at,
        accounts: { pluggy_items: { institution_name: banco } },
      };
    });

    let transactions = null;
    if (cardId) {
      const rawTx = await sql`
        SELECT *, amount::float as amount FROM transactions
        WHERE account_id = ${cardId}::uuid
          AND user_id = ${userId}
          AND date >= ${start} AND date <= ${end}
        ORDER BY date DESC LIMIT 50`;
      transactions = rawTx.map((tx) => ({ ...tx, category: translateCategory(tx.category) }));
    }

    const summary = summarizeCredit(cards.map((c) => ({
      id: c.id, name: c.name, institution: c.institution_name, balance: num(c.balance),
      creditLimit: num(c.credit_limit) || null, source: c.source === "manual" ? "manual" as const : "pluggy" as const,
    })));
    const totalUsed = summary.used;
    const totalLimit = summary.limit;
    const totalAvailable = summary.available;

    // Debug: contar total de contas de crédito no banco para esse user
    const [debugCount] = await sql`
      SELECT COUNT(*)::int as total,
             COUNT(*) FILTER (WHERE type IN ('CREDIT','CREDIT_CARD'))::int as credit_type,
             COUNT(*) FILTER (WHERE COALESCE(credit_limit,0) > 0)::int as has_limit
      FROM accounts WHERE user_id = ${userId}`;

    return NextResponse.json({
      cards: enrichedCards, transactions, totalUsed, totalLimit, totalAvailable,
      creditPercent: summary.percent, totalUsedWithoutLimit: summary.usedWithoutLimit,
      _debug: {
        userId,
        totalAccountsForUser: num(debugCount?.total),
        creditTypeCount: num(debugCount?.credit_type),
        hasLimitCount: num(debugCount?.has_limit),
        cardsReturned: enrichedCards.length,
      },
    });
  } catch (error) {
    console.error("Cartoes error:", error instanceof Error ? error.message : error);
    return NextResponse.json({
      cards: [], transactions: null, totalUsed: 0, totalLimit: 0, totalAvailable: 0,
      _error: error instanceof Error ? error.message : "Erro desconhecido",
    });
  }
}
