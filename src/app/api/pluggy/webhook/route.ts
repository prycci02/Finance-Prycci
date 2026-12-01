import { refreshItemStatus } from "@/lib/pluggy/sync";
import { secretMatches } from "@/lib/secret";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Avisos (webhooks) da Pluggy: item atualizado, erro de login, consentimento vencido etc.
//
// Segurança: a Pluggy não assina os avisos; por isso o webhook é cadastrado com um
// cabeçalho secreto (x-prycci-webhook-secret = PLUGGY_WEBHOOK_SECRET) — ver
// scripts/pluggy-webhooks.mjs. Além disso, o aviso é só um GATILHO: o status real é
// sempre lido na API da Pluggy, então um aviso falso não consegue mudar nada.
//
// A Pluggy espera resposta 2xx em até 5 s; aqui só conferimos o status (rápido).
// Os dados (transações etc.) são puxados pelo sync diário ou pelo botão Sincronizar.

const ITEM_EVENTS = new Set([
  "item/created", "item/updated", "item/error", "item/deleted",
  "item/waiting_user_input", "item/waiting_user_action", "item/login_succeeded",
]);

export async function POST(request: Request) {
  if (!secretMatches(request.headers.get("x-prycci-webhook-secret"), process.env.PLUGGY_WEBHOOK_SECRET)) {
    return Response.json({ error: "Não autorizado" }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "JSON inválido" }, { status: 400 });
  }

  const event = typeof payload.event === "string" ? payload.event : "";
  const itemId = typeof payload.itemId === "string" ? payload.itemId : typeof payload.id === "string" ? payload.id : null;
  const eventId = typeof payload.eventId === "string" ? payload.eventId : `${event}:${itemId}:${Date.now()}`;

  try {
    // Idempotência: o mesmo aviso duas vezes não é processado de novo
    const inserted = await sql`
      INSERT INTO pluggy_webhook_events (event_id, event, item_id, payload)
      VALUES (${eventId}, ${event || "unknown"}, ${itemId}, ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT (event_id) DO NOTHING RETURNING event_id`;
    if (inserted.length === 0) return Response.json({ ok: true, duplicate: true });

    let result = "ignorado";
    if (ITEM_EVENTS.has(event) && itemId) {
      const [known] = await sql`SELECT 1 FROM pluggy_items WHERE item_id = ${itemId} AND source = 'pluggy'`;
      if (!known) {
        result = "item desconhecido";
      } else if (event === "item/deleted") {
        await sql`UPDATE pluggy_items SET status = 'DELETED', needs_reconnect = true, status_reason = 'ITEM_DELETED',
          status_checked_at = now() WHERE item_id = ${itemId} AND source = 'pluggy'`;
        result = "marcado como removido";
      } else {
        const st = await refreshItemStatus(itemId);
        result = `status ${st.status}${st.needsReconnect ? " (precisa reconectar)" : ""}`;
      }
    }

    await sql`UPDATE pluggy_webhook_events SET processed_at = now(), result = ${result} WHERE event_id = ${eventId}`;
    return Response.json({ ok: true, result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[pluggy webhook] ERRO:", event, itemId, message);
    // 500 → a Pluggy tenta de novo; apagamos o registro para a nova tentativa ser processada
    await sql`DELETE FROM pluggy_webhook_events WHERE event_id = ${eventId} AND processed_at IS NULL`.catch(() => {});
    return Response.json({ error: "Falha ao processar" }, { status: 500 });
  }
}
