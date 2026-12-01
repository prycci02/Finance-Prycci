"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import { formatCurrency, formatDate } from "@/lib/utils";
import { toast } from "@/hooks/use-toast";
import { AlertTriangle, FileUp } from "lucide-react";

interface Preview {
  format: "ofx" | "csv";
  accountType: "CHECKING_ACCOUNT" | "CREDIT_CARD";
  institution: string | null;
  accountNumberEnd: string | null;
  count: number;
  alreadyImported: number;
  period: { from: string; to: string };
  totalIn: number;
  totalOut: number;
  balance: number | null;
  suggestInvert: boolean;
  invertApplied: boolean;
  sample: Array<{ date: string; amount: number; description: string }>;
  warnings: string[];
  matchedAccount: { id: string; name: string; institution: string } | null;
}

const inputClass =
  "w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none";

export function ImportStatementPanel({
  manualAccounts,
  onDone,
}: {
  manualAccounts: Array<{ id: string; label: string }>;
  onDone: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [target, setTarget] = useState("new");
  const [accountName, setAccountName] = useState("");
  const [institutionName, setInstitutionName] = useState("");
  const [balance, setBalance] = useState("");
  const [invert, setInvert] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function buildForm(mode: "preview" | "import", f: File, t: string, inv: boolean | null) {
    const fd = new FormData();
    fd.set("file", f);
    fd.set("mode", mode);
    fd.set("target", t);
    if (inv !== null) fd.set("invertSigns", inv ? "1" : "0");
    if (mode === "import") {
      fd.set("accountName", accountName);
      fd.set("institutionName", institutionName);
      fd.set("balance", balance);
    }
    return fd;
  }

  async function loadPreview(f: File, t: string, inv: boolean | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/import/statement", { method: "POST", body: buildForm("preview", f, t, inv) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const p = json as Preview;
      setPreview(p);
      if (inv === null) setInvert(p.invertApplied);
      if (p.matchedAccount && t === "new") setTarget(p.matchedAccount.id);
      if (!institutionName && p.institution) setInstitutionName(p.institution);
      if (!accountName) {
        setAccountName(p.accountType === "CREDIT_CARD" ? "Cartão" : "Conta corrente");
      }
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : "Não foi possível ler o arquivo.");
    } finally {
      setBusy(false);
    }
  }

  async function handleImport() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/import/statement", { method: "POST", body: buildForm("import", file, target, invert) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      toast({ title: "Extrato importado", description: json.message });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao importar.");
    } finally {
      setBusy(false);
    }
  }

  const newCount = preview ? preview.count - preview.alreadyImported : 0;

  return (
    <div className="space-y-4 rounded-lg border border-slate-800 bg-slate-950/50 p-4">
      <div>
        <p className="text-sm font-medium text-white">Importar extrato do banco</p>
        <p className="text-xs text-slate-400">
          No internet banking, exporte o extrato em <strong>OFX</strong> (o mais completo) ou <strong>CSV</strong> e envie aqui.
          Importar o mesmo período de novo não duplica nada.
        </p>
      </div>

      <label className="flex cursor-pointer items-center gap-3 rounded-md border border-dashed border-slate-700 px-4 py-3 text-sm text-slate-300 hover:border-emerald-500">
        <FileUp className="h-4 w-4 text-emerald-400" />
        <span className="truncate">{file ? file.name : "Escolher arquivo .ofx ou .csv (até 2 MB)"}</span>
        <input
          type="file"
          accept=".ofx,.qfx,.csv,.txt,text/csv,application/x-ofx"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] || null;
            setFile(f);
            setPreview(null);
            setInvert(null);
            setTarget("new");
            if (f) loadPreview(f, "new", null);
          }}
        />
      </label>

      {busy && !preview && <p className="text-xs text-slate-400">Lendo arquivo...</p>}
      {error && (
        <p className="flex items-start gap-2 text-sm text-red-400">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
        </p>
      )}

      {preview && file && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-500">Período</p>
              <p className="text-white">{formatDate(preview.period.from)} – {formatDate(preview.period.to)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Transações</p>
              <p className="text-white">
                {preview.count}
                {preview.alreadyImported > 0 && <span className="text-slate-500"> ({preview.alreadyImported} já importadas)</span>}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Entradas</p>
              <p className="text-emerald-400">{formatCurrency(preview.totalIn)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Saídas</p>
              <p className="text-red-400">{formatCurrency(preview.totalOut)}</p>
            </div>
          </div>

          {preview.warnings.length > 0 && (
            <ul className="space-y-1 text-xs text-amber-400">
              {preview.warnings.map((w) => <li key={w}>• {w}</li>)}
            </ul>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <tbody>
                {preview.sample.map((t, i) => (
                  <tr key={i} className="border-b border-slate-800/60">
                    <td className="py-1.5 pr-3 text-slate-500">{formatDate(t.date)}</td>
                    <td className="max-w-[16rem] truncate py-1.5 pr-3 text-slate-300">{t.description}</td>
                    <td className={`py-1.5 text-right ${t.amount < 0 ? "text-red-400" : "text-emerald-400"}`}>
                      {t.amount < 0 ? "- " : "+ "}{formatCurrency(Math.abs(t.amount))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-[11px] text-slate-500">Mostrando as {preview.sample.length} mais recentes.</p>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={!!invert}
              onChange={(e) => { setInvert(e.target.checked); loadPreview(file, target, e.target.checked); }}
            />
            Inverter sinais (use se os gastos aparecerem como entradas — comum em fatura de cartão em CSV)
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <p className="text-xs text-slate-500">Importar para</p>
              <select
                className={inputClass}
                value={target}
                onChange={(e) => { setTarget(e.target.value); loadPreview(file, e.target.value, invert); }}
              >
                <option value="new">Nova conta</option>
                {manualAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
              {preview.matchedAccount && target === preview.matchedAccount.id && (
                <p className="text-[11px] text-slate-500">Reconhecemos esta conta de uma importação anterior.</p>
              )}
            </div>
            {target === "new" && (
              <>
                <div className="space-y-1">
                  <p className="text-xs text-slate-500">Banco</p>
                  <input className={inputClass} value={institutionName} onChange={(e) => setInstitutionName(e.target.value)} placeholder="Ex.: Itaú" />
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-slate-500">Nome da conta</p>
                  <input className={inputClass} value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="Ex.: Conta corrente" />
                </div>
              </>
            )}
            <div className="space-y-1">
              <p className="text-xs text-slate-500">
                Saldo atual {preview.balance !== null ? `(do arquivo: ${formatCurrency(preview.balance)})` : "(opcional)"}
              </p>
              <input
                className={inputClass}
                value={balance}
                onChange={(e) => setBalance(e.target.value)}
                placeholder={preview.balance !== null ? "Deixe vazio para usar o do arquivo" : "Ex.: 1.234,56"}
                inputMode="decimal"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              onClick={handleImport}
              disabled={busy}
              className="gap-2 bg-emerald-500 text-slate-950 hover:bg-emerald-400"
            >
              {busy ? "Importando..." : newCount > 0 ? `Importar ${newCount} transação(ões)` : "Importar (nada novo)"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
