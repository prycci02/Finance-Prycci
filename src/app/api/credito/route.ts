import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requirePlan } from "@/lib/plan-guard";
import { translateInstitution } from "@/lib/institutions";
import { getCreditSummary } from "@/lib/credit";
import { loadScore } from "@/lib/score/load";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;
    const denied = await requirePlan(userId, "hasCreditScore");
    if (denied) return denied;

    // === SEÇÕES 1 e 2: Score Prycci e capacidade de empréstimo ===
    // Mesmo motor de /api/credit/score (lib/score/engine.ts): renda real em 6 meses,
    // dívidas, reserva etc. As duas rotas nunca divergem.
    const [score, credit] = await Promise.all([loadScore(userId, "pessoal"), getCreditSummary(userId, "pessoal")]);
    const scoreBreakdown = {
      total: score.score, label: score.label, color: score.color,
      criterios: score.criterios, janela: score.janela, exclusoes: score.exclusoes, entreVisoes: score.entreVisoes, visao: score.scope,
    };
    const c = score.capacidade;
    const loanCapacity = {
      avgIncome: c.rendaMedia, avgExpense: c.gastosMedios, disponivel: c.disponivelMensal, parcelaMax: c.parcelaMaxSugerida,
      credito12x: c.credito12x, credito24x: c.credito24x, credito36x: c.credito36x,
    };

    // === SEÇÃO 4: Cartões de crédito por banco ===
    // Mesmo resumo do dashboard: sem cartões de conexões apagadas, sinal correto,
    // cartões sem limite informado à parte (fora do total de limite).
    const cardsByBank = credit.cards.map((c) => ({
      name: c.name,
      institution: translateInstitution(c.institution),
      limit: c.limit ?? 0,
      used: c.used,
      available: c.available ?? 0,
      limitUnknown: c.limit === null,
    }));

    const totalCreditLimit = credit.limit;
    const totalCreditUsed = credit.used;

    // === SEÇÃO 5: Consultas CPF ===
    const [cpfConsultations, recentCpfCount] = await Promise.all([
      sql`SELECT id, consulted_at::text AS consulted_at, institution, type
          FROM cpf_consultations WHERE user_id = ${userId}
          ORDER BY consulted_at DESC LIMIT 20`,
      sql`SELECT COUNT(*)::int AS count FROM cpf_consultations
          WHERE user_id = ${userId} AND consulted_at >= NOW() - INTERVAL '30 days'`,
    ]);

    // === SEÇÃO extra: Empréstimos ativos ===
    const loans = await sql`
      SELECT *, COALESCE(outstanding_balance, 0)::float AS outstanding_balance
      FROM loans WHERE user_id = ${userId} ORDER BY updated_at DESC`;
    const totalLoanDebt = loans.reduce((s, l) => s + num(l.outstanding_balance), 0);

    return NextResponse.json({
      scoreBreakdown,
      loanCapacity,
      cardsByBank,
      totalCreditLimit, totalCreditUsed,
      totalCreditAvailable: credit.available,
      creditPercent: credit.percent,
      totalCreditUsedWithoutLimit: credit.usedWithoutLimit,
      loans: loans.map((l) => ({ ...l, institution_name: translateInstitution(l.institution_name) })),
      totalLoanDebt,
      cpfConsultations: cpfConsultations || [],
      recentCpfCount: num(recentCpfCount[0]?.count),
    });
  } catch (error) {
    console.error("Credito error:", error instanceof Error ? error.message : error);
    return NextResponse.json({
      scoreBreakdown: { total: 0, label: "Indisponível", color: "red", criterios: [] },
      loanCapacity: { avgIncome: 0, avgExpense: 0, disponivel: 0, parcelaMax: 0, credito12x: 0, credito24x: 0, credito36x: 0 },
      cardsByBank: [], totalCreditLimit: 0, totalCreditUsed: 0, totalCreditAvailable: 0,
      loans: [], totalLoanDebt: 0, cpfConsultations: [], recentCpfCount: 0,
      _error: error instanceof Error ? error.message : "Erro desconhecido",
    });
  }
}
