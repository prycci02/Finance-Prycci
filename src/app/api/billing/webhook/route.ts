import { NextResponse } from "next/server";
import sql from "@/lib/db";
import {
  MpError,
  getAuthorizedPayment,
  getPayment,
  verifyWebhookSignature,
} from "@/lib/billing/mercadopago";
import { syncPreapproval } from "@/lib/billing/subscriptions";

export const dynamic = "force-dynamic";

// Tempo máximo processando antes de responder (o Mercado Pago espera até 22s).
// Se passar disso, responde 200 mesmo assim: a conferência ao abrir o app
// (reconcileUser) completa o que faltar.
const PROCESS_BUDGET_MS = 8000;

// Avisos do Mercado Pago. Esta rota é pública (sem login), então:
//  * assinatura x-signature inválida  → 401 (único caso de recusa);
//  * assinatura válida                → 200, mesmo que o pagamento/assinatura
//    não exista ou não seja nosso (só registra no log e em billing_events);
//  * só devolve 500 em falha TEMPORÁRIA (Mercado Pago fora do ar, banco
//    indisponível), para o Mercado Pago tentar de novo — nunca por dado estranho.
// O aviso é só um gatilho: o estado real é sempre lido na API do Mercado Pago.
export async function POST(request: Request) {
  const url = new URL(request.url);
  const raw = await request.text().catch(() => "");
  let body: Record<string, unknown> = {};
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    // corpo não é JSON: seguimos só com o que vem na URL
  }

  const dataIdFromUrl = url.searchParams.get("data.id");
  const valid = verifyWebhookSignature({
    xSignature: request.headers.get("x-signature"),
    xRequestId: request.headers.get("x-request-id"),
    dataId: dataIdFromUrl,
  });
  if (!valid) {
    console.warn("[billing/webhook] assinatura inválida — aviso recusado");
    return NextResponse.json({ error: "assinatura inválida" }, { status: 401 });
  }

  const bodyData = (body.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
  const type = String(body.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic") ?? "");
  const resourceId = String(dataIdFromUrl ?? bodyData.id ?? "").trim();
  const action = String(body.action ?? "");

  if (!resourceId) {
    console.info("[billing/webhook] aviso sem data.id — ignorado", { type, action });
    return ok({ ignored: "sem data.id" });
  }

  const eventId = `mp:${body.id != null ? String(body.id) : `${type}:${resourceId}:${request.headers.get("x-request-id") ?? ""}`}`;

  try {
    const [seen] = await sql`
      INSERT INTO billing_events (id, provider, type, resource_id)
      VALUES (${eventId}, 'mercadopago', ${type.slice(0, 100)}, ${resourceId.slice(0, 100)})
      ON CONFLICT (id) DO UPDATE SET id = billing_events.id
      RETURNING processed_at`;
    if (seen?.processed_at) return ok({ duplicate: true });
  } catch (e) {
    // banco indisponível: falha temporária → o Mercado Pago reenvia depois
    console.error("[billing/webhook] banco indisponível ao registrar aviso", msgOf(e));
    return NextResponse.json({ error: "temporariamente indisponível" }, { status: 500 });
  }

  const result = await Promise.race([
    handle(type, resourceId).then(
      (note) => ({ kind: "done" as const, note }),
      (error) => ({ kind: "error" as const, error })
    ),
    new Promise<{ kind: "timeout" }>((r) => setTimeout(() => r({ kind: "timeout" }), PROCESS_BUDGET_MS)),
  ]);

  if (result.kind === "timeout") {
    console.warn("[billing/webhook] processamento passou do tempo; respondendo 200", { type, resourceId });
    await mark(eventId, "tempo esgotado — será conferido ao abrir o app", false);
    return ok({ deferred: true });
  }

  if (result.kind === "done") {
    if (result.note) console.info("[billing/webhook]", result.note, { type, action, resourceId });
    await mark(eventId, result.note, true);
    return ok(result.note ? { ignored: result.note } : {});
  }

  // erro
  const error = result.error;
  if (error instanceof MpError && error.isPermanent) {
    // ex.: 404 "Payment not found" (simulação do painel, ou recurso de outra conta)
    const note = `ignorado: Mercado Pago respondeu ${error.status} para ${type} ${resourceId}`;
    console.info("[billing/webhook]", note);
    await mark(eventId, note, true);
    return ok({ ignored: `não encontrado no Mercado Pago (${error.status})` });
  }
  if (error instanceof MpError || isConnectionError(error)) {
    console.error("[billing/webhook] falha temporária", type, resourceId, msgOf(error));
    await mark(eventId, msgOf(error), false);
    return NextResponse.json({ error: "temporariamente indisponível" }, { status: 500 });
  }
  // qualquer outro erro = dado inesperado → não adianta reenviar
  console.error("[billing/webhook] dado inesperado — ignorado", type, resourceId, msgOf(error));
  await mark(eventId, `dado inesperado: ${msgOf(error)}`, true);
  return ok({ ignored: "dado inesperado" });
}

/** Processa o aviso. Devolve uma observação quando não há nada a fazer. */
async function handle(type: string, resourceId: string): Promise<string | null> {
  if (type === "subscription_preapproval") {
    const r = await syncPreapproval(resourceId);
    return r ? null : "assinatura não é deste app";
  }
  if (type === "subscription_authorized_payment") {
    const ap = await getAuthorizedPayment(resourceId);
    if (!ap?.preapproval_id) return "cobrança sem assinatura vinculada";
    const r = await syncPreapproval(ap.preapproval_id);
    return r ? null : "assinatura não é deste app";
  }
  if (type === "payment") {
    const p = await getPayment(resourceId);
    const subId =
      (p?.metadata?.preapproval_id as string | undefined) ||
      p?.point_of_interaction?.transaction_data?.subscription_id;
    if (!subId) return "pagamento avulso (não é de assinatura)";
    const r = await syncPreapproval(String(subId));
    return r ? null : "assinatura não é deste app";
  }
  return `tipo "${type || "vazio"}" não tratado`;
}

function ok(extra: Record<string, unknown>) {
  return NextResponse.json({ ok: true, ...extra }, { status: 200 });
}

function msgOf(e: unknown) {
  return (e instanceof Error ? e.message : String(e)).slice(0, 500);
}

function isConnectionError(e: unknown) {
  const m = msgOf(e).toLowerCase();
  const code = (e as { code?: string })?.code ?? "";
  return (
    ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "CONNECT_TIMEOUT", "CONNECTION_CLOSED", "57P01", "53300"].includes(code) ||
    m.includes("fetch failed") || m.includes("timeout") || m.includes("connection")
  );
}

/** Atualiza o registro do aviso; nunca derruba a resposta. */
async function mark(eventId: string, note: string | null, processed: boolean) {
  try {
    if (processed) {
      await sql`UPDATE billing_events SET processed_at = now(), error = ${note?.slice(0, 500) ?? null} WHERE id = ${eventId}`;
    } else {
      await sql`UPDATE billing_events SET error = ${note?.slice(0, 500) ?? null} WHERE id = ${eventId}`;
    }
  } catch (e) {
    console.error("[billing/webhook] não registrou o resultado do aviso", msgOf(e));
  }
}
