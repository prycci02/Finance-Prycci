# Plano de Lançamento — Prycci Finance (assinaturas)

Objetivo: transformar o Prycci Finance em um produto vendável por assinatura (Free / Pro / Business).
Este arquivo é o roteiro para o Claude Code. Trabalhe **uma fase por vez**, na ordem. Ao terminar cada fase:
rode `npm run build`, faça commit e push, e marque as tarefas como feitas aqui (`[x]`).

Regras gerais para o Claude Code:
- Explique cada mudança em português simples para o Diogo (ele não é programador).
- Nunca mostre senhas/chaves no chat. Segredos ficam só no `.env.local` e na Vercel.
- Mudanças no banco: criar um arquivo novo em `supabase/migrations/` (017, 018, ...) e aplicar pelo `DATABASE_URL`.
- Antes de qualquer coisa irreversível (apagar dados, trocar chaves), pergunte ao Diogo.
- Itens marcados **[DECISÃO DO DIOGO]** não devem ser decididos sozinho: pergunte.

---

## Fase 0 — Fechar a segurança e limpar o projeto

- [x] Remover as políticas RLS "Allow all" de todas as tabelas; manter só as que limitam cada usuário aos próprios dados. Testar com a chave anon que nada é lido.
- [x] Empréstimos e score com `user_id = 'default'`: passar para o dono correto; corrigir o sync para sempre gravar `user_id`.
- [x] Remover dependências não usadas: `next-auth`, `@anthropic-ai/sdk` e o código legado em `src/lib/auth.ts` e `src/lib/supabase/rest.ts` (se nada usar).
- [x] Remover rotas de debug restantes (`api/pluggy/debug`, `api/pluggy/debug-cache`, `api/cartoes/debug`) ou deixá-las acessíveis só ao dono (ver Fase 1, papel `owner`).
- [x] `npm audit fix` (sem `--force`) e conferir que o build passa. _(17 → 7 alertas; os 7 restantes exigem atualizações grandes, como Next 14 → 16, e ficaram para depois.)_
- [x] Atualizar o `README.md` com o que o app é e como rodar.

## Fase 1 — Planos e travas no servidor (pré-requisito para cobrar)

Hoje as travas de plano existem só na tela (`UpgradeOverlay`). Nenhuma rota da API confere o plano:
um usuário Free consegue usar IA, simulador e conectar bancos ilimitados chamando a API direto.

- [x] Criar helper `requirePlan(userId, recurso)` em `src/lib/` que lê `user_plans` e usa `getPlanLimits()` de `src/lib/plans.ts`.
- [x] Aplicar no servidor:
  - `api/insights/*` e `api/credit/ai-analysis` → exige `hasAI`
  - `api/credito/*` (score, simulador) → exige `hasCreditScore` / `hasSimulator` _(o simulador é calculado na própria tela, sem rota de API: no servidor ele depende do score — `hasCreditScore` — e na tela tem trava própria por `hasSimulator`)_
  - `api/pluggy/items` (POST) e `api/pluggy/connect-token` (sem itemId) → respeitar `maxBanks`
  - Filtros de período → respeitar `historyDays` no Free
- [x] `api/user/plan`: hoje devolve "free" quando dá erro no banco, escondendo o problema. Passar a devolver erro 500 e registrar no log.
- [x] Papel de dono: adicionar coluna `role` em `user_plans` (`user` | `owner`). O dono (prycci02@gmail.com) tem acesso total sempre, sem depender de assinatura. Usar esse papel também para liberar rotas administrativas.
- [x] Mostrar o limite certo na tela (ex.: "Limite: 1" só aparece no Free).

## Fase 2 — Cobrança e assinaturas ✅ concluída em 01/12/2026 (modo de teste)

~~**[DECISÃO DO DIOGO]** Qual plataforma de pagamento?~~ ~~**[DECISÃO DO DIOGO]** Preços finais.~~

> **Decisões (30/11/2026):**
> - **Plataforma: Mercado Pago**, com a API de Assinaturas (`preapproval`) e webhooks validados pelo cabeçalho `x-signature`.
> - **Preços: Pro R$ 97/mês e Business R$ 197/mês**, definidos **só** em `src/lib/plans.ts`; a página `/pricing` lê de lá.
> - Montar e testar primeiro no **modo de teste** do Mercado Pago.
>
> Observação: as assinaturas do Mercado Pago cobram em **cartão de crédito** (e saldo em conta MP).
> **Pix não aparece como meio de cobrança recorrente** na API de Assinaturas (confirmar no teste) — se Pix for indispensável,
> será preciso um fluxo separado (ex.: cobrança avulsa mensal por Pix), a decidir.

