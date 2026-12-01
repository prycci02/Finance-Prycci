import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireAuth } from "@/lib/api-auth";
import { parseAmount, parseStatement, type ParsedTransaction } from "@/lib/import/statement";
import { refreshUserAggregates } from "@/lib/pluggy/sync";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Importação de extrato OFX/CSV — para quem não quer ou não consegue conectar o banco.
// A conta importada vira uma "conexão manual" (pluggy_items.source = 'manual') e aparece
// em todas as telas como as contas do Open Finance. Não conta no limite de bancos do plano.
//
// POST multipart: file, mode=preview|import, target=<id da conta manual>|new,
//                 accountName, institutionName, invertSigns=1|0, balance (opcional)

const MAX_FILE_BYTES = 2 * 1024 * 1024;

interface ManualAccount { id: string; item_db_id: string; name: string; institution_name: string; pluggy_account_id: string }

async function findManualAccount(userId: string, accountId: string): Promise<ManualAccount | null> {
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return null;
  const [row] = await sql<ManualAccount[]>`
    SELECT a.id, a.item_id AS item_db_id, a.name, pi.institution_name, a.pluggy_account_id
    FROM accounts a JOIN pluggy_items pi ON pi.id = a.item_id
    WHERE a.id = ${accountId}::uuid AND a.user_id = ${userId} AND pi.user_id = ${userId} AND pi.source = 'manual'`;
  return row ?? null;
}

// OFX traz banco + número da conta: reimportações caem sempre na mesma conta
function ofxAccountKey(userId: string, bankId: string | null, acctId: string | null) {
  if (!acctId) return null;
  return `manual:${userId}:ofx:${bankId || "x"}:${acctId}`;
}

