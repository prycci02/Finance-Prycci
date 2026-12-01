import crypto from "crypto";

// Cliente mínimo da API do Mercado Pago (Assinaturas / preapproval).
// Docs: https://www.mercadopago.com.br/developers/pt/reference/subscriptions/_preapproval/post
//       https://www.mercadopago.com.br/developers/pt/docs/your-integrations/notifications/webhooks

const API = "https://api.mercadopago.com";

function accessToken(): string {
  const t = (process.env.MP_ACCESS_TOKEN || "").trim();
  if (!t) throw new Error("MP_ACCESS_TOKEN não configurado");
  return t;
}

/** true quando as credenciais são de teste (sandbox). */
export function isTestMode(): boolean {
  return accessToken().startsWith("TEST-") || process.env.MP_MODE === "test";
}

async function mp<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken()}`,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "X-Idempotency-Key": idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) {
    // Não inclui o token; a mensagem do MP ajuda a diagnosticar
    throw new MpError(res.status, `Mercado Pago ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new MpError(502, `Mercado Pago ${method} ${path} → resposta não é JSON`);
  }
}

/** Erro da API do Mercado Pago, com o código HTTP (404 = não existe, 5xx = falha temporária). */
export class MpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "MpError";
  }
  /** 4xx (exceto 429): o recurso não existe / não é desta conta → não adianta tentar de novo. */
  get isPermanent() {
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

export interface MpPreapproval {
  id: string;
  status: "pending" | "authorized" | "paused" | "cancelled" | string;
  external_reference?: string;
  payer_id?: number;
  init_point?: string;
  next_payment_date?: string;
  last_modified?: string;
  date_created?: string;
  auto_recurring?: { transaction_amount?: number; currency_id?: string };
  reason?: string;
}

export interface MpAuthorizedPayment {
  id: number | string;
  preapproval_id: string;
  status?: string; // scheduled | processed | recycling | cancelled
  date_created?: string;
  last_modified?: string;
  payment?: { id?: number; status?: string; status_detail?: string };
}

export interface MpPayment {
  id: number;
  status: string; // approved | rejected | refunded | charged_back | ...
  date_approved?: string;
  metadata?: Record<string, unknown>;
  point_of_interaction?: { transaction_data?: { subscription_id?: string } };
}

export function createPreapproval(input: {
  reason: string;
  externalReference: string;
  payerEmail: string;
  amount: number;
  backUrl: string;
}) {
  return mp<MpPreapproval>(
    "POST",
    "/preapproval",
    {
      reason: input.reason,
      external_reference: input.externalReference,
      payer_email: input.payerEmail,
      auto_recurring: {
        frequency: 1,
        frequency_type: "months",
        transaction_amount: input.amount,
        currency_id: "BRL",
      },
      back_url: input.backUrl,
      status: "pending", // o cliente escolhe a forma de pagamento no link (init_point)
    },
    crypto.randomUUID()
  );
}

export const getPreapproval = (id: string) => mp<MpPreapproval>("GET", `/preapproval/${encodeURIComponent(id)}`);

export const cancelPreapproval = (id: string) =>
  mp<MpPreapproval>("PUT", `/preapproval/${encodeURIComponent(id)}`, { status: "cancelled" });

export const getAuthorizedPayment = (id: string) =>
  mp<MpAuthorizedPayment>("GET", `/authorized_payments/${encodeURIComponent(id)}`);

/** Pagamentos (cobranças) de uma assinatura, do mais novo para o mais antigo. */
export async function listAuthorizedPayments(preapprovalId: string): Promise<MpAuthorizedPayment[]> {
  const d = await mp<{ results?: MpAuthorizedPayment[] }>(
    "GET",
    `/authorized_payments/search?preapproval_id=${encodeURIComponent(preapprovalId)}`
  );
  const time = (a: MpAuthorizedPayment) => new Date(a.last_modified || a.date_created || 0).getTime();
  return (d.results ?? []).sort((a, b) => time(b) - time(a));
}

export const getPayment = (id: string) => mp<MpPayment>("GET", `/v1/payments/${encodeURIComponent(id)}`);

/**
 * Valida o cabeçalho x-signature de um webhook do Mercado Pago.
 *   x-signature: ts=<timestamp>,v1=<hmac>
 *   manifesto:   id:<data.id da URL>;request-id:<x-request-id>;ts:<ts>;
 *   v1 = HMAC-SHA256(manifesto, segredo do webhook) em hexadecimal.
 * Pares ausentes são omitidos do manifesto; data.id alfanumérico vai em minúsculas.
 */
export function verifyWebhookSignature(params: {
  xSignature: string | null;
  xRequestId: string | null;
  dataId: string | null;
}): boolean {
  const secret = (process.env.MP_WEBHOOK_SECRET || "").trim();
  if (!secret || !params.xSignature) return false;

  let ts: string | undefined;
  let v1: string | undefined;
  for (const part of params.xSignature.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s?.trim());
    if (k === "ts") ts = v;
    if (k === "v1") v1 = v;
  }
  if (!ts || !v1) return false;

  let manifest = "";
  if (params.dataId) manifest += `id:${/[a-z]/i.test(params.dataId) ? params.dataId.toLowerCase() : params.dataId};`;
  if (params.xRequestId) manifest += `request-id:${params.xRequestId};`;
  manifest += `ts:${ts};`;

  const expected = crypto.createHmac("sha256", secret).update(manifest).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(v1, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
