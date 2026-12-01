import crypto from "crypto";

// Leitura de extratos bancários (OFX e CSV) exportados pelo internet banking.
// Sem dependências externas; feito para os formatos comuns de bancos brasileiros.

export interface ParsedTransaction {
  date: string;          // AAAA-MM-DD
  amount: number;        // negativo = saída/gasto, positivo = entrada
  description: string;
  externalId: string;    // id estável para não duplicar ao importar de novo
}

export interface ParsedStatement {
  format: "ofx" | "csv";
  accountType: "CHECKING_ACCOUNT" | "CREDIT_CARD";
  bankId: string | null;      // código do banco no OFX (ex.: 260 = Nubank)
  accountId: string | null;   // número da conta/cartão no OFX
  institution: string | null; // nome da instituição no OFX (<ORG>)
  balance: number | null;     // saldo final informado no arquivo
  transactions: ParsedTransaction[];
  warnings: string[];
}

export const MAX_TRANSACTIONS = 5000;

// --- Texto -------------------------------------------------------------------

// Bancos brasileiros ainda exportam muito em Windows-1252/ISO-8859-1.
export function decodeStatement(buf: Buffer): string {
  const head = buf.subarray(0, 600).toString("latin1");
  if (/CHARSET:\s*(1252|ISO-?8859)/i.test(head) || /encoding="(windows-1252|iso-8859-1)"/i.test(head)) {
    return buf.toString("latin1");
  }
  const utf8 = buf.toString("utf8");
  // Bytes inválidos em UTF-8 viram "�": nesse caso o arquivo é Latin-1
  return utf8.includes("�") ? buf.toString("latin1") : utf8.replace(/^﻿/, "");
}

export function detectFormat(fileName: string, text: string): "ofx" | "csv" | null {
  const head = text.slice(0, 2000);
  if (/OFXHEADER|<OFX>/i.test(head) || /\.(ofx|qfx)$/i.test(fileName)) return "ofx";
  if (/\.(csv|txt)$/i.test(fileName) || /[;,\t]/.test(head.split(/\r?\n/)[0] || "")) return "csv";
  return null;
}

function cleanText(s: string): string {
  return s
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function hashId(parts: string[]): string {
  return crypto.createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 24);
}

// --- Números e datas --------------------------------------------------------

// "1.234,56" | "-1,234.56" | "R$ -12,50" | "(12,50)" | "12.5" → número
export function parseAmount(raw: string, csvDelimiter?: string): number | null {
  let s = raw.trim().replace(/R\$|\s| /g, "");
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.endsWith("-")) { negative = true; s = s.slice(0, -1); }
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); }
  else if (s.startsWith("+")) s = s.slice(1);
  if (/[DC]$/i.test(s)) { if (/D$/i.test(s)) negative = !negative; s = s.slice(0, -1); } // "12,50 D"

  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) && csvDelimiter !== ";" ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  } else if (lastDot >= 0 && csvDelimiter === ";" && /^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ""); // "1.234" em CSV brasileiro = mil duzentos e trinta e quatro
  }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  if (!isFinite(n)) return null;
  return Math.round((negative ? -n : n) * 100) / 100;
}

function validDate(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// "31/12/2026" | "31/12/26" | "2026-12-31" | "31-12-2026" | "20261231..." → "2026-12-31"
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return validDate(y, +m[2], +m[1]); }
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  return null;
}

// --- OFX ----------------------------------------------------------------------

// Funciona com OFX 1.x (SGML, sem fechar as tags simples) e 2.x (XML).
function ofxTag(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, "i"));
  return m ? cleanText(m[1]) || null : null;
}

