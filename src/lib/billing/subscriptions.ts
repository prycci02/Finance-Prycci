import sql from "@/lib/db";
import { PLANS, type PlanType } from "@/lib/plans";
import {
  cancelPreapproval,
  getPreapproval,
  listAuthorizedPayments,
  type MpPreapproval,
} from "@/lib/billing/mercadopago";

// Regras de acesso das assinaturas.
//  * pagamento aprovado / renovado → plano ativo até a próxima cobrança + carência
//  * pagamento recusado (atrasado) → mantém acesso só por GRACE_DAYS, depois Free
//  * cancelado / reembolsado / chargeback → acesso até o fim do período já pago
//
// Princípios (para avisos repetidos, atrasados ou fora de ordem):
//  1. O aviso do Mercado Pago é só um "gatilho": o estado é SEMPRE lido na API
//     (assinatura + cobranças), nunca do corpo do aviso.
//  2. Só grava se o estado lido for igual ou mais novo que o salvo
//     (provider_updated_at = last_modified do Mercado Pago).
//  3. O plano segue a assinatura AUTORIZADA MAIS RECENTE do usuário. Cancelar
//     assinaturas antigas nunca tira o acesso dado por uma assinatura ativa.

export const GRACE_DAYS = 3;
const DAY = 24 * 60 * 60 * 1000;

type PaidPlan = Exclude<PlanType, "free">;

export function buildExternalReference(userId: string, plan: PaidPlan) {
  return `${userId}|${plan}`;
}

function parseExternalReference(ref?: string): { userId: string; plan: PaidPlan } | null {
  if (!ref) return null;
  const [userId, plan] = ref.split("|");
  if (!userId || (plan !== "pro" && plan !== "business")) return null;
  return { userId, plan };
}

const BAD_PAYMENT = ["rejected", "cancelled"];
const REVERSED_PAYMENT = ["refunded", "charged_back"];

/**
 * Lê a assinatura e as cobranças dela no Mercado Pago, grava em `subscriptions`
 * (se for mais nova que o salvo) e recalcula o plano do usuário.
 * Pode rodar quantas vezes quiser, em qualquer ordem.
 */
export async function syncPreapproval(preapprovalId: string): Promise<{ userId: string } | null> {
  const pre = await getPreapproval(preapprovalId);
  const ref = parseExternalReference(pre.external_reference);
  if (!ref) {
    console.warn("[billing] preapproval sem external_reference reconhecida:", preapprovalId);
    return null;
  }

  // Defesa: o valor cobrado precisa bater com o preço do plano
  const amount = Number(pre.auto_recurring?.transaction_amount ?? 0);
  if (Math.abs(amount - PLANS[ref.plan].price) > 0.01 || pre.auto_recurring?.currency_id !== "BRL") {
    console.error("[billing] valor/moeda não confere com o plano", { preapprovalId, plan: ref.plan, amount });
    return null;
  }

  // Cobranças desta assinatura (mais nova primeiro)
  const charges = await listAuthorizedPayments(pre.id);
  const withPayment = charges.filter((c) => c.payment?.status);
  const latest = withPayment[0];
  const lastApproved = withPayment.find((c) => c.payment?.status === "approved");
  const lastPaymentStatus = latest?.payment?.status ?? null;
  const lastPaymentAt = latest ? new Date(latest.last_modified || latest.date_created || Date.now()) : null;

  // Fim do período pago: a próxima cobrança, desde que a última tenha sido aprovada
  const periodEnd =
    lastApproved && pre.next_payment_date && latest === lastApproved ? new Date(pre.next_payment_date) : null;

  const providerUpdatedAt = pre.last_modified ? new Date(pre.last_modified) : new Date();

  await sql`
    INSERT INTO subscriptions (user_id, provider, provider_customer_id, provider_subscription_id, plan, status, amount,
                               current_period_end, last_payment_status, last_payment_at, provider_updated_at, updated_at)
    VALUES (${ref.userId}, 'mercadopago', ${pre.payer_id ? String(pre.payer_id) : null}, ${pre.id}, ${ref.plan},
            ${pre.status}, ${amount}, ${periodEnd}, ${lastPaymentStatus}, ${lastPaymentAt}, ${providerUpdatedAt}, now())
    ON CONFLICT (provider_subscription_id) DO UPDATE SET
      status = EXCLUDED.status,
      provider_customer_id = COALESCE(EXCLUDED.provider_customer_id, subscriptions.provider_customer_id),
      amount = EXCLUDED.amount,
      current_period_end = COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end),
      last_payment_status = COALESCE(EXCLUDED.last_payment_status, subscriptions.last_payment_status),
      last_payment_at = COALESCE(EXCLUDED.last_payment_at, subscriptions.last_payment_at),
      provider_updated_at = EXCLUDED.provider_updated_at,
      updated_at = now()
    -- estado velho (aviso atrasado / leitura concorrente) nunca sobrescreve um mais novo
    WHERE subscriptions.provider_updated_at IS NULL
       OR subscriptions.provider_updated_at <= EXCLUDED.provider_updated_at`;

  if (pre.status === "cancelled") {
    await sql`
      UPDATE subscriptions
      SET cancelled_at = COALESCE(cancelled_at, now()),
          cancel_at = COALESCE(cancel_at, current_period_end, now())
      WHERE provider_subscription_id = ${pre.id}`;
  }

  // Reembolso / chargeback na última cobrança: para de cobrar; acesso até o fim do período pago
  if (lastPaymentStatus && REVERSED_PAYMENT.includes(lastPaymentStatus) && pre.status !== "cancelled") {
    await cancelPreapproval(pre.id);
    await sql`
      UPDATE subscriptions SET status = 'cancelled', cancelled_at = now(),
             cancel_at = COALESCE(current_period_end, now())
      WHERE provider_subscription_id = ${pre.id}`;
  }

  await closeOlderAuthorized(ref.userId);
  await applyEntitlement(ref.userId);
  return { userId: ref.userId };
}

