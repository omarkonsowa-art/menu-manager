import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, type ImportJob } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Notice, useAction } from "../ui";

const SEVERITY = { error: "Must fix", warning: "Check", info: "Note" } as const;

/** Upload a menu spreadsheet, review what the importer found, then accept it into the catalog draft. */
export function Import() {
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [accepted, setAccepted] = useState<{ created: number; updated: number; unchanged: number; priceChanges: unknown[] } | null>(null);
  const { busy, error, run } = useAction();

  const upload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    const form = new FormData();
    form.set("file", file);
    setAccepted(null);
    const j = await run(() => api<ImportJob>("POST", `/brands/${brandId}/imports`, form));
    if (j) setJob(j);
  };

  const accept = async () => {
    if (!job) return;
    const r = await run(() => api<NonNullable<typeof accepted>>("POST", `/imports/${job.id}/accept`));
    if (r) {
      setAccepted(r);
      setJob(null);
    }
  };

  const issues = job?.preview.issues ?? [];
  const errors = issues.filter((i) => i.severity === "error");
  const firstBranch = branches.find((b) => b.brandId === brandId);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Import a menu</h1>
          <p className="muted">
            Upload an Excel sheet for {brand?.nameEn}. Nothing changes until you review it and accept. Importing again updates dishes in place, and branch prices are kept.
          </p>
        </div>
      </div>
      <form className="card stack" onSubmit={upload}>
        <label>
          Spreadsheet (.xlsx)
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <small className="muted">Expected columns: Category English/Arabic, Plate English/Arabic Name, English/Arabic Description, Price, then Addition name/Arabic/price groups.</small>
        <Notice kind="error">{error}</Notice>
        <button className="primary" disabled={!file || busy}>
          {busy && !job ? "Reading…" : "Check the file"}
        </button>
      </form>

      {accepted && (
        <Notice kind="success">
          Imported: {accepted.created} new dishes, {accepted.updated} updated, {accepted.unchanged} unchanged
          {accepted.priceChanges.length ? `, ${accepted.priceChanges.length} master price changes` : ""}. Changes are in the draft.{" "}
          {firstBranch && <Link to={`/branches/${firstBranch.id}/publish`}>Preview and publish</Link>}
        </Notice>
      )}

      {job && (
        <section className="card">
          <h2>What the file contains</h2>
          <div className="stats">
            <div>
              <strong>{job.preview.stats.products}</strong> dishes
            </div>
            <div>
              <strong>{job.preview.stats.categories}</strong> categories
            </div>
            <div>
              <strong>{job.preview.stats.placements}</strong> placements
            </div>
            <div>
              <strong>{job.preview.stats.options}</strong> options
            </div>
            <div>
              <strong>{job.preview.stats.rows}</strong> rows read
            </div>
          </div>
          <h3>Things to review ({issues.length})</h3>
          {issues.length === 0 ? (
            <p className="muted">No problems found.</p>
          ) : (
            <ul className="issues">
              {issues.map((i, n) => (
                <li key={n} className={`issue ${i.severity}`}>
                  <span className="pill">{SEVERITY[i.severity]}</span> {i.message}
                  {i.rows.length > 0 && <small className="muted"> Rows {i.rows.slice(0, 8).join(", ")}{i.rows.length > 8 ? "…" : ""}</small>}
                </li>
              ))}
            </ul>
          )}
          {errors.length > 0 && <Notice kind="warning">{errors.length} items must be fixed in the sheet, or they'll be imported without a price.</Notice>}
          <div className="row-end">
            <button className="ghost" onClick={() => setJob(null)}>
              Discard
            </button>
            {can("catalog.edit") && can("price.edit") ? (
              <button className="primary" disabled={busy} onClick={() => void accept()}>
                {busy ? "Importing…" : "Accept into the draft"}
              </button>
            ) : (
              <span className="muted">Someone who can edit the catalog and master prices must accept this import.</span>
            )}
          </div>
        </section>
      )}
    </>
  );
}