export function parseOFX(text: string): ParsedStatement {
  const warnings: string[] = [];
  const isCard = /<CCSTMTRS>|<CREDITCARDMSGSRSV1>/i.test(text);
  const acctBlock = (text.match(/<(BANKACCTFROM|CCACCTFROM)>([\s\S]*?)<\/\1>/i) || [])[2] || text;
  const ledger = (text.match(/<LEDGERBAL>([\s\S]*?)<\/LEDGERBAL>/i) || [])[1] || "";
  const balRaw = ledger ? ofxTag(ledger, "BALAMT") : null;

  const transactions: ParsedTransaction[] = [];
  const seen = new Map<string, number>();
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi) || [];
  for (const b of blocks) {
    const date = parseDate(ofxTag(b, "DTPOSTED") || "");
    const amount = parseAmount(ofxTag(b, "TRNAMT") || "");
    if (!date || amount === null) { warnings.push("Uma linha do OFX foi ignorada (data ou valor ilegível)."); continue; }
    const name = ofxTag(b, "NAME"), memo = ofxTag(b, "MEMO");
    const description = (memo && name && !memo.toLowerCase().includes(name.toLowerCase()) ? `${name} - ${memo}` : memo || name || "Lançamento").slice(0, 300);
    let fitid = ofxTag(b, "FITID");
    if (!fitid) fitid = "h" + hashId([date, amount.toFixed(2), description]);
    // Alguns bancos repetem o FITID; deixa único dentro do arquivo
    const n = (seen.get(fitid) ?? 0) + 1;
    seen.set(fitid, n);
    transactions.push({ date, amount, description, externalId: n > 1 ? `${fitid}#${n}` : fitid });
  }

  return {
    format: "ofx",
    accountType: isCard ? "CREDIT_CARD" : "CHECKING_ACCOUNT",
    bankId: ofxTag(acctBlock, "BANKID"),
    accountId: ofxTag(acctBlock, "ACCTID"),
    institution: ofxTag(text, "ORG"),
    balance: balRaw ? parseAmount(balRaw) : null,
    transactions,
    warnings: dedupeWarnings(warnings),
  };
}

// --- CSV ----------------------------------------------------------------------

