import sql from "@/lib/db";
import { createPluggyClient } from "@/lib/pluggy/client";
import { assessItem, isItemGoneError, reasonMessage } from "@/lib/pluggy/status";
import { isAlreadyUpdatingError, pluggyErrorInfo } from "@/lib/pluggy/errors";
import { isPluggyUpdating, needsDataPull, type BankSyncState } from "@/lib/pluggy/sync-state";
import { normalizeAmount, toBrazilDate, transactionsFrom } from "@/lib/pluggy/transactions";
import type { Item, Transaction as PluggyTransaction } from "pluggy-sdk";

// Sincronização de dados bancários (Pluggy → banco do app).
//
// Fluxo assíncrono (o botão "Sincronizar" não espera os bancos — limite de 60 s da Vercel):
//   1. triggerItemUpdate  → pede à Pluggy para atualizar o banco e responde na hora
//   2. checkAndPullItem   → chamada curta POR BANCO: confere o status e, quando a Pluggy
//                           terminou, puxa os dados daquele banco (api/pluggy/sync/item)
//   3. webhooks da Pluggy  → item/updated e transactions/* também puxam os dados (api/pluggy/webhook)
// syncItem continua sendo usado pelo sync diário (api/cron/sync-banks).

export type LogFn = (msg: string) => void;
type Pluggy = ReturnType<typeof createPluggyClient>;

export interface DbItem {
  id: string;
  item_id: string;
  institution_name: string;
  last_synced_at?: Date | string | null;
}

export interface ItemSyncResult {
  ok: boolean;
  itemId: string;
  institution: string;
  status: string | null;
  needsReconnect: boolean;
  reason: string | null;
  error?: string;
  bankAccounts: number;
  creditAccounts: number;
  creditCards: number;
  transactions: number;
  investments: number;
  loans: number;
  bills: number;
}

const noop: LogFn = () => {};

// MeuPluggy (uso pessoal) agrega vários bancos sob o mesmo conector: inferir o banco pelas contas
async function resolveInstitutionName(pluggy: Pluggy, itemId: string, connectorName: string, log: LogFn) {
  if (connectorName !== "MeuPluggy") return connectorName;
  const { results: accts } = await pluggy.fetchAccounts(itemId);
  const allNames = accts.map((a) => a.name?.toLowerCase() || "").join(" ");
  log(`  MeuPluggy — nomes das contas: ${allNames}`);
  let name = connectorName;
  if (allNames.includes("nubank") || allNames.includes("nu pagamento")) name = "Nubank";
  else if (allNames.includes("inter")) name = "Banco Inter";
  else if (allNames.includes("caixa") || allNames.includes("cef") || allNames.includes("sim visa")) name = "Caixa Econômica Federal";
  else if (allNames.includes("bradesco")) name = "Bradesco";
  else if (allNames.includes("itau") || allNames.includes("itaú")) name = "Itaú";
  else if (allNames.includes("santander")) name = "Santander";
  else if (allNames.includes("c6")) name = "C6 Bank";
  log(`  MeuPluggy → inferido como: ${name}`);
  return name;
}

// Só confere o status do item na Pluggy e grava (rápido; usado pelos avisos/webhooks).
export async function refreshItemStatus(pluggyItemId: string, pluggy: Pluggy = createPluggyClient()) {
  try {
    const item = await pluggy.fetchItem(pluggyItemId);
    const a = assessItem(item as Parameters<typeof assessItem>[0]);
    await sql`UPDATE pluggy_items SET status = ${a.status}, needs_reconnect = ${a.needsReconnect},
      status_reason = ${a.reason}, status_checked_at = now()
      WHERE item_id = ${pluggyItemId} AND source = 'pluggy'`;
    return a;
  } catch (err) {
    if (isItemGoneError(err)) {
      await sql`UPDATE pluggy_items SET status = 'DELETED', needs_reconnect = true,
        status_reason = 'ITEM_NOT_FOUND', status_checked_at = now()
        WHERE item_id = ${pluggyItemId} AND source = 'pluggy'`;
      return { status: "DELETED", needsReconnect: true, reason: "ITEM_NOT_FOUND", message: reasonMessage("ITEM_NOT_FOUND") };
    }
    throw err;
  }
}

