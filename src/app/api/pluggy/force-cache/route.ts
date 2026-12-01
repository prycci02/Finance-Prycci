import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getActiveBalance, getCreditSummary } from "@/lib/credit";
import { cardUsed } from "@/lib/credit-summary";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

// Força recálculo do dashboard_cache a partir dos dados existentes no banco
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    // Só conexões ativas: as apagadas duplicavam saldo e cartões depois de reconectar o banco
    const [totalBalance, credit, invRow, bankCount, accountsList] = await Promise.all([
      getActiveBalance(userId),
      getCreditSummary(userId),
      sql`SELECT COALESCE(SUM(balance), 0)::float AS total, COUNT(*)::int AS count FROM investments WHERE user_id = ${userId}`,
      sql`SELECT COUNT(*)::int AS total FROM pluggy_items WHERE user_id = ${userId} AND status <> 'DELETED'`,
      sql`SELECT a.type, a.balance::float AS balance, COALESCE(a.credit_limit,0)::float AS credit_limit,
                 p.institution_name, p.source
          FROM accounts a JOIN pluggy_items p ON a.item_id = p.id
          WHERE a.user_id = ${userId} AND p.status <> 'DELETED'`,
    ]);

    const totalCreditUsed = credit.used;
    const totalCreditLimit = credit.limit;
    const totalInvested = num(invRow[0]?.total);
    const investmentCount = num(invRow[0]?.count);
    const connectedBanks = num(bankCount[0]?.total);
    const netBalance = totalBalance + totalInvested - totalCreditUsed;

    const instMap = new Map<string, { name: string; balance: number; creditLimit: number; creditUsed: number }>();
    for (const a of accountsList) {
      const name = a.institution_name || "Desconhecido";
      const e = instMap.get(name) || { name, balance: 0, creditLimit: 0, creditUsed: 0 };
      if (a.type === "CREDIT" || a.type === "CREDIT_CARD") {
        e.creditLimit += num(a.credit_limit);
        e.creditUsed += cardUsed(num(a.balance), a.source === "manual" ? "manual" : "pluggy");
      } else {
        e.balance += num(a.balance);
      }
      instMap.set(name, e);
    }

    const cacheData = {
      totalBalance, totalCreditUsed, totalCreditLimit, totalInvested, investmentCount,
      netBalance, connectedBanks, institutions: Array.from(instMap.values()),
    };

    try {
      await sql`INSERT INTO dashboard_cache (user_id, data, updated_at) VALUES (${userId}, ${JSON.stringify(cacheData)}::jsonb, NOW()) ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
    } catch {
      await sql`INSERT INTO dashboard_cache (user_id, data) VALUES (${userId}, ${JSON.stringify(cacheData)}::jsonb) ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data`;
    }

    return Response.json({ message: "Cache atualizado com sucesso", saved: cacheData });
  } catch (error) {
    console.error("FORCE-CACHE ERROR:", error instanceof Error ? error.message : String(error));
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