- [x] Criar tabela `subscriptions` (user_id, provedor, id externo do cliente e da assinatura, plano, status, período atual, data de cancelamento, criado/atualizado).
- [x] Criar `api/billing/checkout`: gera o link de pagamento do plano escolhido, com o `user_id` nos metadados. Substitui o mock em `api/stripe/checkout`.
- [x] Criar `api/billing/webhook`: **valida a assinatura/segredo do provedor** (sem isso, qualquer um "vira Pro"), é idempotente (o mesmo evento duas vezes não quebra nada) e atualiza `subscriptions` + `user_plans`:
  - pagamento aprovado / renovado → plano ativo
  - pagamento atrasado → período de carência (ex.: 3 dias) e depois volta para Free
  - cancelado / reembolsado / chargeback → volta para Free no fim do período pago
- [x] Este endpoint precisa ficar fora da exigência de login do `middleware.ts`, mas protegido pela validação do provedor.
- [x] Tela Perfil: mostrar plano, status, próxima cobrança e botão "Gerenciar assinatura" / "Cancelar".
- [x] Página `/pricing`: botões levam ao checkout real; depois do pagamento, voltar para `/perfil?upgrade=success`.
- [x] Testar o fluxo inteiro no modo de teste (sandbox) do provedor antes de ligar o modo real. _(01/12/2026: pagamento de teste de R$ 97 aprovado e conta de teste virou Pro. Nenhum aviso (webhook) do Mercado Pago chegou ao app nesse teste; o plano foi ativado pela conferência direta na API — ver item abaixo.)_
- [x] Robustez: o estado da assinatura é sempre lido na API do Mercado Pago (o aviso é só gatilho); vale a assinatura autorizada **mais recente**; cancelar assinaturas antigas nunca rebaixa a ativa; avisos fora de ordem são ignorados (`provider_updated_at`, migration 020); ao abrir o app/Perfil, assinaturas pendentes/ativas são reconferidas no Mercado Pago.
- [x] Confirmar a entrega dos webhooks no painel do Mercado Pago. _(01/12/2026: "Simular notificação" do painel (modo teste) → app respondeu 200; aviso registrado em `billing_events` e processado em 0,35 s. Assinatura inválida → 401. Aviso de item inexistente/de outra conta → 200 e só registro.)_
- [ ] **Na hora de lançar (não faz parte da Fase 2):** antes de ligar o modo real, trocar para as credenciais de produção, configurar o webhook do modo produção e remover `MP_MODE`/`MP_TEST_PAYER_EMAIL` da Vercel.

## Fase 3 — Dados bancários (Open Finance)

**[DECISÃO DO DIOGO]** O MeuPluggy é para uso pessoal. Para vender, é preciso um plano comercial da Pluggy (ou alternativa: Belvo, Tecnospeed etc.). Conversar com a Pluggy sobre plano para startup antes de lançar. Esse é o maior custo fixo do produto.

- [ ] Remover o tratamento especial de "MeuPluggy" do código quando o plano comercial estiver ativo (ou manter só para a conta do dono).
- [ ] Sincronização automática diária: rota protegida por segredo (`CRON_SECRET`) + Vercel Cron, sincronizando todos os usuários ativos em lotes (respeitando o limite de 60s por função).
  _(01/12/2026: código pronto — `api/cron/sync-banks`, todo dia 06:00 (Brasília). Pega primeiro os bancos mais desatualizados e para aos ~45 s; o resto fica para a próxima execução. Na Vercel Hobby o cron roda 1x/dia; com muitos usuários, no Pro dá para rodar de hora em hora. **Falta:** aplicar a migration 021, criar `CRON_SECRET` na Vercel e testar com o MeuPluggy.)_
  _(01/12/2026, tarde — trial da Pluggy expirado, testado com Pluggy simulada e banco local: corrigido bug em que o sync diário pulava os bancos que a própria Pluggy tinha acabado de atualizar (os dados novos nunca seriam puxados). Se a Pluggy recusar as chaves (ex.: trial/conta expirada), o sync para no início sem marcar nenhum banco como "removido".)_
  _(01/12/2026, noite — ✅ migration 021 aplicada em produção (colunas, índices, tabela de webhooks com RLS; nenhum dado apagado). ✅ Chaves novas da Pluggy aceitas. ✅ Rota testada contra produção: sem segredo → 401; com segredo → 200 em ~2,5 s. Resultado: os 5 bancos salvos (Nubank ×2, Nubank Empresas, Caixa, Inter) responderam `ITEM_NOT_FOUND` — foram criados com as chaves antigas do trial e não existem na conta nova. O sync marcou os 5 como "precisa reconectar", sem mexer em contas (9) nem transações (251). **Falta:** reconectar os bancos pelo MeuPluggy no app (botão Reconectar) e rodar o sync de novo para ver dados novos chegando; criar `CRON_SECRET` na Vercel.)_
