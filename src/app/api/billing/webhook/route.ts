import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { getAuthorizedPayment, getPayment, verifyWebhookSignature } from "@/lib/billing/mercadopago";
import { syncPreapproval } from "@/lib/billing/subscriptions";

export const dynamic = "force-dynamic";

// Avisos do Mercado Pago. Esta rota é pública (sem login), então:
//  1. valida a assinatura x-signature com o segredo do webhook — sem isso, 401;
//  2. registra o aviso em billing_events (o mesmo aviso duas vezes não reprocessa);
//  3. busca o estado real na API do Mercado Pago (nunca confia no corpo do aviso).
export async function POST(request: Request) {
  const url = new URL(request.url);
  const body = (await request.json().catch(() => ({}))) as {
    id?: string | number;
    type?: string;
    action?: string;
    data?: { id?: string | number };
  };

  const dataIdFromUrl = url.searchParams.get("data.id");
  const valid = verifyWebhookSignature({
    xSignature: request.headers.get("x-signature"),
    xRequestId: request.headers.get("x-request-id"),
    dataId: dataIdFromUrl,
  });
  if (!valid) {
    console.warn("[billing/webhook] assinatura inválida — aviso ignorado");
    return NextResponse.json({ error: "assinatura inválida" }, { status: 401 });
  }

  const type = body.type || url.searchParams.get("type") || url.searchParams.get("topic") || "";
  const resourceId = String(dataIdFromUrl || body.data?.id || "");
  if (!resourceId) return NextResponse.json({ ok: true, ignored: "sem data.id" });

  const eventId = `mp:${body.id ?? `${type}:${resourceId}:${request.headers.get("x-request-id") ?? ""}`}`;
  const [seen] = await sql`
    INSERT INTO billing_events (id, provider, type, resource_id)
    VALUES (${eventId}, 'mercadopago', ${type}, ${resourceId})
    ON CONFLICT (id) DO UPDATE SET id = billing_events.id
    RETURNING processed_at`;
  if (seen?.processed_at) return NextResponse.json({ ok: true, duplicate: true });

  try {
    if (type === "subscription_preapproval") {
      await syncPreapproval(resourceId);
    } else if (type === "subscription_authorized_payment") {
      const ap = await getAuthorizedPayment(resourceId);
      await syncPreapproval(ap.preapproval_id, {
        status: ap.payment?.status,
        at: ap.last_modified || ap.date_created,
      });
    } else if (type === "payment") {
      const p = await getPayment(resourceId);
      const subId =
        (p.metadata?.preapproval_id as string | undefined) ||
        p.point_of_interaction?.transaction_data?.subscription_id;
      if (subId) await syncPreapproval(subId, { status: p.status, at: p.date_approved });
    }
    // outros tipos: só registrados

    await sql`UPDATE billing_events SET processed_at = now(), error = NULL WHERE id = ${eventId}`;
    return NextResponse.json({ ok: true });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("[billing/webhook] erro ao processar", type, resourceId, msg);
    await sql`UPDATE billing_events SET error = ${msg.slice(0, 500)} WHERE id = ${eventId}`;
    // 500 → o Mercado Pago tenta de novo mais tarde
    return NextResponse.json({ error: "erro ao processar" }, { status: 500 });
  }
}
