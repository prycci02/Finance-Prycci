import { checkPluggyCredentials, createPluggyClient } from "@/lib/pluggy/client";
import { refreshItemStatus, refreshUserAggregates, syncItem, type DbItem } from "@/lib/pluggy/sync";
import { secretMatches } from "@/lib/secret";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Sincronização automática diária (Vercel Cron → GET com "Authorization: Bearer CRON_SECRET").
// Fica fora do login do middleware; quem protege é o segredo.
//
// Como cabe no limite de 60 s da Vercel: pega os bancos há mais tempo sem atualizar,
// processa alguns usuários em paralelo e para de começar novos usuários aos ~45 s.
// O que sobrar fica para a próxima execução (sempre começa pelos mais antigos).

const TIME_BUDGET_MS = 45_000;
const STALE_HOURS = 20;          // banco atualizado há menos que isso é pulado
const USER_CONCURRENCY = 3;
const QUEUE_LIMIT = 300;

type QueueRow = DbItem & { user_id: string; needs_reconnect: boolean };

export async function GET(request: Request) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!secretMatches(token, process.env.CRON_SECRET)) {
    return Response.json({ error: "Não autorizado" }, { status: 401 });
  }

  const startedAt = Date.now();
  const force = new URL(request.url).searchParams.get("force") === "1";
  const staleBefore = new Date(Date.now() - (force ? 0 : STALE_HOURS) * 3600_000);

  try {
    const queue = await sql<QueueRow[]>`
      SELECT id, item_id, institution_name, user_id, needs_reconnect, last_synced_at
      FROM pluggy_items
      WHERE source = 'pluggy' AND user_id IS NOT NULL
        AND (last_synced_at IS NULL OR last_synced_at < ${staleBefore})
        -- Esperando o usuário reconectar e já conferido há pouco: não adianta tentar de novo.
        -- (Os demais entram mesmo com status recém-conferido: rede de segurança caso algum
        --  aviso da Pluggy — item/updated, transactions/* — não tenha chegado.)
        AND NOT (needs_reconnect AND status_checked_at IS NOT NULL AND status_checked_at >= ${staleBefore})
      ORDER BY COALESCE(last_synced_at, 'epoch') ASC
      LIMIT ${QUEUE_LIMIT}`;

    // Agrupa por usuário, mantendo a ordem (quem está mais desatualizado vem primeiro)
    const byUser = new Map<string, QueueRow[]>();
    for (const row of queue) {
      const list = byUser.get(row.user_id) ?? [];
      list.push(row);
      byUser.set(row.user_id, list);
    }
    const users = Array.from(byUser.entries());

    const pluggy = createPluggyClient();
    if (users.length > 0) {
      // Chaves recusadas (ex.: conta/trial da Pluggy expirado): para tudo aqui, sem tocar no status dos bancos
      const cred = await checkPluggyCredentials(pluggy);
      if (!cred.ok) {
        console.error("[cron sync-banks] ERRO:", cred.error);
        return Response.json({ error: cred.error, usersInQueue: users.length }, { status: 502 });
      }
    }
    const summary = { usersInQueue: users.length, usersDone: 0, itemsOk: 0, itemsFailed: 0, needsReconnect: 0, skippedForTime: 0 };
    let next = 0;

    const worker = async () => {
      while (next < users.length) {
        if (Date.now() - startedAt > TIME_BUDGET_MS) return;
        const [userId, items] = users[next++];
        const results = await Promise.all(items.map(async (it) => {
          // Banco já marcado para reconectar: só confere o status (barato). Se voltou ao normal, sincroniza.
          if (it.needs_reconnect) {
            try {
              const st = await refreshItemStatus(it.item_id, pluggy);
              if (st.needsReconnect) return { ok: true, needsReconnect: true };
            } catch (e) {
              console.error(`[cron] status ${it.item_id}:`, e instanceof Error ? e.message : e);
              return { ok: false, needsReconnect: true };
            }
          }
          return syncItem(it, userId, { pluggy });
        }));
        for (const r of results) {
          if (r.ok) summary.itemsOk++; else summary.itemsFailed++;
          if (r.needsReconnect) summary.needsReconnect++;
        }
        await refreshUserAggregates(userId);
        summary.usersDone++;
      }
    };

    await Promise.all(Array.from({ length: USER_CONCURRENCY }, worker));
    summary.skippedForTime = users.length - summary.usersDone;

    const elapsedMs = Date.now() - startedAt;
    console.log("[cron sync-banks]", JSON.stringify({ ...summary, elapsedMs }));
    return Response.json({ ok: true, ...summary, elapsedMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[cron sync-banks] ERRO:", message);
    return Response.json({ error: message }, { status: 500 });
  }
}
