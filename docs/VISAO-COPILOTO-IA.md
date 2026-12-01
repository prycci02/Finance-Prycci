# Visão — Copiloto Financeiro com IA (Prycci Finance)

> Documento de produto escrito a partir da visão do Diogo. É a referência para tudo que envolve IA no app.
> Claude Code: leia antes de mexer em Insights, Crédito, chat ou qualquer parte de IA.

## A ideia em uma frase

A IA do Prycci **não é um contador e não é um chatbot genérico**. É um **copiloto financeiro**: olha tudo o que a
pessoa faz com o dinheiro, encontra os padrões, faz as contas exatas e explica com clareza o que fazer —
para ela não precisar "colocar tudo na ponta da caneta".

## Regra de ouro da arquitetura

**A conta é do código. O raciocínio é da IA.**

- Números (médias, %, juros, parcelas, projeções, score) são **calculados por código**, com fórmulas testadas.
  Nunca pedir para o modelo "fazer a conta de cabeça".
- A IA recebe esses números prontos (e pode pedir mais via ferramentas/function calling) e transforma em
  explicação, diagnóstico e plano de ação.
- Consequências: respostas exatas, auditáveis, e IA barata (um modelo leve dá conta). O modelo (Gemini, Claude
  ou outro) é escolhido por **custo x qualidade em teste**, e pode ser trocado sem reescrever o produto.

## As 5 capacidades

### 1. Entender padrões (o coração do produto)
- Agrupar transações por **estabelecimento/recorrência**, juntando cartão e Pix do mesmo destino
  (ex.: Uber no cartão + Pix para Uber = "Uber").
- Para cada padrão: média mensal, % da renda, % do gasto total, tendência (subindo/caindo), meses de histórico.
- Detectar: assinaturas recorrentes, gastos que cresceram, gastos fora do padrão, dia do mês em que o dinheiro acaba,
  renda fixa x variável.
- Exemplo de saída: "Você gasta em média R$ 640/mês com transporte (11% da sua renda), R$ 520 só em Uber.
  Nos últimos 3 meses subiu 18%."

### 2. Simulações ("e se...?")
Ferramentas de cálculo que a IA chama quando o usuário pergunta:
- **Empurrar uma conta para o mês que vem**: multa + juros de mora + IOF, ou rotativo/parcelamento da fatura,
  usando as **taxas reais dos contratos e cartões** do usuário (dados da Pluggy) quando existirem.
- Comparar opções: pagar mínimo x parcelar fatura x empréstimo pessoal x antecipar.
- Quitar ou amortizar dívida: quanto economiza, em quanto tempo.
- Toda simulação mostra a conta passo a passo e o total, não só a recomendação.

### 3. Objetivos e plano de dívidas
- Usuário cria objetivos (reserva de emergência, viagem, quitar cartão) com valor e prazo.
- O app calcula quanto guardar por mês com base no padrão real de gastos e sugere onde cortar
  (usando a capacidade 1).
- Plano de quitação de dívidas: método avalanche (juros maiores primeiro) x bola de neve (menores primeiro),
  com cronograma mês a mês.
- Acompanhamento: o objetivo atualiza sozinho com as transações.

### 4. Análise de crédito de verdade
Montar o retrato de crédito juntando:
- **Dados internos (Open Finance)**: renda média e estabilidade, comprometimento da renda, contratos e
  empréstimos ativos, uso de limite, atrasos, histórico de pagamento.
- **Birôs de crédito** (fase posterior, exige contrato e consentimento explícito do usuário — LGPD):
  Serasa Experian, Boa Vista/Equifax, Quod. Custo por consulta → recurso do plano **Business**.
- **Dados públicos do Banco Central (gratuitos)**: Selic e taxas médias de juros por banco e modalidade
  (APIs públicas do BC), para comparar a taxa do usuário com o mercado e indicar onde o crédito tende a ser mais barato.
- Saída: Score Prycci explicado, o que pesa contra, o que melhorar e em quanto tempo, e a **tendência** de
  conseguir um financiamento/empréstimo em cada modalidade.
- Linguagem sempre como **estimativa**, nunca garantia de aprovação. Decisão final é do banco.

### 5. Chat do copiloto
- O usuário pergunta em linguagem natural ("consigo empurrar a fatura?", "por que meu dinheiro acaba dia 20?").
- A IA responde usando as ferramentas acima e os dados dele, com números exatos e um próximo passo claro.
- Memória do usuário (objetivos, preferências, decisões) já existe em `ai_memory` — reaproveitar.

## Limites e cuidados
- Aviso fixo: orientação financeira automatizada; não é consultoria de investimentos, contábil ou jurídica.
- Consulta a birô só com consentimento explícito, registrado com data/hora, e revogável.
- Mandar para o modelo de IA o mínimo de dados pessoais (sem nome completo/CPF quando não for necessário).
- Medir o custo de IA por usuário/mês e manter dentro da meta de margem (lucro mínimo de 60% por assinante).

## Ordem sugerida de construção
1. Motor de padrões (capacidade 1) — puro código, sem custo de IA. Já gera valor nas telas.
2. Calculadoras de simulação (capacidade 2) + chat usando ferramentas (capacidade 5).
3. Objetivos e plano de dívidas (capacidade 3).
4. Crédito com dados internos + Banco Central (capacidade 4, sem birô).
5. Birôs de crédito (Serasa etc.), depois de contrato e regras de consentimento.
6. Teste A/B de modelos (Gemini Flash x Claude Haiku etc.) com as mesmas perguntas; escolher pelo custo x qualidade.
