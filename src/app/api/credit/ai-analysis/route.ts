import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requirePlan } from "@/lib/plan-guard";
import { creditTotalsRow } from "@/lib/credit";
import { loadScore } from "@/lib/score/load";
import { scoreAIContext } from "@/lib/score/ai-context";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

const infosBancos: Record<string, string> = {
  "Nubank": "digital, rotativo ~17%/mês, CDB 100% CDI",
  "Banco Inter": "digital, rotativo ~15%/mês, Inter Invest",
  "Caixa Econômica Federal": "público, imobiliário ~8-9%aa, consignado ~1.8%/mês",
  "Nubank Empresas": "PJ, sem tarifas, limite separado",
  "Bradesco": "tradicional, crédito ~4-6%/mês",
  "Itaú": "tradicional, crédito ~3-5%/mês",
  "Santander": "crédito ~4-6%/mês",
};

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;
    const denied = await requirePlan(userId, "hasAI");
    if (denied) return denied;

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return NextResponse.json({ error: "GEMINI_API_KEY não configurada" }, { status: 500 });

    // Números do motor do score (contas Pessoais, renda/gastos reais) — a IA só explica.
    const [r, creditRow, banksRows] = await Promise.all([
      loadScore(userId, "pessoal"),
      creditTotalsRow(userId, "pessoal"),
      sql`SELECT institution_name FROM pluggy_items WHERE user_id = ${userId} AND status <> 'DELETED'`,
    ]);
    const creditUsed = num(creditRow[0]?.used);
    const creditLimit = num(creditRow[0]?.lim);
    const bancosInfo = banksRows.map((b) => `${b.institution_name} (${infosBancos[String(b.institution_name)] || "banco conectado"})`).join(", ");

    const prompt = `Você é um consultor de crédito brasileiro. Analise a situação de crédito do usuário e escreva 3 parágrafos curtos em português. Texto limpo sem markdown.
Use SOMENTE os números abaixo, exatamente como estão (eles já foram calculados pelo app); não faça novas contas.
Fale sempre como estimativa: a decisão de crédito é do banco.

${scoreAIContext(r)}

Cartões pessoais: R$ ${creditUsed.toFixed(2)} usados de R$ ${creditLimit.toFixed(2)} de limite informado.
Bancos: ${bancosInfo || "nenhum"}.

Parágrafo 1: Situação do crédito, citando o Score Prycci e os critérios que mais pesam.
Parágrafo 2: Riscos e oportunidades (dívidas, cheque especial, uso do limite, bancos específicos).
Parágrafo 3: Recomendação prática e direta, na ordem de maior impacto no score.

Responda APENAS com JSON: {"analise":"Parágrafo 1.\\n\\nParágrafo 2.\\n\\nParágrafo 3."}`;

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 1024, responseMimeType: "application/json" },
        }),
      }
    );

    if (!res.ok) return NextResponse.json({ error: `Gemini erro: ${res.status}` }, { status: 500 });

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    let jsonText = "";
    for (const part of parts) {
      if (part.text) { const m = part.text.match(/\{[\s\S]*\}/); if (m) { jsonText = m[0]; break; } }
    }

    let raw: Record<string, unknown> = {};
    try { raw = JSON.parse(jsonText); } catch { /* */ }

    const analise = String(raw.analise || raw.análise || "Análise indisponível.")
      .replace(/\*\*/g, "").replace(/\*/g, "").replace(/^#+\s*/gm, "");

    return NextResponse.json({ analise });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Erro" }, { status: 500 });
  }
}
