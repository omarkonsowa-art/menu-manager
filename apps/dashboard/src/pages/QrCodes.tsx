import { useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { api, get, type QrCode } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { BrandQr } from "./BrandQr";
import { nm, t, tn } from "../i18n";

/**
 * Turn what staff type ("1-12, 20, Terrace 1") into table names. Ranges of numbers expand; anything
 * else is a name. Returns an error message instead when it can't be read.
 */
/** What a code is called on screen. The code every branch starts with was saved as "Tables", but it opens the whole branch. */
const codeName = (q: QrCode) => (q.table ? t("Table {table}", { table: q.table }) : !q.label || q.label === "Tables" ? t("Whole branch") : q.label);

export function parseTables(text: string): string[] | string {
  const out: string[] = [];
  for (const part of text.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean)) {
    const range = part.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (range) {
      const [a, b] = [Number(range[1]), Number(range[2])];
      if (b < a) return t("\"{part}\" goes backwards.", { part });
      if (b - a >= 300) return t("\"{part}\" is more than 300 tables.", { part });
      for (let i = a; i <= b; i++) out.push(String(i));
    } else if (part.length > 20) return t("\"{part}\" is longer than 20 characters.", { part });
    else out.push(part);
  }
  const unique = [...new Set(out)];
  if (unique.length > 300) return t("That's more than 300 tables at once.");
  return unique;
}

/**
 * The branch's printable QR codes. A code points at the branch, not at a menu version, so printed
 * cards keep working through every publish. One per table, or one for the whole branch (door,
 * flyers); a lost card can be switched off and back on.
 */
export function QrCodes() {
  const { branchId } = useParams();
  // A fresh page per branch, so picked cards, messages and late answers never carry over to another branch.
  return <BranchQrCodes key={branchId} branchId={branchId!} />;
}

