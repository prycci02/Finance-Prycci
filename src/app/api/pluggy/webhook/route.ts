import { waitUntil } from "@vercel/functions";
import { checkAndPullItem, refreshItemStatus } from "@/lib/pluggy/sync";
import { secretMatches } from "@/lib/secret";
import { verifyPluggySignature } from "@/lib/pluggy/webhook-signature";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Avisos (webhooks) da Pluggy: item atualizado, erro de login, consentimento vencido etc.
//
// Segurança: cada aviso vem assinado no cabeçalho X-Pluggy-Signature
// (t=<timestamp>,v1=<HMAC-SHA256 de "<t>.<corpo>"> com PLUGGY_SIGNING_SECRET); avisos
// sem assinatura válida ou com timestamp antigo (> 5 min) são recusados — ver
// lib/pluggy/webhook-signature.ts. Sem PLUGGY_SIGNING_SECRET, vale o cabeçalho antigo
// x-prycci-webhook-secret (PLUGGY_WEBHOOK_SECRET). Além disso, o aviso é só um GATILHO:
// o status real é sempre lido na API da Pluggy, então um aviso falso não muda nada.
//
// A Pluggy espera resposta 2xx em até 5 s: respondemos logo e, quando o aviso traz dados
// novos (item/updated, transactions/*), puxamos os dados daquele banco DEPOIS da resposta
// (waitUntil mantém a função viva até terminar, dentro do limite de 60 s, um banco só).

const ITEM_EVENTS = new Set([
  "item/created", "item/updated", "item/error", "item/deleted",
  "item/waiting_user_input", "item/waiting_user_action", "item/login_succeeded",
]);
const TRANSACTION_EVENTS = new Set(["transactions/created", "transactions/updated", "transactions/deleted"]);

// Puxa os dados do banco em segundo plano (depois de responder à Pluggy)
function pullInBackground(itemId: string, force: boolean) {
  waitUntil((async () => {
    try {
      const [row] = await sql<{ id: string; item_id: string; institution_name: string; user_id: string; last_synced_at: Date | null }[]>`
        SELECT id, item_id, institution_name, user_id, last_synced_at FROM pluggy_items
        WHERE item_id = ${itemId} AND source = 'pluggy'`;
      if (!row) return;
      const r = await checkAndPullItem(row, row.user_id, { force });
      console.info(`[pluggy webhook] dados ${row.institution_name}: ${r.state}${r.message ? ` (${r.message})` : ""}`);
    } catch (e) {
      console.error("[pluggy webhook] falha ao puxar dados:", itemId, e instanceof Error ? e.message : e);
    }
  })());
}

export async function POST(request: Request) {
  // Corpo BRUTO: a assinatura é calculada sobre os bytes exatos recebidos
  const rawBody = await request.text();

  // Com PLUGGY_SIGNING_SECRET configurado, só vale a assinatura X-Pluggy-Signature
  // (o cabeçalho antigo x-prycci-webhook-secret deixa de ser aceito).
  const signingSecret = (process.env.PLUGGY_SIGNING_SECRET || "").trim();
  if (signingSecret) {
    const check = verifyPluggySignature(request.headers.get("x-pluggy-signature"), rawBody, signingSecret);
    if (!check.ok) {
      console.warn("[pluggy webhook] recusado:", check.reason);
      return Response.json({ error: "Não autorizado" }, { status: 401 });
    }
  } else if (!secretMatches(request.headers.get("x-prycci-webhook-secret"), process.env.PLUGGY_WEBHOOK_SECRET)) {
    return Response.json({ error: "Não autorizado" }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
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
    if ((ITEM_EVENTS.has(event) || TRANSACTION_EVENTS.has(event)) && itemId) {
      const [known] = await sql`SELECT 1 FROM pluggy_items WHERE item_id = ${itemId} AND source = 'pluggy'`;
      if (!known) {
        result = "item desconhecido";
      } else if (event === "item/deleted") {
        await sql`UPDATE pluggy_items SET status = 'DELETED', needs_reconnect = true, status_reason = 'ITEM_DELETED',
          status_checked_at = now() WHERE item_id = ${itemId} AND source = 'pluggy'`;
        result = "marcado como removido";
      } else if (TRANSACTION_EVENTS.has(event)) {
        pullInBackground(itemId, true);
        result = "puxando transações";
      } else {
        const st = await refreshItemStatus(itemId);
        result = `status ${st.status}${st.needsReconnect ? " (precisa reconectar)" : ""}`;
        // Coleta concluída: puxar os dados novos deste banco
        if (event === "item/updated" && !st.needsReconnect) {
          pullInBackground(itemId, false);
          result += "; puxando dados";
        }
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