export interface BankSyncResult {
  id: string;            // id em pluggy_items
  itemId: string;        // id do item na Pluggy
  institution: string;
  state: BankSyncState;
  message: string | null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Tempo esgotado (${ms / 1000}s)`)), ms)),
  ]);
}

// Passo 1: pede à Pluggy para buscar dados novos no banco. Não espera a coleta terminar.
export async function triggerItemUpdate(dbItem: DbItem, pluggy: Pluggy = createPluggyClient()): Promise<BankSyncResult> {
  const base = { id: dbItem.id, itemId: dbItem.item_id, institution: dbItem.institution_name };
  try {
    const item = await withTimeout(pluggy.updateItem(dbItem.item_id), 10_000);
    await sql`UPDATE pluggy_items SET status = ${String(item.status)}, status_checked_at = now(), last_sync_error = NULL
      WHERE id = ${dbItem.id}::uuid`;
    return { ...base, state: "syncing", message: null };
  } catch (err) {
    if (isAlreadyUpdatingError(err)) {
      // Já há uma atualização rodando para este banco: só acompanhar
      await sql`UPDATE pluggy_items SET status = 'UPDATING', status_checked_at = now() WHERE id = ${dbItem.id}::uuid`;
      return { ...base, state: "syncing", message: "Este banco já estava sincronizando." };
    }
    if (isItemGoneError(err)) {
      await sql`UPDATE pluggy_items SET status = 'DELETED', needs_reconnect = true, status_reason = 'ITEM_NOT_FOUND',
        status_checked_at = now(), last_sync_error = ${reasonMessage("ITEM_NOT_FOUND")} WHERE id = ${dbItem.id}::uuid`;
      return { ...base, state: "reconnect", message: reasonMessage("ITEM_NOT_FOUND") };
    }
    // Não deu para pedir uma coleta nova (ex.: banco limita atualizações manuais).
    // Ainda vale puxar os últimos dados que a Pluggy tem: o passo 2 faz isso.
    const info = pluggyErrorInfo(err);
    console.warn(`[sync trigger] ${dbItem.item_id}: ${info.code ?? info.status ?? ""} ${info.message}`);
    return { ...base, state: "syncing", message: "Buscando os últimos dados disponíveis deste banco." };
  }
}

// Passo 2 (chamada curta, um banco): se a Pluggy ainda está coletando → "syncing";
// se terminou e tem dados novos → puxa e grava; devolve o estado final.
export async function checkAndPullItem(
  dbItem: DbItem,
  userId: string,
  opts: { pluggy?: Pluggy; force?: boolean; log?: LogFn } = {},
): Promise<BankSyncResult> {
  const pluggy = opts.pluggy ?? createPluggyClient();
  const base = { id: dbItem.id, itemId: dbItem.item_id, institution: dbItem.institution_name };

  let item: Item;
  try {
    item = await pluggy.fetchItem(dbItem.item_id);
  } catch (err) {
    if (isItemGoneError(err)) {
      await refreshItemStatus(dbItem.item_id, pluggy).catch(() => {});
      return { ...base, state: "reconnect", message: reasonMessage("ITEM_NOT_FOUND") };
    }
    const msg = pluggyErrorInfo(err).message;
    return { ...base, state: "error", message: `Não foi possível consultar o banco: ${msg}` };
  }

  const a = assessItem(item as Parameters<typeof assessItem>[0]);
  if (isPluggyUpdating(item)) {
    await sql`UPDATE pluggy_items SET status = ${a.status}, status_checked_at = now() WHERE id = ${dbItem.id}::uuid`;
    return { ...base, state: "syncing", message: null };
  }

  if (opts.force || needsDataPull(item.lastUpdatedAt ?? null, dbItem.last_synced_at ?? null)) {
    const r = await syncItem(dbItem, userId, { pluggy, log: opts.log, item });
    await refreshUserAggregates(userId, opts.log);
    if (!r.ok) return { ...base, institution: r.institution, state: "error", message: r.error ?? "Falha ao gravar os dados." };
    return { ...base, institution: r.institution, state: r.needsReconnect ? "reconnect" : "updated", message: r.needsReconnect ? reasonMessage(r.reason) : null };
  }

  // Nada novo na Pluggy: só registra o status
  await sql`UPDATE pluggy_items SET status = ${a.status}, needs_reconnect = ${a.needsReconnect},
    status_reason = ${a.reason}, status_checked_at = now() WHERE id = ${dbItem.id}::uuid`;
  return { ...base, state: a.needsReconnect ? "reconnect" : "updated", message: a.needsReconnect ? a.message : null };
}

// Sincroniza UM banco: confere o status e, se estiver ok, puxa contas, transações etc.
export async function syncItem(dbItem: DbItem, userId: string, opts: { pluggy?: Pluggy; log?: LogFn; item?: Item } = {}): Promise<ItemSyncResult> {
  const pluggy = opts.pluggy ?? createPluggyClient();
  const log = opts.log ?? noop;
  const base: ItemSyncResult = {
    ok: false, itemId: dbItem.item_id, institution: dbItem.institution_name, status: null,
    needsReconnect: false, reason: null, bankAccounts: 0, creditAccounts: 0, creditCards: 0,
    transactions: 0, investments: 0, loans: 0, bills: 0,
  };

  try {
    log(`Sync ${dbItem.institution_name}...`);
    let item = opts.item;
    try {
      item ??= await pluggy.fetchItem(dbItem.item_id);
    } catch (err) {
      if (isItemGoneError(err)) {
        await sql`UPDATE pluggy_items SET status = 'DELETED', needs_reconnect = true, status_reason = 'ITEM_NOT_FOUND',
          status_checked_at = now(), last_sync_error = ${reasonMessage("ITEM_NOT_FOUND")} WHERE id = ${dbItem.id}::uuid`;
        return { ...base, status: "DELETED", needsReconnect: true, reason: "ITEM_NOT_FOUND", error: reasonMessage("ITEM_NOT_FOUND") ?? undefined };
      }
      throw err;
    }
    const a = assessItem(item as Parameters<typeof assessItem>[0]);
    log(`  Status: ${item.status} (${item.executionStatus}), connector: ${item.connector.name}`);

    const institutionName = await resolveInstitutionName(pluggy, dbItem.item_id, item.connector.name, log);
    await sql`UPDATE pluggy_items SET status = ${a.status}, institution_name = ${institutionName},
      needs_reconnect = ${a.needsReconnect}, status_reason = ${a.reason}, status_checked_at = now()
      WHERE id = ${dbItem.id}::uuid`;

    // Mesmo precisando reconectar, a Pluggy ainda guarda os últimos dados coletados:
    // puxamos o que houver, mas o aviso de reconexão continua ligado.
    const acct = await syncAccounts(pluggy, dbItem, institutionName, userId, log);
    const [txCount, invCount, loanCount, billCount] = await Promise.all([
      syncTransactions(pluggy, dbItem, userId, log),
      syncInvestments(pluggy, dbItem, userId, log),
      syncLoans(pluggy, dbItem, institutionName, userId, log),
      syncBills(pluggy, dbItem, institutionName, userId, log),
    ]);

    await sql`UPDATE pluggy_items SET last_synced_at = now(), last_sync_error = ${a.needsReconnect ? a.message : null}
      WHERE id = ${dbItem.id}::uuid`;

    log(`  OK: ${acct.bankAccounts}bank ${acct.creditAccounts}credit ${txCount}tx`);
    return {
      ...base, ok: true, institution: institutionName, status: a.status, needsReconnect: a.needsReconnect, reason: a.reason,
      ...acct, transactions: txCount, investments: invCount, loans: loanCount, bills: billCount,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`  ERRO ${dbItem.institution_name}: ${msg}`);
    console.error(`SYNC ITEM ERROR [${dbItem.item_id}]:`, msg);
    await sql`UPDATE pluggy_items SET last_sync_error = ${msg.slice(0, 500)} WHERE id = ${dbItem.id}::uuid`.catch(() => {});
    return { ...base, error: msg };
  }
}

// Recalcula o resumo do dashboard e a foto do mês. Chamar depois de qualquer mudança nos dados.
export async function refreshUserAggregates(userId: string, log: LogFn = noop) {
  try {
    const [balRow, crRow, invRow, bnkRow] = await Promise.all([
      sql`SELECT COALESCE(SUM(balance),0)::float AS v FROM accounts WHERE user_id = ${userId} AND type NOT IN ('CREDIT','CREDIT_CARD')`,
      sql`SELECT COALESCE(SUM(ABS(balance)),0)::float AS used, COALESCE(SUM(COALESCE(credit_limit,0)),0)::float AS lim FROM accounts WHERE user_id = ${userId} AND type IN ('CREDIT','CREDIT_CARD')`,
      sql`SELECT COALESCE(SUM(balance),0)::float AS v FROM investments WHERE user_id = ${userId}`,
      sql`SELECT COUNT(*)::int AS v FROM pluggy_items WHERE user_id = ${userId}`,
    ]);
    const tb = num(balRow[0]?.v), tcu = num(crRow[0]?.used), tcl = num(crRow[0]?.lim), ti = num(invRow[0]?.v), cb = num(bnkRow[0]?.v);
    const cacheData = { totalBalance: tb, totalCreditUsed: tcu, totalCreditLimit: tcl, totalInvested: ti, netBalance: tb + ti - tcu, connectedBanks: cb };
    await sql`INSERT INTO dashboard_cache (user_id, data, updated_at) VALUES (${userId}, ${JSON.stringify(cacheData)}::jsonb, NOW())
      ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
    log("Cache salvo OK");
  } catch (e) {
    log(`Cache ERRO: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    await saveSnapshot(userId);
    log("Snapshot mensal salvo");
  } catch (e) {
    log(`Snapshot ERRO: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// --- Partes do sync ---

async function syncAccounts(pluggy: Pluggy, dbItem: DbItem, institutionName: string, userId: string, log: LogFn) {
  let bankAccounts = 0, creditAccounts = 0, creditCards = 0;
  const { results: accounts } = await pluggy.fetchAccounts(dbItem.item_id);
  log(`  ${accounts.length} contas`);

  for (const account of accounts) {
    try {
      const isCreditAccount = account.type === "CREDIT";
      const [upserted] = await sql`
        INSERT INTO accounts (item_id, pluggy_account_id, name, type, balance, credit_limit, currency, user_id, updated_at)
        VALUES (${dbItem.id}::uuid, ${account.id}, ${account.name}, ${account.subtype || account.type},
                ${account.balance}, ${account.creditData?.creditLimit || 0}, ${account.currencyCode}, ${userId}, now())
        ON CONFLICT (pluggy_account_id) DO UPDATE SET
          name = EXCLUDED.name, type = EXCLUDED.type, balance = EXCLUDED.balance,
          credit_limit = EXCLUDED.credit_limit, currency = EXCLUDED.currency, user_id = EXCLUDED.user_id, updated_at = now()
        RETURNING id`;

      if (isCreditAccount) creditAccounts++; else bankAccounts++;

      if (isCreditAccount && upserted) {
        const cd = account.creditData;
        await sql`
          INSERT INTO credit_cards (account_id, name, last4, balance, credit_limit, available_limit, user_id, updated_at)
          VALUES (${upserted.id}::uuid, ${`${institutionName} ${cd?.brand || ""}`.trim()},
                  ${account.number?.slice(-4) || "****"}, ${Math.abs(account.balance)},
                  ${cd?.creditLimit || 0}, ${cd?.availableCreditLimit || 0}, ${userId}, now())
          ON CONFLICT (account_id) DO UPDATE SET
            name = EXCLUDED.name, last4 = EXCLUDED.last4, balance = EXCLUDED.balance,
            credit_limit = EXCLUDED.credit_limit, available_limit = EXCLUDED.available_limit,
            user_id = EXCLUDED.user_id, updated_at = now()`;
        creditCards++;
      }
    } catch (e) { log(`  Erro conta ${account.id}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return { bankAccounts, creditAccounts, creditCards };
}

async function syncTransactions(pluggy: Pluggy, dbItem: DbItem, userId: string, log: LogFn) {
  let count = 0;
  const dbAccounts = await sql<{ id: string; pluggy_account_id: string; type: string }[]>`
    SELECT id, pluggy_account_id, type FROM accounts WHERE item_id = ${dbItem.id}::uuid`;
  if (!dbAccounts.length) return 0;

  const from = transactionsFrom(dbItem.last_synced_at);
  const errors: string[] = [];

  for (const acct of dbAccounts) {
    try {
      // GET /v2/transactions (cursor). O GET /transactions antigo responde 410 ENDPOINT_DEPRECATED.
      const txs = (await pluggy.fetchAllTransactions(acct.pluggy_account_id, { dateFrom: from })) as PluggyTransaction[];
      log(`  ${txs.length} tx (${acct.type}) desde ${from}`);
      const rows = txs.map((tx) => ({
        account_id: acct.id,
        pluggy_transaction_id: tx.id,
        description: tx.description,
        amount: normalizeAmount(tx.amount, tx.type),
        date: toBrazilDate(tx.date),
        category: tx.category || null,
        type: tx.type,
        user_id: userId,
      }));
      // Grava em lotes (uma ida ao banco por lote, não uma por transação)
      for (let i = 0; i < rows.length; i += 500) {
        await sql`INSERT INTO transactions ${sql(rows.slice(i, i + 500), "account_id", "pluggy_transaction_id", "description", "amount", "date", "category", "type", "user_id")}
          ON CONFLICT (pluggy_transaction_id) DO UPDATE SET description = EXCLUDED.description, amount = EXCLUDED.amount,
            date = EXCLUDED.date, category = EXCLUDED.category, type = EXCLUDED.type, user_id = EXCLUDED.user_id`;
      }
      count += rows.length;
    } catch (e) {
      const msg = pluggyErrorInfo(e).message;
      log(`  Erro tx: ${msg}`);
      errors.push(msg);
    }
  }
  // Antes o erro era só registrado no log e o banco aparecia como "atualizado" sem nenhuma
  // transação nova. Agora a falha vira "erro" na tela (as contas já gravadas continuam).
  if (errors.length) throw new Error(`Falha ao buscar transações: ${errors[0]}`);
  return count;
}

async function syncInvestments(pluggy: Pluggy, dbItem: DbItem, userId: string, log: LogFn) {
  let count = 0;
  try {
    const { results: invs } = await pluggy.fetchInvestments(dbItem.item_id);
    log(`  ${invs.length} inv`);
    for (const inv of invs) {
      await sql`INSERT INTO investments (item_id, pluggy_investment_id, name, type, balance, quantity, value, user_id, updated_at)
        VALUES (${dbItem.id}::uuid, ${inv.id}, ${inv.name}, ${inv.type}, ${inv.balance}, ${inv.quantity || 0}, ${inv.value || 0}, ${userId}, now())
        ON CONFLICT (pluggy_investment_id) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type, balance = EXCLUDED.balance, quantity = EXCLUDED.quantity, value = EXCLUDED.value, user_id = EXCLUDED.user_id, updated_at = now()`;
      count++;
    }
  } catch (e) { log(`  Inv indisponível: ${e instanceof Error ? e.message : String(e)}`); }
  return count;
}

async function syncLoans(pluggy: Pluggy, dbItem: DbItem, institutionName: string, userId: string, log: LogFn) {
  let count = 0;
  try {
    const { results: loans } = await pluggy.fetchLoans(dbItem.item_id);
    log(`  ${loans.length} loans`);
    for (const loan of loans) {
      await sql`INSERT INTO loans (item_id, pluggy_loan_id, institution_name, name, total_amount, installment_amount, total_installments, paid_installments, outstanding_balance, interest_rate, user_id, updated_at)
        VALUES (${dbItem.id}::uuid, ${loan.id}, ${institutionName}, ${loan.productName}, ${loan.contractAmount || 0}, ${0},
                ${loan.installments?.totalNumberOfInstallments || 0}, ${loan.installments?.paidInstallments || 0},
                ${loan.payments?.contractOutstandingBalance || 0}, ${loan.CET || 0}, ${userId}, now())
        ON CONFLICT (pluggy_loan_id) DO UPDATE SET institution_name = EXCLUDED.institution_name, name = EXCLUDED.name,
          total_amount = EXCLUDED.total_amount, total_installments = EXCLUDED.total_installments,
          paid_installments = EXCLUDED.paid_installments, outstanding_balance = EXCLUDED.outstanding_balance, interest_rate = EXCLUDED.interest_rate,
          user_id = EXCLUDED.user_id, updated_at = now()`;
      count++;
    }
  } catch (e) { log(`  Loans indisponível: ${e instanceof Error ? e.message : String(e)}`); }
  return count;
}

async function syncBills(pluggy: Pluggy, dbItem: DbItem, institutionName: string, userId: string, log: LogFn) {
  let count = 0;
  try {
    // @ts-expect-error — fetchBills pode não existir em todas as versões do SDK
    if (typeof pluggy.fetchBills !== "function") { log("  Bills: método não disponível"); return 0; }
    // @ts-expect-error — fetchBills não tipado no SDK atual
    const { results: bills } = await pluggy.fetchBills(dbItem.item_id);
    log(`  ${bills.length} bills`);
    for (const bill of bills) {
      await sql`INSERT INTO bills (user_id, item_id, pluggy_bill_id, institution_name, description, amount, due_date, status, updated_at)
        VALUES (${userId}, ${dbItem.id}::uuid, ${bill.id}, ${institutionName}, ${bill.description || bill.name || "Boleto"}, ${bill.amount || 0}, ${bill.dueDate || null}, ${bill.status || "PENDING"}, now())
        ON CONFLICT (pluggy_bill_id) DO UPDATE SET description = EXCLUDED.description, amount = EXCLUDED.amount, due_date = EXCLUDED.due_date, status = EXCLUDED.status, updated_at = now()`;
      count++;
    }
  } catch (e) { log(`  Bills indisponível: ${e instanceof Error ? e.message : String(e)}`); }
  return count;
}

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

async function saveSnapshot(userId: string) {
  const month = new Date().toISOString().slice(0, 7);
  const [incRow, expRow, balRow, crRow, invRow, catRows] = await Promise.all([
    sql`SELECT COALESCE(SUM(amount), 0)::float AS v FROM transactions WHERE user_id = ${userId} AND amount > 0 AND date >= DATE_TRUNC('month', NOW())`,
    sql`SELECT COALESCE(SUM(ABS(amount)), 0)::float AS v FROM transactions WHERE user_id = ${userId} AND amount < 0 AND date >= DATE_TRUNC('month', NOW())`,
    sql`SELECT COALESCE(SUM(balance), 0)::float AS v FROM accounts WHERE user_id = ${userId} AND type NOT IN ('CREDIT','CREDIT_CARD')`,
    sql`SELECT COALESCE(SUM(ABS(balance)), 0)::float AS u, COALESCE(SUM(COALESCE(credit_limit,0)),0)::float AS l FROM accounts WHERE user_id = ${userId} AND type IN ('CREDIT','CREDIT_CARD')`,
    sql`SELECT COALESCE(SUM(i.balance), 0)::float AS v FROM investments i JOIN pluggy_items pi ON i.item_id = pi.id WHERE pi.user_id = ${userId}`,
    sql`SELECT COALESCE(category,'Outros') AS cat, SUM(ABS(amount))::float AS t FROM transactions WHERE user_id = ${userId} AND amount < 0 AND date >= DATE_TRUNC('month', NOW()) GROUP BY cat ORDER BY t DESC LIMIT 10`,
  ]);
  const rec = num(incRow[0]?.v); const gas = num(expRow[0]?.v);
  const ratio = rec > 0 ? gas / rec : 1;
  const score = ratio < 0.5 ? 9 : ratio < 0.7 ? 7 : ratio < 0.85 ? 5 : ratio <= 1 ? 3 : 1;
  const cats = Object.fromEntries(catRows.map((c) => [String(c.cat), num(c.t)]));
  await sql`INSERT INTO financial_snapshots (user_id, month, receita, gastos, saldo, credito_usado, credito_limite, investido, score_saude, gastos_por_categoria)
    VALUES (${userId}, ${month}, ${rec}, ${gas}, ${num(balRow[0]?.v)}, ${num(crRow[0]?.u)}, ${num(crRow[0]?.l)}, ${num(invRow[0]?.v)}, ${score}, ${JSON.stringify(cats)}::jsonb)
    ON CONFLICT (user_id, month) DO UPDATE SET receita=EXCLUDED.receita, gastos=EXCLUDED.gastos, saldo=EXCLUDED.saldo, credito_usado=EXCLUDED.credito_usado, credito_limite=EXCLUDED.credito_limite, investido=EXCLUDED.investido, score_saude=EXCLUDED.score_saude, gastos_por_categoria=EXCLUDED.gastos_por_categoria, created_at=NOW()`;
}