function norm(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"' && cur.trim() === "") { quoted = true; cur = ""; } // aspas só abrem no início do campo
    else if (c === delim) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

const DATE_COLS = ["data", "date", "data lancamento", "data do lancamento", "data movimento", "data da transacao", "dt lancamento", "data mov"];
const DESC_COLS = ["descricao", "historico", "lancamento", "title", "titulo", "memo", "estabelecimento", "detalhes", "description", "nome", "descricao do lancamento"];
const AMOUNT_COLS = ["valor", "amount", "valor r", "quantia", "valor rs", "valor do lancamento", "montante"];
const CREDIT_COLS = ["credito", "entrada", "entradas", "creditos", "valor credito"];
const DEBIT_COLS = ["debito", "saida", "saidas", "debitos", "valor debito"];
const ID_COLS = ["identificador", "id", "codigo", "documento", "n documento"];
const BALANCE_COLS = ["saldo", "saldo r", "balance"];

function findCol(headers: string[], names: string[]): number {
  const exact = headers.findIndex((h) => names.includes(h));
  if (exact >= 0) return exact;
  return headers.findIndex((h) => names.some((n) => h.startsWith(n + " ") || h === n));
}

export function parseCSV(text: string, opts: { invertSigns?: boolean } = {}): ParsedStatement & { suggestInvert: boolean } {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) throw new Error("Arquivo vazio.");

  // Acha a linha de cabeçalho (alguns bancos colocam informações da conta antes)
  let headerIdx = -1, delim = ";", headers: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 20) && headerIdx < 0; i++) {
    for (const d of [";", ",", "\t"]) {
      const h = splitCsvLine(lines[i], d).map(norm);
      if (h.length < 2) continue;
      const hasDate = findCol(h, DATE_COLS) >= 0;
      const hasAmount = findCol(h, AMOUNT_COLS) >= 0 || (findCol(h, CREDIT_COLS) >= 0 && findCol(h, DEBIT_COLS) >= 0);
      if (hasDate && hasAmount) { headerIdx = i; delim = d; headers = h; break; }
    }
  }
  if (headerIdx < 0) {
    throw new Error("Não encontrei as colunas de data e valor no CSV. O arquivo precisa ter um cabeçalho como \"Data;Descrição;Valor\".");
  }

  const cDate = findCol(headers, DATE_COLS);
  const cDesc = findCol(headers, DESC_COLS);
  const cAmount = findCol(headers, AMOUNT_COLS);
  const cCredit = findCol(headers, CREDIT_COLS);
  const cDebit = findCol(headers, DEBIT_COLS);
  const cId = findCol(headers, ID_COLS);
  const cBal = findCol(headers, BALANCE_COLS);

  // Fatura de cartão do Nubank (date,title,amount): gasto vem positivo
  const suggestInvert = headers.join(",") === "date,title,amount";
  const invert = opts.invertSigns ?? suggestInvert;

  const transactions: ParsedTransaction[] = [];
  const occurrences = new Map<string, number>();
  let lastBalance: number | null = null, skipped = 0;

  for (const line of lines.slice(headerIdx + 1)) {
    const cols = splitCsvLine(line, delim);
    const date = parseDate(cols[cDate] || "");
    let amount: number | null = null;
    if (cAmount >= 0) amount = parseAmount(cols[cAmount] || "", delim);
    if (amount === null && cCredit >= 0 && cDebit >= 0) {
      const cr = parseAmount(cols[cCredit] || "", delim) ?? 0;
      const db = parseAmount(cols[cDebit] || "", delim) ?? 0;
      amount = cr !== 0 || db !== 0 ? Math.abs(cr) - Math.abs(db) : null;
    }
    if (!date || amount === null) { skipped++; continue; }
    if (invert) amount = -amount;
    if (amount === 0) continue;
    const description = cleanText((cDesc >= 0 ? cols[cDesc] : "") || "Lançamento").slice(0, 300);
    if (/^saldo( anterior| do dia| final)?$/i.test(norm(description))) continue; // linhas de saldo não são transações
    if (cBal >= 0) { const b = parseAmount(cols[cBal] || "", delim); if (b !== null) lastBalance = b; }

    const bankId = cId >= 0 ? (cols[cId] || "").trim() : "";
    // Linhas idênticas no mesmo dia (ex.: dois cafés iguais) ganham número de ocorrência
    const key = bankId || [date, amount.toFixed(2), norm(description)].join("|");
    const n = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, n);
    transactions.push({ date, amount, description, externalId: (bankId ? bankId : "h" + hashId([key])) + (n > 1 ? `#${n}` : "") });
  }

  if (skipped > 0) warnings.push(`${skipped} linha(s) sem data ou valor válidos foram ignoradas.`);

  return {
    format: "csv", accountType: "CHECKING_ACCOUNT", bankId: null, accountId: null, institution: null,
    balance: lastBalance, transactions, warnings, suggestInvert,
  };
}

function dedupeWarnings(w: string[]): string[] {
  const counts = new Map<string, number>();
  for (const x of w) counts.set(x, (counts.get(x) ?? 0) + 1);
  return Array.from(counts.entries()).map(([m, c]) => (c > 1 ? `${m} (${c}x)` : m));
}

export function parseStatement(fileName: string, buf: Buffer, opts: { invertSigns?: boolean } = {}) {
  const text = decodeStatement(buf);
  const format = detectFormat(fileName, text);
  if (!format) throw new Error("Formato não reconhecido. Envie um arquivo .ofx ou .csv exportado pelo seu banco.");
  const parsed = format === "ofx" ? { ...parseOFX(text), suggestInvert: false } : parseCSV(text, opts);
  if (format === "ofx" && opts.invertSigns) parsed.transactions.forEach((t) => { t.amount = -t.amount; });
  if (parsed.transactions.length === 0) throw new Error("Nenhuma transação encontrada no arquivo.");
  if (parsed.transactions.length > MAX_TRANSACTIONS) {
    throw new Error(`O arquivo tem ${parsed.transactions.length} transações; o limite por importação é ${MAX_TRANSACTIONS}. Exporte um período menor.`);
  }
  return parsed;
}