- [ ] Receber webhooks da Pluggy (item atualizado, erro de login, consentimento expirado) e avisar o usuário para reconectar o banco.
  _(01/12/2026: código pronto — `api/pluggy/webhook` com cabeçalho secreto (`PLUGGY_WEBHOOK_SECRET`), o status é sempre conferido na API da Pluggy, eventos repetidos são ignorados. Faixa vermelha no topo do app quando um banco precisa reconectar. **Falta:** cadastrar os webhooks com `node scripts/pluggy-webhooks.mjs register https://<domínio>/api/pluggy/webhook` e testar.)_
  _(01/12/2026, tarde — testado com Pluggy simulada: segredo errado → 401; aviso repetido ignorado; senha errada e consentimento vencido → "precisa reconectar"; banco fora do ar → não pede reconexão; chaves recusadas → 500 sem mexer nos bancos (a Pluggy reenvia depois).)_
- [ ] Mostrar na tela, por banco: data da última sincronização e status (ok / precisa reconectar).
  _(01/12/2026: card "Bancos e extratos" na página Contas, com botão Reconectar; bolinha de status no Dashboard. Falta testar com dados reais.)_
- [ ] Reserva: importação de extrato OFX/CSV (para quem não quer ou não consegue conectar o banco).
  _(01/12/2026: código pronto — prévia antes de importar, reimportar não duplica, OFX reconhece a conta automaticamente. Contas importadas não contam no limite de bancos do plano. Leitores testados com 10 casos (Nubank, Inter, Itaú, OFX 1.x e 2.x). Falta testar no app depois da migration 021.)_
  _(01/12/2026, tarde — rota testada de ponta a ponta num banco local (42 verificações): OFX do BB em Latin-1, OFX de cartão Nubank, CSV de conta e fatura Nubank, Itaú e Inter; reimportar e período sobreposto não duplicam; um usuário não importa nem apaga conta de outro; apagar conta importada apaga as transações. Corrigido: aspas no meio da descrição (CSV do Inter) sumiam. ~~Falta: aplicar a migration 021 no banco de produção~~ ✅ aplicada em 01/12/2026. **Falta:** importar um extrato real pelo app.)_

## Fase 4 — LGPD e confiança

- [ ] Páginas de Termos de Uso e Política de Privacidade (texto a ser revisado por advogado). **[DECISÃO DO DIOGO]**
- [ ] Aceite dos termos no cadastro, com data/hora gravada.
- [ ] "Excluir minha conta": apaga todos os dados do usuário em todas as tabelas, revoga as conexões na Pluggy e cancela a assinatura.
- [ ] "Baixar meus dados" (exportação).
- [ ] Revisar o que vai para o Gemini nos Insights: mandar o mínimo necessário, sem nome/CPF.
- [ ] Rate limit nas rotas de IA e de sync (evitar abuso e conta alta no Gemini/Pluggy).

## Fase 5 — Infraestrutura e operação

- [ ] Vercel: sair do Hobby (não permite uso comercial) para o Pro. **[DECISÃO DO DIOGO — custo]**
- [ ] Supabase: plano pago (backups diários, sem pausa por inatividade). **[DECISÃO DO DIOGO — custo]**
- [ ] Domínio próprio (ex.: app.prycci.com.br) e e-mails do Supabase Auth com remetente próprio.
- [ ] Monitoramento de erros (ex.: Sentry) e alertas quando o sync ou o webhook falharem.
- [ ] E-mails transacionais: boas-vindas, pagamento aprovado, falha no pagamento, banco desconectado.

## Fase 6 — Painel do dono (métricas do negócio)

- [ ] Página `/admin` (só `role = owner`): número de usuários, assinantes por plano, MRR, cancelamentos do mês, bancos conectados, custo estimado de Pluggy e Gemini.

---

## Decisões pendentes do Diogo (resumo)

1. ~~Plataforma de pagamento (Fase 2)~~ → Mercado Pago (decidido em 30/11/2026)
2. ~~Preços finais de Pro e Business (Fase 2)~~ → R$ 97 / R$ 197 (decidido em 30/11/2026)
3. Plano comercial de Open Finance — Pluggy ou outra (Fase 3)
4. Advogado para Termos e Política de Privacidade (Fase 4)
5. Upgrade de Vercel e Supabase (Fase 5)
6. Enquadramento da empresa (CNPJ/regime tributário) para vender software — falar com o contador
