import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { createPluggyClient } from "@/lib/pluggy/client";
import { refreshUserAggregates, syncItem, type DbItem } from "@/lib/pluggy/sync";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Botão "Sincronizar": puxa agora os dados de todos os bancos conectados do usuário.
// IMPORTANTE: todo retorno deve ser Response.json() — nunca texto puro
export async function POST(request: Request) {
  const logs: string[] = [];
  const log = (msg: string) => { logs.push(`[${new Date().toISOString()}] ${msg}`); };

  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    if (!(process.env.PLUGGY_CLIENT_ID || "").trim() || !(process.env.PLUGGY_CLIENT_SECRET || "").trim()) {
      return Response.json({ error: "PLUGGY_CLIENT_ID/SECRET não configurados", logs }, { status: 500 });
    }

    // Só conexões Open Finance; extratos importados (source = 'manual') não têm o que puxar
    const savedItems = await sql<DbItem[]>`
      SELECT id, item_id, institution_name FROM pluggy_items
      WHERE user_id = ${userId} AND source = 'pluggy' ORDER BY created_at DESC`;

    if (savedItems.length === 0) {
      log("Nenhum item no banco");
      return Response.json({ message: "Nenhum banco conectado.", synced: false, itemsFound: 0, logs });
    }

    log(`${savedItems.length} item(s)`);
    const pluggy = createPluggyClient();
    const syncResults = await Promise.all(savedItems.map((it) => syncItem(it, userId, { pluggy, log })));

    const results = { itemsFound: savedItems.length, itemsSynced: 0, bankAccounts: 0, creditAccounts: 0, creditCards: 0, transactions: 0, investments: 0, loans: 0, bills: 0 };
    for (const r of syncResults) {
      if (!r.ok) continue;
      results.itemsSynced++;
      results.bankAccounts += r.bankAccounts;
      results.creditAccounts += r.creditAccounts;
      results.creditCards += r.creditCards;
      results.transactions += r.transactions;
      results.investments += r.investments;
      results.loans += r.loans;
      results.bills += r.bills;
    }
    const itemErrors = syncResults.filter((r) => !r.ok).map((r) => ({ itemId: r.itemId, institution: r.institution, error: r.error || "Erro" }));
    const needsReconnect = syncResults.filter((r) => r.needsReconnect).map((r) => ({ itemId: r.itemId, institution: r.institution, reason: r.reason }));

    log(`Finalizado: ${results.itemsSynced}/${results.itemsFound}`);
    await refreshUserAggregates(userId, log);

    return Response.json({
      message: `${results.itemsSynced} de ${results.itemsFound} bancos sincronizados.`,
      synced: results.itemsSynced > 0, results,
      itemErrors: itemErrors.length > 0 ? itemErrors : undefined,
      needsReconnect: needsReconnect.length > 0 ? needsReconnect : undefined,
      logs,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("SYNC ERROR:", message);
    log(`ERRO FATAL: ${message}`);
    return Response.json({ error: message, logs }, { status: 500 });
  }
}
