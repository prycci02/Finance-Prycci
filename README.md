# Prycci Finance (FinanceOS)

App web de finanças pessoais. O usuário conecta as contas bancárias via Open Finance e vê tudo
num só lugar: saldos, cartões, dívidas, investimentos, score de crédito e um assistente com IA.

Planos: **Free**, **Pro** e **Business** (limites em `src/lib/plans.ts`).
Roteiro de lançamento: [`docs/PLANO-LANCAMENTO.md`](docs/PLANO-LANCAMENTO.md).

## Tecnologias

| Peça | Uso |
|---|---|
| Next.js 14 (App Router) + React + TypeScript | Telas e rotas de API no mesmo projeto |
| Tailwind + Radix/shadcn | Interface |
| Supabase | Login (Auth) e banco Postgres |
| Pluggy | Conexão com os bancos (Open Finance) |
| Google Gemini | IA dos Insights, chat e análise de crédito |
| Mercado Pago | Assinaturas Pro/Business (`src/lib/billing/`, rotas `api/billing/*`) |
| Vercel | Hospedagem |

## Estrutura

```
src/
├── app/
│   ├── (app)/          telas da área logada: dashboard, contas, cartoes, credito,
│   │                   dividas, investimentos, insights, perfil
│   ├── api/            back-end: uma rota por tela + pluggy/, insights/, user/
│   ├── login, cadastro, recuperar-senha, pricing   (páginas públicas)
├── components/         componentes de tela reutilizáveis
├── lib/                db.ts (Postgres), api-auth.ts (login nas APIs),
│                       plans.ts (planos), pluggy/, supabase/
└── middleware.ts       exige token válido do Supabase em todas as rotas /api
supabase/migrations/    histórico do banco (aplicar em ordem: 001, 002, ...)
```

## Segurança (resumo)

- Toda rota `/api` exige o token do usuário, **verificado no Supabase** (middleware + `requireAuth`).
- O servidor acessa o banco direto pelo `DATABASE_URL`, sempre filtrando por `user_id`.
- No banco, o RLS está ligado em todas as tabelas: pela API pública do Supabase cada usuário
  logado só **lê** os próprios dados, e a chave anon não lê nada (migration 017).

## Como rodar localmente

1. Instale o Node.js 20+.
2. Instale as dependências:
   ```bash
   npm install
   ```
3. Crie o arquivo `.env.local` (nunca vai para o git) com:
   ```
   DATABASE_URL=                     # Supabase → Connect → Transaction pooler (porta 6543)
   NEXT_PUBLIC_SUPABASE_URL=
   NEXT_PUBLIC_SUPABASE_ANON_KEY=
   SUPABASE_SERVICE_ROLE_KEY=
   PLUGGY_CLIENT_ID=
   PLUGGY_CLIENT_SECRET=
   GEMINI_API_KEY=
   MP_ACCESS_TOKEN=                  # Mercado Pago (TEST-... no modo de teste)
   MP_WEBHOOK_SECRET=                # Mercado Pago → Webhooks → assinatura secreta
   MP_TEST_PAYER_EMAIL=              # só no modo de teste: e-mail do comprador de teste
   NEXT_PUBLIC_APP_URL=              # ex.: https://finance-prycci-nine.vercel.app
   ```
   Com acesso à Vercel, `npx vercel env pull .env.local --environment=production` baixa as
   variáveis não secretas; as secretas precisam ser preenchidas à mão.
4. Rode:
   ```bash
   npm run dev
   ```
   e abra http://localhost:3000.

## Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento |
| `npm run build` | Gera a versão de produção (rode antes de cada commit) |
| `npm run lint` | Verifica o código |

## Deploy

Cada push na branch principal publica automaticamente na Vercel (projeto `finance-prycci`).
Mudanças no banco: criar um novo arquivo em `supabase/migrations/` e aplicá-lo pelo `DATABASE_URL`.