function txId(accountId: string, t: ParsedTransaction) {
  return `manual:${accountId}:${t.externalId}`;
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!form || !file || typeof file === "string") {
      return NextResponse.json({ error: "Envie o arquivo do extrato (.ofx ou .csv)." }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: "Arquivo grande demais (máx. 2 MB). Exporte um período menor." }, { status: 400 });
    }

    const mode = form.get("mode") === "import" ? "import" : "preview";
    const invertRaw = form.get("invertSigns");
    const invertSigns = invertRaw === "1" ? true : invertRaw === "0" ? false : undefined;
    const target = String(form.get("target") || "new");

    let parsed;
    try {
      parsed = parseStatement(file.name, Buffer.from(await file.arrayBuffer()), { invertSigns });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "Não foi possível ler o arquivo." }, { status: 400 });
    }

    // Conta de destino: escolhida pelo usuário, ou a mesma conta de um OFX importado antes
    const ofxKey = parsed.format === "ofx" ? ofxAccountKey(userId, parsed.bankId, parsed.accountId) : null;
    let account: ManualAccount | null = null;
    if (target !== "new") {
      account = await findManualAccount(userId, target);
      if (!account) return NextResponse.json({ error: "Conta de destino não encontrada." }, { status: 404 });
    } else if (ofxKey) {
      const [row] = await sql<{ id: string }[]>`SELECT id FROM accounts WHERE pluggy_account_id = ${ofxKey} AND user_id = ${userId}`;
      if (row) account = await findManualAccount(userId, row.id);
    }

    const txs = parsed.transactions;
    const dates = txs.map((t) => t.date).sort();
    let alreadyImported = 0;
    if (account) {
      const ids = txs.map((t) => txId(account!.id, t));
      const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM transactions WHERE pluggy_transaction_id = ANY(${ids}) AND user_id = ${userId}`;
      alreadyImported = n;
    }

    if (mode === "preview") {
      const round = (v: number) => Math.round(v * 100) / 100;
      return NextResponse.json({
        format: parsed.format,
        accountType: parsed.accountType,
        institution: parsed.institution,
        accountNumberEnd: parsed.accountId ? parsed.accountId.slice(-4) : null,
        count: txs.length,
        alreadyImported,
        period: { from: dates[0], to: dates[dates.length - 1] },
        totalIn: round(txs.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0)),
        totalOut: round(txs.filter((t) => t.amount < 0).reduce((s, t) => s - t.amount, 0)),
        balance: parsed.balance,
        suggestInvert: parsed.suggestInvert,
        invertApplied: invertSigns ?? parsed.suggestInvert,
        sample: [...txs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8),
        warnings: parsed.warnings,
        matchedAccount: account ? { id: account.id, name: account.name, institution: account.institution_name } : null,
      });
    }

    // --- Importar ---
    const balanceInput = String(form.get("balance") || "").trim();
    const balance = balanceInput ? parseAmount(balanceInput, ";") : parsed.balance;
    if (balanceInput && balance === null) {
      return NextResponse.json({ error: "Saldo atual inválido. Use, por exemplo, 1.234,56." }, { status: 400 });
    }

    if (!account) {
      const accountName = String(form.get("accountName") || "").trim().slice(0, 80) ||
        (parsed.accountType === "CREDIT_CARD" ? "Cartão (importado)" : "Conta (importada)");
      const institution = String(form.get("institutionName") || "").trim().slice(0, 80) || parsed.institution || "Extrato importado";
      const [item] = await sql<{ id: string }[]>`
        INSERT INTO pluggy_items (item_id, institution_name, status, user_id, source, last_synced_at)
        VALUES (${"manual:" + crypto.randomUUID()}, ${institution}, 'MANUAL', ${userId}, 'manual', now())
        RETURNING id`;
      const [acc] = await sql<{ id: string }[]>`
        INSERT INTO accounts (item_id, pluggy_account_id, name, type, balance, credit_limit, currency, user_id, updated_at)
        VALUES (${item.id}::uuid, ${ofxKey ?? `manual:${userId}:${crypto.randomUUID()}`}, ${accountName},
                ${parsed.accountType}, ${balance ?? 0}, 0, 'BRL', ${userId}, now())
        RETURNING id`;
      account = { id: acc.id, item_db_id: item.id, name: accountName, institution_name: institution, pluggy_account_id: "" };
    }

    let inserted = 0;
    for (let i = 0; i < txs.length; i += 500) {
      const rows = txs.slice(i, i + 500).map((t) => ({
        account_id: account!.id,
        pluggy_transaction_id: txId(account!.id, t),
        description: t.description,
        amount: t.amount,
        date: t.date,
        category: null,
        type: t.amount < 0 ? "DEBIT" : "CREDIT",
        user_id: userId,
      }));
      const res = await sql`
        INSERT INTO transactions ${sql(rows, "account_id", "pluggy_transaction_id", "description", "amount", "date", "category", "type", "user_id")}
        ON CONFLICT (pluggy_transaction_id) DO NOTHING
        RETURNING id`;
      inserted += res.length;
    }

    if (balance !== null && balance !== undefined) {
      await sql`UPDATE accounts SET balance = ${balance}, updated_at = now() WHERE id = ${account.id}::uuid`;
    } else {
      await sql`UPDATE accounts SET updated_at = now() WHERE id = ${account.id}::uuid`;
    }
    await sql`UPDATE pluggy_items SET last_synced_at = now() WHERE id = ${account.item_db_id}::uuid`;
    await refreshUserAggregates(userId);

    return NextResponse.json({
      ok: true,
      accountId: account.id,
      accountName: account.name,
      inserted,
      skipped: txs.length - inserted,
      message: inserted > 0
        ? `${inserted} transação(ões) importada(s)${txs.length - inserted > 0 ? `; ${txs.length - inserted} já existiam` : ""}.`
        : "Nada novo: todas as transações deste arquivo já tinham sido importadas.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao importar";
    console.error("[import statement]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Remove uma conta importada (e todas as transações dela). Só contas manuais.
export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const accountId = new URL(request.url).searchParams.get("accountId") || "";
    const account = await findManualAccount(userId, accountId);
    if (!account) return NextResponse.json({ error: "Conta importada não encontrada." }, { status: 404 });

    // accounts e transactions são apagadas em cascata
    await sql`DELETE FROM pluggy_items WHERE id = ${account.item_db_id}::uuid AND user_id = ${userId} AND source = 'manual'`;
    await refreshUserAggregates(userId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao remover";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
