import sql from "@/lib/db";
import { PLANS, type PlanType } from "@/lib/plans";
import { cancelPreapproval, getPreapproval } from "@/lib/billing/mercadopago";

// Regras de acesso das assinaturas.
//  * pagamento aprovado / renovado → plano ativo até a próxima cobrança + carência
//  * pagamento recusado (atrasado) → mantém acesso só por GRACE_DAYS, depois Free
//  * cancelado / reembolsado / chargeback → acesso até o fim do período já pago
// O app nunca confia no corpo do webhook: sempre busca o estado na API do provedor.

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
 * Busca a assinatura no Mercado Pago e grava o estado em `subscriptions`,
 * depois recalcula o plano do usuário. Seguro para rodar várias vezes.
 */
export async function syncPreapproval(
  preapprovalId: string,
  payment?: { status?: string; at?: string }
): Promise<{ userId: string } | null> {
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

  const periodEnd = pre.next_payment_date ? new Date(pre.next_payment_date) : null;
  const payStatus = payment?.status ?? null;
  const payAt = payStatus ? new Date(payment?.at ?? Date.now()) : null;

  await sql`
    INSERT INTO subscriptions (user_id, provider, provider_customer_id, provider_subscription_id, plan, status, amount,
                               current_period_end, last_payment_status, last_payment_at, updated_at)
    VALUES (${ref.userId}, 'mercadopago', ${pre.payer_id ? String(pre.payer_id) : null}, ${pre.id}, ${ref.plan},
            ${pre.status}, ${amount}, ${periodEnd}, ${payStatus}, ${payAt}, now())
    ON CONFLICT (provider_subscription_id) DO UPDATE SET
      status = EXCLUDED.status,
      provider_customer_id = COALESCE(EXCLUDED.provider_customer_id, subscriptions.provider_customer_id),
      amount = EXCLUDED.amount,
      -- só avança o fim do período quando há pagamento aprovado ou é a 1ª informação
      current_period_end = CASE
        WHEN EXCLUDED.last_payment_status = 'approved' OR subscriptions.current_period_end IS NULL
          THEN COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end)
        ELSE subscriptions.current_period_end END,
      last_payment_status = COALESCE(EXCLUDED.last_payment_status, subscriptions.last_payment_status),
      last_payment_at = COALESCE(EXCLUDED.last_payment_at, subscriptions.last_payment_at),
      updated_at = now()`;

  // Cancelada: registra quando e até quando vale o acesso já pago
  if (pre.status === "cancelled") {
    await sql`
      UPDATE subscriptions
      SET cancelled_at = COALESCE(cancelled_at, now()),
          cancel_at = COALESCE(cancel_at, current_period_end, now())
      WHERE provider_subscription_id = ${pre.id}`;
  }

  // Reembolso / chargeback: para as próximas cobranças; acesso até o fim do período pago
  if (payStatus && REVERSED_PAYMENT.includes(payStatus) && pre.status !== "cancelled") {
    await cancelPreapproval(pre.id);
    await sql`
      UPDATE subscriptions SET status = 'cancelled', cancelled_at = now(),
             cancel_at = COALESCE(current_period_end, now())
      WHERE provider_subscription_id = ${pre.id}`;
  }

  // Trocou de plano (ex.: Pro → Business): encerra as outras assinaturas ativas
  if (pre.status === "authorized") {
    const others = await sql`
      SELECT provider_subscription_id FROM subscriptions
      WHERE user_id = ${ref.userId} AND provider_subscription_id <> ${pre.id} AND status IN ('authorized', 'paused')`;
    for (const o of others) {
      try {
        await cancelPreapproval(o.provider_subscription_id);
      } catch (e) {
        console.error("[billing] falha ao cancelar assinatura antiga", o.provider_subscription_id, e);
      }
      await sql`
        UPDATE subscriptions SET status = 'cancelled', cancelled_at = now(), cancel_at = now()
        WHERE provider_subscription_id = ${o.provider_subscription_id}`;
    }
  }

  await applyEntitlement(ref.userId);
  return { userId: ref.userId };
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
      if (!end) return null;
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
      return s.cancel_at ? new Date(s.cancel_at) : end;
    default:
      return null; // pending: ainda não pagou
  }
}

/** Recalcula user_plans a partir das assinaturas do usuário. O dono não é alterado. */
export async function applyEntitlement(userId: string) {
  const subs = await sql`
    SELECT plan, status, current_period_end, last_payment_status, last_payment_at, cancel_at
    FROM subscriptions WHERE user_id = ${userId}`;

  const now = Date.now();
  let best: { plan: PaidPlan; until: Date } | null = null;
  for (const s of subs) {
    const until = accessUntil(s as Parameters<typeof accessUntil>[0]);
    if (!until || until.getTime() <= now) continue;
    const plan = s.plan as PaidPlan;
    const better =
      !best ||
      PLANS[plan].price > PLANS[best.plan].price ||
      (plan === best.plan && until > best.until);
    if (better) best = { plan, until };
  }

  const plan = best?.plan ?? "free";
  const until = best?.until ?? null;
  await sql`
    INSERT INTO user_plans (user_id, plan, status, plan_expires_at, updated_at)
    VALUES (${userId}, ${plan}, 'active', ${until}, now())
    ON CONFLICT (user_id) DO UPDATE SET
      plan = EXCLUDED.plan, status = 'active', plan_expires_at = EXCLUDED.plan_expires_at, updated_at = now()
    WHERE user_plans.role IS DISTINCT FROM 'owner'`;
}
