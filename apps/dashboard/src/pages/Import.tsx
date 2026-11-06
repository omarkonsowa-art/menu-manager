import { useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { ApiError, api, get, type AiBudget, type AiEstimate, type ImportAcceptResult, type ImportIssue, type ImportJob, type ImportMode, type PosAcceptResult, type PosImportJob } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { PublishLink } from "../PublishLink";
import { Notice, useAction, useLoad } from "../ui";
import { copyPosPhotos, type PosPhoto } from "../posPhotos";
import { locale, nm, t, tn, tx } from "../i18n";
import { PosImport } from "./PosImport";
import { Select } from "../Select";
import { useConfirm } from "../Confirm";
import { ImportPlanReview } from "./ImportPlan";

const SEVERITY = { error: "Must fix", warning: "Check", info: "Note" } as const;
/** Files read without AI: Excel sheets, Deyafa POS menu exports (.xls) and Foodics products exports (.csv). */
const SHEET = /\.(xlsx?|csv)$/i;
const AI_TYPES = "application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp";

/** What the person is importing from; it picks which files the file box offers and the help shown. */
type Source = "excel" | "deyafa" | "ai" | "foodics";
const ACCEPT: Record<Source, string> = {
  excel: ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  deyafa: ".xls,application/vnd.ms-excel",
  foodics: ".csv,text/csv",
  ai: AI_TYPES,
};
/** Foodics exports a menu as several files; only the products file (it holds the prices) is required. */
const FOODICS_SLOTS = [
  { kind: "products", label: "Products", hint: "Required: it holds the prices." },
  { kind: "categories", label: "Categories", hint: "Gives the sections their names." },
  { kind: "modifiers", label: "Modifiers", hint: "The choice groups." },
  { kind: "modifierOptions", label: "Modifier options", hint: "The choices and their prices." },
  { kind: "productModifiers", label: "Product modifiers", hint: "Which choices each dish offers, and how many to pick." },
  { kind: "priceTags", label: "Price tags", hint: "Optional: the aggregators' price tags (Talabat, Breadfast…)." },
  { kind: "priceTagProducts", label: "Price tag products", hint: "Optional: each dish's price under each tag." },
  { kind: "priceTagOptions", label: "Price tag modifier options", hint: "Optional: each choice's price under each tag." },
] as const;
type FoodicsSlot = (typeof FOODICS_SLOTS)[number]["kind"];
const slotLabel = (kind: FoodicsSlot) => t(FOODICS_SLOTS.find((s) => s.kind === kind)!.label);

/** A Foodics file the server couldn't use, as it names it. */
interface FoodicsFileProblem {
  slot?: FoodicsSlot;
  fileName: string;
  missing?: string[];
  looksLike?: FoodicsSlot | null;
  sameAs?: string;
  message: string;
}

/** Why a Foodics file can't be used, naming the file and the slot it was put in. */
function fileProblem(p: FoodicsFileProblem): string {
  if (p.sameAs) return t("\"{file}\" and \"{other}\" are the same kind of Foodics export. Upload one of them.", { file: p.fileName, other: p.sameAs });
  if (p.slot && p.missing?.length) {
    const why = t("\"{file}\" isn't the {slot} export: it has no {columns} column.", { file: p.fileName, slot: slotLabel(p.slot), columns: p.missing.join(", ") });
    if (!p.looksLike || p.looksLike === p.slot) return why;
    return `${why} ${t("It looks like the {kind} export: put it under {kind}.", { kind: slotLabel(p.looksLike) })}`;
  }
  return p.message;
}

/** Why a file can't be read, in the reader's language; the server's English when the reason is new. */
function refusal(e: AiEstimate) {
  const b = e.budget;
  if (b && e.reasonCode === "job_limit") return t("Reading this file could use up to {max}, more than the {limit} limit per import. Upload fewer pages.", { max: credits(e.likelyMaxCredits), limit: credits(b.jobCredits) });
  if (b && e.reasonCode === "month_left") return t("Only {left} left this month, and this file could use up to {max}.", { left: credits(b.remainingCredits), max: credits(e.likelyMaxCredits) });
  if (b && e.reasonCode === "jobs_used") return tn(b.jobsAllowed, "This brand has used its {n} AI import for this month.", "This brand has used its {n} AI imports for this month.");
  return e.reason;
}

/** AI use is shown in credits, never money: restaurants see one stable unit whatever Claude costs. */
const credits = (n: number) => tn(n, "{count} credit", "{count} credits", { count: n.toLocaleString(locale()) });

/** Why a PDF or photo upload was refused, in words staff can act on. */
function aiError(e: unknown): string {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : String(e);
  if (e.status === 503) return t("Reading PDFs and photos isn't switched on yet. Upload the Excel sheet instead.");
  if (e.status === 402) return t("Out of AI credits for this month. {message}", { message: e.message });
  if (e.status === 502) return t("Claude couldn't read this file. Try a clearer photo or a PDF. ({message})", { message: e.message });
  return e.message;
}

/**
 * Upload a menu, review what was found, then accept it into the catalog draft. Excel sheets are
 * read directly. PDFs and photos are read by Claude, which costs money: the screen shows the price
 * first and only reads the file when the person confirms.
 */
export function Import() {
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const budget = useLoad(() => get<AiBudget>(`/brands/${brandId}/imports/ai-budget`), [brandId]);
  const [source, setSource] = useState<Source>("excel");
  // For Foodics, the products file; the other Foodics files are in foodicsFiles.
  const [file, setFile] = useState<File | null>(null);
  const [foodicsFiles, setFoodicsFiles] = useState<Partial<Record<Exclude<FoodicsSlot, "products">, File>>>({});
  // Why a Foodics file can't be used, shown under the slot it was put in.
  const [slotProblems, setSlotProblems] = useState<Partial<Record<FoodicsSlot, string>>>({});
  const [estimate, setEstimate] = useState<AiEstimate | null>(null);
  // An optional note sent to Claude with a PDF or photo, to help it read the menu.
  const [context, setContext] = useState("");
  const [job, setJob] = useState<ImportJob | null>(null);
  const [posJob, setPosJob] = useState<PosImportJob | null>(null);
  const [posDone, setPosDone] = useState<(PosAcceptResult & { provider: PosImportJob["preview"]["provider"] }) | null>(null);
  const [accepted, setAccepted] = useState<(ImportAcceptResult & { jobId: string }) | null>(null);
  // The latest sheet or PDF import that can still be undone, offered until something newer happens.
  const last = useLoad(() => get<{ last: { id: string; fileName: string; at: string; mode: ImportMode } | null }>(`/brands/${brandId}/imports/last`), [brandId]);
  const [undone, setUndone] = useState<string | null>(null);
  const ask = useConfirm();
  const { busy, error, setError, run } = useAction();
  // Foodics photos an import offered that didn't make it into their dishes (page left mid-copy, or a failed copy).
  const canPhotos = can("catalog.edit") && can("media.upload");
  const missing = useLoad(() => (canPhotos ? get<{ photos: PosPhoto[] }>(`/brands/${brandId}/pos-photos`) : Promise.resolve({ photos: [] })), [brandId, canPhotos]);
  const [photoCopy, setPhotoCopy] = useState<{ done: number; total: number; added?: number; failed?: number; reason?: string } | null>(null);
  const copyMissing = async () => {
    const photos = missing.data?.photos ?? [];
    setPhotoCopy({ done: 0, total: photos.length });
    const r = await copyPosPhotos(photos, (done) => setPhotoCopy({ done, total: photos.length }));
    setPhotoCopy({ done: photos.length, total: photos.length, ...r });
    void missing.reload();
  };
  const ai = budget.data?.enabled ? budget.data : null;
  const isSheet = !!file && SHEET.test(file.name);

  // The file being worked on, read after an estimate returns: a price is only for the file it priced.
  const current = useRef<File | null>(null);
  // Remounts the file input when the file is cleared, so it stops showing the old name and the same file can be picked again.
  const [inputKey, setInputKey] = useState(0);
  const pick = (f: File | null) => {
    current.current = f;
    setFile(f);
    setEstimate(null);
    setError(null);
    if (!f) {
      setInputKey((k) => k + 1);
      setFoodicsFiles({});
      setSlotProblems({});
    }
  };

  const send = async (estimateOnly: boolean) => {
    const form = new FormData();
    if (source === "foodics") {
      form.set("products", file!);
      for (const [slot, f] of Object.entries(foodicsFiles)) form.set(slot, f);
    } else form.set("file", file!);
    if (source === "ai" && context.trim()) form.set("context", context.trim());
    if (estimateOnly) form.set("estimate", "1");
    try {
      return await api<ImportJob | AiEstimate>("POST", `/brands/${brandId}/imports`, form);
    } catch (e) {
      const problems = e instanceof ApiError && Array.isArray(e.body.fileProblems) ? (e.body.fileProblems as FoodicsFileProblem[]) : null;
      if (problems?.length) {
        const bySlot: Partial<Record<FoodicsSlot, string>> = {};
        const rest: string[] = [];
        for (const p of problems) {
          if (p.slot) bySlot[p.slot] = bySlot[p.slot] ? `${bySlot[p.slot]} ${fileProblem(p)}` : fileProblem(p);
          else rest.push(fileProblem(p));
        }
        setSlotProblems(bySlot);
        const files = Object.keys(bySlot) as FoodicsSlot[];
        const lead = files.length ? t("Check these files: {slots}. The reason is under each one.", { slots: files.map(slotLabel).join(", ") }) : "";
        throw new Error([lead, ...rest].filter(Boolean).join(" "));
      }
      throw new Error(isSheet ? (e instanceof Error ? e.message : String(e)) : aiError(e));
    }
  };

  const upload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setAccepted(null);
    setJob(null);
    // PDFs and photos: price it first (free), and read it only after the person agrees.
    if (!isSheet && !estimate) {
      const priced = file;
      const est = await run(() => send(true) as Promise<AiEstimate>);
      if (est && current.current === priced) setEstimate(est);
      return;
    }
    setPosDone(null);
    setPosJob(null);
    const j = await run(() => send(false) as Promise<ImportJob | PosImportJob>);
    if (j && "kind" in j && j.kind === "deyafa") {
      setPosJob(j);
      return;
    }
    if (j) {
      setJob(j as ImportJob);
      setEstimate(null);
      if (!isSheet) void budget.reload();
    }
  };

  const accept = async (mode: ImportMode, confirmRemovals: boolean) => {
    if (!job) return;
    const id = job.id;
    const r = await run(() => api<ImportAcceptResult>("POST", `/imports/${id}/accept`, { mode, confirmRemovals }));
    if (r) {
      setAccepted({ ...r, jobId: id });
      setUndone(null);
      setJob(null);
      pick(null);
      void last.reload();
    }
  };

  /** Undo one import: only what it changed goes back; later edits elsewhere are kept. */
  const undo = async (id: string, fileName: string) => {
    const ok = await ask({
      title: t("Undo this import?"),
      body: t("Everything \"{file}\" added, updated or took out goes back to how it was before, in the draft. Other edits are kept.", { file: fileName }),
      confirmLabel: t("Undo the import"),
      danger: true,
    });
    if (!ok) return;
    const r = await run(() => api<{ ok: true }>("POST", `/imports/${id}/undo`));
    if (r) {
      setAccepted(null);
      setUndone(fileName);
      void last.reload();
    }
  };

  const issues = job?.preview.issues ?? [];
  const errors = issues.filter((i) => i.severity === "error");
  const pages = job?.preview.source?.pages;
  const where = (i: ImportIssue) => {
    if (!i.rows.length) return null;
    // Claude-read imports name the page in the message already; rows only mean something for sheets.
    if (pages) return null;
    return ` ${t("Rows {rows}", { rows: i.rows.slice(0, 8).join(t(", ")) + (i.rows.length > 8 ? "…" : "") })}`;
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Import")}</h1>
          <p className="muted">
            {ai
              ? t("Upload a menu for {brand}: the Excel sheet, or a PDF or photos of the printed menu. Nothing changes until you review it and accept. Importing again updates dishes in place, and branch prices are kept.", { brand: nm(brand) })
              : t("Upload a menu for {brand}: the Excel sheet. Nothing changes until you review it and accept. Importing again updates dishes in place, and branch prices are kept.", { brand: nm(brand) })}
          </p>
        </div>
      </div>

      {ai && (
        <section className="card">
          <h2>{t("Reading PDFs and photos")}</h2>
          <div className="budget">
            <div>
              {tx("{spent} of {ceiling} used in {month}", { spent: <strong>{credits(ai.spentCredits)}</strong>, ceiling: credits(ai.monthCredits), month: ai.month })}
            </div>
            <div>
              {tx("{used} of {allowed} imports this month", { used: <strong>{ai.jobsThisMonth}</strong>, allowed: ai.jobsAllowed })}
            </div>
            <div>
              {tx("Up to {cost} per import, {pages} pages, {mb} MB", { cost: <strong>{credits(ai.jobCredits)}</strong>, pages: ai.maxPages, mb: ai.maxMegabytes })}
            </div>
          </div>
          <small className="muted">{t("Re-uploading a file already read this month uses no credits.")}</small>
        </section>
      )}

      <form className="card stack" onSubmit={upload}>
        <label>
          {t("Import from")}
          <Select
            value={source}
            onChange={(e) => {
              setSource(e.target.value as Source);
              pick(null);
            }}
          >
            <option value="excel">{t("Excel sheet (.xlsx)")}</option>
            <option value="deyafa">{t("Deyafa POS (.xls)")}</option>
            <option value="ai" disabled={budget.data !== null && !ai}>
              {ai || !budget.data ? t("PDF or photos of the printed menu") : t("PDF or photos (not switched on yet)")}
            </option>
            <option value="foodics">{t("Foodics POS (.csv)")}</option>
          </Select>
        </label>
        {source === "foodics" ? (
          <div className="stack">
            <small className="muted">{t("Foodics exports the menu as several files. Add the ones you have; only the products file is needed.")}</small>
            {FOODICS_SLOTS.map((s) => (
              <label key={s.kind}>
                <span>
                  {t(s.label)}
                  {s.kind === "products" && <span className="muted"> *</span>}
                </span>
                <input
                  key={`${s.kind}-${inputKey}`}
                  type="file"
                  accept={ACCEPT.foodics}
                  aria-invalid={slotProblems[s.kind] ? true : undefined}
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSlotProblems(({ [s.kind]: _, ...rest }) => rest);
                    if (s.kind === "products") {
                      current.current = f;
                      setFile(f);
                      setError(null);
                    } else
                      setFoodicsFiles((x) => {
                        const n = { ...x };
                        if (f) n[s.kind] = f;
                        else delete n[s.kind];
                        return n;
                      });
                  }}
                />
                {slotProblems[s.kind] ? <small className="error-text">{slotProblems[s.kind]}</small> : <small className="muted">{t(s.hint)}</small>}
              </label>
            ))}
          </div>
        ) : (
          <label>
            {source === "excel" ? t("Excel sheet") : source === "deyafa" ? t("Deyafa menu export") : t("PDF or photo")}
            <input key={inputKey} type="file" accept={ACCEPT[source]} onChange={(e) => pick(e.target.files?.[0] ?? null)} />
          </label>
        )}
        {source === "excel" && (
          <div className="template-row">
            <small className="muted">{t("Sheet columns: Category English/Arabic, Plate English/Arabic Name, English/Arabic Description, Price, then Addition name/Arabic/price groups.")}</small>
            <a className="button ghost" href="/api/import-template" download>
              {t("Download the blank template")}
            </a>
          </div>
        )}
        {source === "deyafa" && <small className="muted">{t("The menu export from Deyafa, as it comes. You'll match its price lists to your branches, then review the dishes before anything changes.")}</small>}
        {source === "foodics" && <small className="muted">{t("The products price is every branch's price, and products ending in \"- Breadfast\" are the Breadfast price of the same dish. Choices Foodics repeats (\"1st Sandwich\", \"2nd Sandwich\"…) are offered for merging. You'll review everything before anything changes.")}</small>}
        {source === "ai" && <small className="muted">{t("Photos and PDFs are read by Claude and every dish must be checked against the original.")}</small>}
        {source === "ai" && (
          <label>
            {t("Notes for Claude (optional)")}
            <textarea
              rows={3}
              maxLength={1000}
              value={context}
              placeholder={t("For example: prices are in EGP, the second column is the family size, ignore the drinks page.")}
              onChange={(e) => {
                setContext(e.target.value);
                // The note changes what Claude reads, so an earlier price no longer applies.
                setEstimate(null);
              }}
            />
          </label>
        )}

        {estimate && (
          <Notice kind={estimate.allowed ? "info" : "error"}>
            {estimate.cached ? (
              <>{t("This file was read before. Using that result uses no credits.")}</>
            ) : estimate.allowed ? (
              <>
                {tn(
                  estimate.pages,
                  "{n} page. Reading it should use about {likely}, and at most {max} if Claude needs to retry.",
                  "{n} pages. Reading it should use about {likely}, and at most {max} if Claude needs to retry.",
                  { likely: credits(estimate.likelyMaxCredits), max: credits(estimate.maxCredits) },
                )}
              </>
            ) : (
              refusal(estimate)
            )}
          </Notice>
        )}
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          {estimate && (
            <button type="button" className="ghost" onClick={() => pick(null)}>
              {t("Cancel")}
            </button>
          )}
          <button className="primary" disabled={!file || busy || (estimate !== null && !estimate.allowed)}>
            {busy
              ? estimate
                ? t("Claude is reading the menu…")
                : t("Reading…")
              : isSheet || !file
                ? t("Check the file")
                : estimate
                  ? estimate.cached
                    ? t("Use the earlier reading")
                    : t("Read it for up to {cost}", { cost: credits(estimate.maxCredits) })
                  : t("See how many credits it uses")}
          </button>
        </div>
      </form>

      {accepted && (
        <Notice kind="success">
          {accepted.priceChanges.length
            ? t("Imported: {created} new dishes, {updated} updated, {unchanged} unchanged, {prices} master price changes. Changes are in the draft.", {
                created: accepted.created,
                updated: accepted.updated,
                unchanged: accepted.unchanged,
                prices: accepted.priceChanges.length,
              })
            : t("Imported: {created} new dishes, {updated} updated, {unchanged} unchanged. Changes are in the draft.", { created: accepted.created, updated: accepted.updated, unchanged: accepted.unchanged })}{" "}
          {!!accepted.placementsRemoved && `${tn(accepted.placementsRemoved, "{n} placement taken out.", "{n} placements taken out.")} `}
          <PublishLink brandId={brandId!} />{" "}
          {last.data?.last?.id === accepted.jobId && (
            <button className="ghost small" disabled={busy} onClick={() => void undo(accepted.jobId, last.data!.last!.fileName)}>
              {t("Undo this import")}
            </button>
          )}
        </Notice>
      )}

      {undone && <Notice kind="success">{t("\"{file}\" was undone. The catalog draft is back to how it was before it.", { file: undone })}</Notice>}

      {!accepted && !job && !posJob && last.data?.last && (
        <p className="muted small">
          {t("Last import: \"{file}\", {when}.", { file: last.data.last.fileName, when: new Date(last.data.last.at).toLocaleString(locale()) })}{" "}
          <button className="ghost small" disabled={busy} onClick={() => void undo(last.data!.last!.id, last.data!.last!.fileName)}>
            {t("Undo it")}
          </button>
        </p>
      )}

      {posDone && (
        <Notice kind="success">
          {posDone.provider === "foodics"
            ? t("Foodics imported: {created} new dishes, {linked} dishes and options linked, {prices} master price changes, {branch} branch prices, {channel} Talabat and Breadfast prices, {groups} choices added. Changes are in the draft.", { created: posDone.created ?? 0, linked: posDone.linked, prices: posDone.priceChanges.length, branch: posDone.branchPrices, channel: posDone.channelPrices, groups: posDone.groupsAdded })
            : t("Deyafa imported: {created} new dishes, {linked} dishes and options linked, {prices} master price changes, {branch} branch prices, {channel} Talabat and Breadfast prices, {groups} choices added. Changes are in the draft.", { created: posDone.created ?? 0, linked: posDone.linked, prices: posDone.priceChanges.length, branch: posDone.branchPrices, channel: posDone.channelPrices, groups: posDone.groupsAdded })}{" "}
          {!!posDone.photosAdded && `${tn(posDone.photosAdded, "{n} photo copied from Foodics.", "{n} photos copied from Foodics.")} `}
          {!!posDone.photosFailed && `${tn(posDone.photosFailed, "{n} photo couldn't be copied; add it on the dish.", "{n} photos couldn't be copied; add them on the dishes.")} `}
          {posDone.photosReason && `(${posDone.photosReason}) `}
          <PublishLink brandId={brandId!} />
        </Notice>
      )}

      {!posJob && (photoCopy || !!missing.data?.photos.length) && (
        <section className="card stack">
          {photoCopy?.added === undefined ? (
            <>
              <span>{tn(missing.data?.photos.length ?? photoCopy?.total ?? 0, "{n} dish has a photo in Foodics but none here.", "{n} dishes have a photo in Foodics but none here.")}</span>
              {photoCopy ? (
                <Notice kind="info">{t("Copying photos from Foodics: {done} of {total}. Keep this page open until it finishes.", photoCopy)}</Notice>
              ) : (
                <div className="row-end">
                  <button className="primary" onClick={() => void copyMissing()}>
                    {t("Copy the Foodics photos")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <Notice kind={photoCopy.failed ? "error" : "success"}>
              {!!photoCopy.added && `${tn(photoCopy.added, "{n} photo copied from Foodics.", "{n} photos copied from Foodics.")} `}
              {!!photoCopy.failed && `${tn(photoCopy.failed, "{n} photo couldn't be copied; add it on the dish.", "{n} photos couldn't be copied; add them on the dishes.")} `}
              {photoCopy.reason && `(${photoCopy.reason}) `}
              <PublishLink brandId={brandId!} />
            </Notice>
          )}
        </section>
      )}

      {posJob && (
        <PosImport
          key={posJob.id}
          brandId={brandId!}
          job={posJob}
          onDiscard={() => setPosJob(null)}
          onDone={(r) => {
            setPosDone({ ...r, provider: posJob.preview.provider });
            setPosJob(null);
            pick(null);
            setPhotoCopy(null);
            void missing.reload();
          }}
        />
      )}

      {job && (
        <section className="card">
          <h2>{pages ? t("What the menu contains") : t("What the file contains")}</h2>
          {job.cost && (
            <p className="muted small">
              {job.cost.cached
                ? t("Reused an earlier reading, no credits used.")
                : job.cost.attempts > 1
                  ? t("Read by Claude for {cost} over {n} tries.", { cost: credits(job.cost.credits), n: job.cost.attempts })
                  : t("Read by Claude for {cost}.", { cost: credits(job.cost.credits) })}
              {job.preview.source?.currency && job.preview.source.currency !== brand?.currency && ` ${t("Prices on the menu looked like {currency}; check them.", { currency: job.preview.source.currency })}`}
            </p>
          )}
          <div className="stats">
            <div>
              <strong>{job.preview.stats.products}</strong> {t("dishes")}
            </div>
            <div>
              <strong>{job.preview.stats.categories}</strong> {t("categories")}
            </div>
            <div>
              <strong>{job.preview.stats.placements}</strong> {t("placements")}
            </div>
            <div>
              <strong>{job.preview.stats.options}</strong> {t("options")}
            </div>
            {!pages && (
              <div>
                <strong>{job.preview.stats.rows}</strong> {t("rows read")}
              </div>
            )}
          </div>
          <h3>{t("Things to review ({n})", { n: issues.length })}</h3>
          {issues.length === 0 ? (
            <p className="muted">{t("No problems found.")}</p>
          ) : (
            <ul className="issues">
              {issues.map((i, n) => (
                <li key={n} className={`issue ${i.severity}`}>
                  <span className="pill">{t(SEVERITY[i.severity])}</span> {i.message}
                  {where(i) && <small className="muted">{where(i)}</small>}
                </li>
              ))}
            </ul>
          )}
          {errors.length > 0 && (
            <Notice kind="warning">
              {pages
                ? tn(errors.length, "{n} item must be fixed after importing, or it'll be imported without a price.", "{n} items must be fixed after importing, or they'll be imported without a price.")
                : tn(errors.length, "{n} item must be fixed in the sheet, or it'll be imported without a price.", "{n} items must be fixed in the sheet, or they'll be imported without a price.")}
            </Notice>
          )}
          <ImportPlanReview key={job.id} jobId={job.id} busy={busy} canAccept={can("catalog.edit") && can("price.edit")} onAccept={(mode, confirmRemovals) => void accept(mode, confirmRemovals)} onDiscard={() => setJob(null)} />
        </section>
      )}
    </>
  );
}