/**
 * Troca de plano: só a assinatura autorizada MAIS RECENTE continua; as
 * autorizadas mais antigas são canceladas no provedor. Nunca o contrário —
 * um aviso atrasado de uma assinatura antiga não derruba a nova.
 */
async function closeOlderAuthorized(userId: string) {
  const active = await sql`
    SELECT provider_subscription_id, created_at FROM subscriptions
    WHERE user_id = ${userId} AND status IN ('authorized', 'paused')
    ORDER BY created_at DESC`;
  for (const old of active.slice(1)) {
    try {
      await cancelPreapproval(old.provider_subscription_id);
    } catch (e) {
      console.error("[billing] falha ao cancelar assinatura antiga", old.provider_subscription_id, e);
      continue; // tenta de novo no próximo sync
    }
    await sql`
      UPDATE subscriptions SET status = 'cancelled', cancelled_at = now(), cancel_at = now(), updated_at = now()
      WHERE provider_subscription_id = ${old.provider_subscription_id}`;
  }
}

/** Até quando uma assinatura dá acesso (null = não dá). */
function accessUntil(s: {
  status: string;
  current_period_end: Date | null;
  last_payment_status: string | null;
  last_payment_at: Date | null;
  cancel_at: Date | null;
}): Date | null {
  const end = s.current_period_end ? new Date(s.current_period_end) : null;
  switch (s.status) {
    case "authorized": {
      if (!end) return null; // ainda sem cobrança aprovada
      let until = new Date(end.getTime() + GRACE_DAYS * DAY);
      if (s.last_payment_status && BAD_PAYMENT.includes(s.last_payment_status) && s.last_payment_at) {
        const graceEnd = new Date(new Date(s.last_payment_at).getTime() + GRACE_DAYS * DAY);
        if (graceEnd < until) until = graceEnd;
      }
      return until;
    }
    case "paused":
      return end;
    case "cancelled":
      if (!end) return null; // nunca foi paga
      return s.cancel_at ? new Date(Math.min(new Date(s.cancel_at).getTime(), end.getTime())) : end;
    default:
      return null; // pending
  }
}

/**
 * Recalcula user_plans:
 *  1º a assinatura AUTORIZADA mais recente que ainda dá acesso;
 *  2º senão, a que dá acesso por mais tempo (ex.: cancelada com período pago restante);
 *  senão Free. O dono (role = owner) nunca é alterado.
 */
export async function applyEntitlement(userId: string) {
  const subs = await sql`
    SELECT plan, status, current_period_end, last_payment_status, last_payment_at, cancel_at, created_at
    FROM subscriptions WHERE user_id = ${userId}
    ORDER BY created_at DESC`;

  const now = Date.now();
  const withAccess = subs
    .map((s) => ({ s, until: accessUntil(s as Parameters<typeof accessUntil>[0]) }))
    .filter((x): x is { s: (typeof subs)[number]; until: Date } => !!x.until && x.until.getTime() > now);

  const chosen =
    withAccess.find((x) => x.s.status === "authorized") ??
    withAccess.sort((a, b) => b.until.getTime() - a.until.getTime())[0];

  const plan = (chosen?.s.plan as PaidPlan | undefined) ?? "free";
  const until = chosen?.until ?? null;
  await sql`
    INSERT INTO user_plans (user_id, plan, status, plan_expires_at, updated_at)
    VALUES (${userId}, ${plan}, 'active', ${until}, now())
    ON CONFLICT (user_id) DO UPDATE SET
      plan = EXCLUDED.plan, status = 'active', plan_expires_at = EXCLUDED.plan_expires_at, updated_at = now()
    WHERE user_plans.role IS DISTINCT FROM 'owner'`;
}

/**
 * Rede de segurança caso um aviso não chegue: relê no Mercado Pago as
 * assinaturas "vivas" do usuário. Usada ao abrir o app/perfil.
 *  - pendentes criadas nas últimas 24h (o pagamento pode ter sido feito)
 *  - autorizadas/pausadas não conferidas há mais de 1h (renovação, cancelamento)
 */
export async function reconcileUser(userId: string) {
  const due = await sql`
    SELECT provider_subscription_id FROM subscriptions
    WHERE user_id = ${userId} AND (
      (status = 'pending' AND created_at > now() - interval '24 hours') OR
      (status IN ('authorized', 'paused') AND updated_at < now() - interval '1 hour')
    )
    ORDER BY created_at DESC LIMIT 5`;
  for (const d of due) {
    try {
      await syncPreapproval(d.provider_subscription_id);
    } catch (e) {
      console.error("[billing] reconcile falhou", d.provider_subscription_id, e instanceof Error ? e.message : e);
    }
  }
  return due.length;
}

/** Cancela no provedor só se lá ela ainda estiver pendente; se já foi paga, apenas sincroniza. */
export async function cancelIfStillPending(preapprovalId: string): Promise<"cancelled" | "synced"> {
  const pre: MpPreapproval = await getPreapproval(preapprovalId);
  if (pre.status === "pending") {
    await cancelPreapproval(preapprovalId);
    await syncPreapproval(preapprovalId);
    return "cancelled";
  }
  await syncPreapproval(preapprovalId);
  return "synced";
}
