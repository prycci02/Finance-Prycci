import type { ScoreResult } from "@/lib/score/engine";

// Bloco de dados para a IA, montado a partir do motor do score ("a conta é do código"):
// a IA recebe os números prontos (renda e gastos REAIS, contas Pessoais) e só explica.
// Usado pela análise de IA do crédito e pelos Insights (análise e chat).

const brl = (v: number) => `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function scoreAIContext(r: ScoreResult, translateCategory: (c: string) => string = (c) => c): string {
  const c = r.capacidade;
  const meses = r.janela.meses.map((m) => `- ${m.mes} (peso ${m.peso}): renda real ${brl(m.renda)} | gastos reais ${brl(m.gastos)} | sobra ${brl(m.renda - m.gastos)}`).join("\n");
  const criterios = r.criterios.map((k) => `- ${k.nome}: ${k.pontos}/${k.max}. ${k.motivo} Como melhorar: ${k.comoMelhorar}`).join("\n");
  const categorias = r.categorias.map((k) => `- ${translateCategory(k.categoria)}: ${brl(k.mediaMensal)}/mês`).join("\n");
  const e = r.exclusoes;

  return `DADOS CALCULADOS PELO APP (visão ${r.scope === "pessoal" ? "PESSOAL — só contas pessoais" : "EMPRESA"}; use estes números como estão, não refaça contas):
- Renda real média: ${brl(c.rendaMedia)}/mês | Gastos reais médios: ${brl(c.gastosMedios)}/mês | Sobra: ${brl(c.rendaMedia - c.gastosMedios)}/mês
- Base: ${r.janela.mesesComDados} mês(es) fechado(s), média ponderada (recentes pesam mais)
- Fora da conta (não são renda nem gasto): transferências entre as próprias contas ${brl(e.transferenciasProprias.valor)}, pagamentos de fatura ${brl(e.pagamentosFatura.valor)}, aplicações/resgates de investimento ${brl(e.investimentos.valor)}${r.scope === "pessoal" && r.entreVisoes.recebido.valor > 0 ? `\n- Vindo das contas da empresa (pró-labore, já incluído na renda): ${brl(r.entreVisoes.recebido.valor)} no período` : ""}
- Parcela máxima sugerida para um novo crédito: ${brl(c.parcelaMaxSugerida)}/mês

SCORE PRYCCI: ${r.score}/1000 — ${r.label}
${criterios || "- Sem dados suficientes"}

MESES:
${meses || "- Sem mês fechado"}

GASTOS REAIS POR CATEGORIA (média mensal):
${categorias || "- Sem dados"}`;
}