function BranchQrCodes({ branchId }: { branchId: string }) {
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const ask = useConfirm();
  const manage = can("qr.manage");
  const codes = useLoad(() => get<QrCode[]>(`/branches/${branchId}/qr`), [branchId]);
  const [tables, setTables] = useState("");
  const [label, setLabel] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [editing, setEditing] = useState<QrCode | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  const parsed = tables.trim() ? parseTables(tables) : [];

  const addTables = async (e: FormEvent) => {
    e.preventDefault();
    if (typeof parsed === "string") return setError(parsed);
    const r = await run(() => api<{ created: QrCode[]; kept: QrCode[] }>("POST", `/branches/${branchId}/qr`, { tables: parsed }));
    if (r) {
      setDone(
        tn(r.created.length, "{n} new table code.", "{n} new table codes.") +
          (r.kept.length ? ` ${tn(r.kept.length, "{n} table already had its code, kept as printed.", "{n} tables already had their code, kept as printed.")}` : ""),
      );
      setTables("");
      setPicked(r.created.map((q) => q.token));
      await codes.reload();
    }
  };
  const addBranchCode = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api<{ created: QrCode[] }>("POST", `/branches/${branchId}/qr`, { label: label.trim() || undefined }));
    if (r) {
      setDone(t("New code \"{name}\" for the whole branch.", { name: r.created[0]?.label ?? "" }));
      setLabel("");
      await codes.reload();
    }
  };
  const setActive = async (q: QrCode, active: boolean) => {
    if (!active && !(await ask({ title: t("Switch off \"{name}\"?", { name: codeName(q) }), body: t("Scanning that printed card will stop opening the menu until you switch it back on."), confirmLabel: t("Switch off"), danger: true }))) return;
    if (await run(() => api("PATCH", `/qr/${q.token}`, { active }))) {
      setDone(active ? t("Switched back on. The printed card opens the menu again.") : t("Switched off. Print a new card for that table if it's needed."));
      await codes.reload();
    }
  };

  const active = codes.data?.filter((q) => q.active) ?? [];
  // Switched-off cards can't be printed, so they never count as picked.
  const printable = picked.filter((tok) => active.some((q) => q.token === tok));
  const sheet = (tokens: string[]) => `/api/branches/${branchId}/qr/sheet.pdf${tokens.length ? `?tokens=${tokens.join(",")}` : ""}`;
  const toggle = (tok: string) => setPicked((p) => (p.includes(tok) ? p.filter((x) => x !== tok) : [...p, tok]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("QR Codes & Links")}</h1>
          <p className="muted">{t("{branch}: printed codes always open the latest published menu, so they never need reprinting after a change.", { branch: nm(branch) })}</p>
        </div>
        {active.length > 0 && (
          <a className="button primary" href={sheet(printable)} target="_blank" rel="noreferrer">
            {printable.length ? tn(printable.length, "Print {n} table card (PDF)", "Print {n} table cards (PDF)") : t("Print all table cards (PDF)")}
          </a>
        )}
      </div>
      <Notice kind="success">{done}</Notice>
      <Notice kind="error">{error || codes.error}</Notice>
      {manage && (
        <div className="grid-2">
          <form className="card stack" onSubmit={addTables}>
            <h2>{t("Codes for tables")}</h2>
            <label>
              {t("Tables")}
              <input value={tables} onChange={(e) => setTables(e.target.value)} placeholder={t("1-12, 20, Terrace 1")} />
              <small className="muted">
                {typeof parsed === "string" ? <span className="error">{parsed}</span> : parsed.length ? tn(parsed.length, "{n} table: {list}", "{n} tables: {list}", { list: parsed.slice(0, 8).join(t(", ")) + (parsed.length > 8 ? "…" : "") }) : t("Ranges like 1-12 and names both work. Tables that already have a code keep it.")}
              </small>
            </label>
            <div className="row-end">
              <button className="primary" disabled={busy || typeof parsed === "string" || !parsed.length}>
                {t("Add table codes")}
              </button>
            </div>
          </form>
          <form className="card stack" onSubmit={addBranchCode}>
            <h2>{t("A code for the whole branch")}</h2>
            <label>
              {t("Name")}
              <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder={t("Front door")} />
              <small className="muted">{t("For the door, the counter or flyers.")}</small>
            </label>
            <div className="row-end">
              <button disabled={busy}>{t("Add code")}</button>
            </div>
          </form>
        </div>
      )}
      {!codes.data ? (
        <Loading />
      ) : codes.data.length === 0 ? (
        <p className="muted">{t("No codes yet.")}</p>
      ) : (
        <div className="qr-grid">
          {codes.data.map((q) => (
            <div key={q.token} className={`card qr-card${q.active ? "" : " off"}`}>
              <label className="check qr-pick">
                <input type="checkbox" checked={printable.includes(q.token)} disabled={!q.active} onChange={() => toggle(q.token)} aria-label={t("Choose for printing")} />
                <strong>{codeName(q)}</strong>
                {!q.active && <span className="pill">{t("Off")}</span>}
              </label>
              <img src={`/api/qr/${q.token}/code.svg`} alt={t("QR code for {name}", { name: codeName(q) })} width={140} height={140} loading="lazy" />
              <a className="small qr-url" href={q.url} target="_blank" rel="noreferrer">
                {q.url}
              </a>
              <div className="qr-actions">
                <a href={`/api/qr/${q.token}/code.svg?caption=1`} download>
                  SVG
                </a>
                <a href={`/api/qr/${q.token}/code.png?scale=16`} download>
                  PNG
                </a>
                <a href={`/api/qr/${q.token}/code.pdf`} target="_blank" rel="noreferrer">
                  {t("PDF card")}
                </a>
                <button className="link" onClick={() => void navigator.clipboard?.writeText(q.url).then(() => setDone(t("Link copied.")))}>
                  {t("Copy link")}
                </button>
              </div>
              {manage && (
                <div className="row-end">
                  <button className="ghost" onClick={() => setEditing(q)}>
                    {t("Rename")}
                  </button>
                  {q.active ? (
                    <button className="ghost danger" disabled={busy} onClick={() => void setActive(q, false)}>
                      {t("Switch off")}
                    </button>
                  ) : (
                    <button className="ghost" disabled={busy} onClick={() => void setActive(q, true)}>
                      {t("Switch on")}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {branch && <BrandQr brandId={branch.brandId} />}
      {editing && (
        <EditCode
          code={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setDone(t("Saved. Reprint the card if the printed name should change; the code itself stays the same."));
            await codes.reload();
          }}
        />
      )}
    </>
  );
}

function EditCode({ code, onClose, onSaved }: { code: QrCode; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(code.label);
  const [table, setTable] = useState(code.table ?? "");
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("PATCH", `/qr/${code.token}`, { label: label.trim(), table: table.trim() || null }))) onSaved();
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Rename code")}>
        <h2>{t("Rename code")}</h2>
        <div className="grid-2">
          <label>
            {t("Name")}
            <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label>
            {t("Table")}
            <input value={table} maxLength={20} onChange={(e) => setTable(e.target.value)} placeholder={t("Leave empty for the whole branch")} />
          </label>
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}
