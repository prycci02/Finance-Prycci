import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { PLANS, getPlanLimits, type PlanLimits, type PlanType } from "@/lib/plans";

// Travas de plano no SERVIDOR. A tela (UpgradeOverlay) só esconde; quem
// realmente bloqueia é isto aqui, porque a API pode ser chamada direto.

export type Role = "user" | "owner";

export interface UserPlan {
  plan: PlanType;   // plano efetivo (owner sempre "business")
  status: string;
  role: Role;
  limits: PlanLimits;
}

type BooleanFeature = {
  [K in keyof PlanLimits]: PlanLimits[K] extends boolean ? K : never;
}[keyof PlanLimits];

const FEATURE_NAMES: Record<BooleanFeature, string> = {
  hasAI: "Insights com IA",
  hasCreditScore: "Score de crédito",
  hasSimulator: "Simulador de crédito",
  hasExport: "Exportação de relatórios",
  hasAPI: "Acesso à API",
};

// Lê o plano do usuário. Se o banco falhar, LANÇA erro (não finge que é Free
// nem libera tudo) — a rota que chamou devolve 500.
export async function getUserPlan(userId: string): Promise<UserPlan> {
  const [row] = await sql`SELECT plan, status, role, plan_expires_at FROM user_plans WHERE user_id = ${userId}`;

  const role: Role = row?.role === "owner" ? "owner" : "user";
  if (role === "owner") {
    return { plan: "business", status: "active", role, limits: getPlanLimits("business") };
  }

  // plan_expires_at: fim do período pago (+ carência). Passou → volta a ser Free,
  // mesmo que nenhum aviso do provedor de pagamento tenha chegado.
  const expired = row?.plan_expires_at != null && new Date(row.plan_expires_at) <= new Date();
  const plan: PlanType =
    row && row.status === "active" && !expired && row.plan in PLANS ? (row.plan as PlanType) : "free";
  return { plan, status: row?.status ?? "active", role, limits: getPlanLimits(plan) };
}

function planDenied(feature: string, plan: PlanType) {
  return NextResponse.json(
    { error: `${feature} não está disponível no seu plano.`, code: "PLAN_REQUIRED", plan },
    { status: 403 }
  );
}

// Uso numa rota: const denied = await requirePlan(userId, "hasAI"); if (denied) return denied;
export async function requirePlan(userId: string, feature: BooleanFeature): Promise<NextResponse | null> {
  const p = await getUserPlan(userId);
  return p.limits[feature] ? null : planDenied(FEATURE_NAMES[feature], p.plan);
}

// Bloqueia conectar um banco NOVO se o usuário já atingiu maxBanks.
export async function requireBankSlot(userId: string): Promise<NextResponse | null> {
  const p = await getUserPlan(userId);
  if (p.limits.maxBanks === Infinity) return null;
  const [row] = await sql`SELECT COUNT(*)::int AS count FROM pluggy_items WHERE user_id = ${userId} AND source = 'pluggy'`;
  if ((row?.count ?? 0) < p.limits.maxBanks) return null;
  return NextResponse.json(
    {
      error: `Seu plano permite ${p.limits.maxBanks} banco(s). Faça upgrade para conectar mais.`,
      code: "BANK_LIMIT",
      plan: p.plan,
      maxBanks: p.limits.maxBanks,
    },
    { status: 403 }
  );
}

// Rotas administrativas: só o dono.
export async function requireOwner(userId: string): Promise<NextResponse | null> {
  const p = await getUserPlan(userId);
  return p.role === "owner"
    ? null
    : NextResponse.json({ error: "Acesso restrito ao administrador." }, { status: 403 });
}

// Limita a data inicial de um filtro ao histórico permitido pelo plano.
// Ex.: Free (30 dias) pedindo desde janeiro → recebe só os últimos 30 dias.
export function clampStartDate(start: string, limits: PlanLimits): string {
  if (limits.historyDays === Infinity) return start;
  const min = new Date();
  min.setDate(min.getDate() - limits.historyDays);
  const minStr = min.toISOString().split("T")[0];
  return start < minStr ? minStr : start;
}
