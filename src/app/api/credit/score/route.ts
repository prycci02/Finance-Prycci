import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requirePlan } from "@/lib/plan-guard";
import { creditTotalsRow } from "@/lib/credit";
import { loadScore } from "@/lib/score/load";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Score Prycci: todo o cálculo está em lib/score/engine.ts ("a conta é do código").
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;
    const denied = await requirePlan(userId, "hasCreditScore");
    if (denied) return denied;

    const [r, creditRow, banksListRows] = await Promise.all([
      loadScore(userId),
      creditTotalsRow(userId, "pessoal"),
      sql`SELECT DISTINCT institution_name FROM pluggy_items WHERE user_id = ${userId} AND status <> 'DELETED'`,
    ]);

    // Histórico do score (um registro por dia)
    if (r.label !== "Indisponível") {
      const today = new Date().toISOString().split("T")[0];
      try {
        await sql`INSERT INTO credit_score (user_id, score, source, recorded_at, updated_at)
          VALUES (${userId}, ${r.score}, 'Prycci Finance', ${today}, NOW())
          ON CONFLICT ON CONSTRAINT credit_score_pkey DO NOTHING`;
      } catch { /* tabela pode não ter constraint */ }
    }

    return NextResponse.json({
      score: r.score, label: r.label, color: r.color,
      criterios: r.criterios,
      capacidade: r.capacidade,
      janela: r.janela,
      exclusoes: r.exclusoes,
      entreVisoes: r.entreVisoes,
      visao: "pessoal", // plano Pro: só contas Pessoais (a visão Empresa fica para o plano Business)
      creditUsed: creditRow[0].used, creditLimit: creditRow[0].lim,
      bancos: banksListRows.map((b) => String(b.institution_name)),
    });
  } catch (error) {
    console.error("Credit score error:", error);
    return NextResponse.json({
      score: 0, label: "Indisponível", color: "red", criterios: [],
      capacidade: { rendaMedia: 0, gastosMedios: 0, disponivelMensal: 0, parcelaMaxSugerida: 0, credito12x: 0, credito24x: 0, credito36x: 0 },
      creditUsed: 0, creditLimit: 0,
    });
  }
}
