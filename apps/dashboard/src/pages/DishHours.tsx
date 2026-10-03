import { useState, type FormEvent } from "react";
import { api, type Product, type Schedule } from "../api";
import { useSession } from "../session";
import { ScheduleEditor, cleanSchedule, scheduleText } from "../schedule";
import { Notice, useAction } from "../ui";

/**
 * Hours for a single dish (PRD section 4): breakfast-only items, a seasonal week, weekend specials.
 * Set once on the master catalog; every branch reads them in its own timezone from its next publish.
 * Guests don't see the dish outside its hours.
 */

/** One line under the dish name when it has hours. */
export function DishHoursNote({ product }: { product: Product }) {
  if (!product.schedule) return null;
  return <small className="muted block">Hours: {scheduleText(product.schedule)}</small>;
}

/** The "Hours" button in the dish row, and the dialog it opens. */
export function DishHoursButton({ product, onSaved }: { product: Product; onSaved: (msg: string) => void }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  if (!can("catalog.edit")) return null;
  return (
    <>
      <button className="ghost" onClick={() => setOpen(true)}>
        Hours
      </button>
      {open && (
        <DishHoursDialog
          product={product}
          onClose={() => setOpen(false)}
          onSaved={(msg) => {
            setOpen(false);
            onSaved(msg);
          }}
        />
      )}
    </>
  );
}

function DishHoursDialog({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (msg: string) => void }) {
  const [schedule, setSchedule] = useState<Schedule>(product.schedule ?? {});
  const { busy, error, run } = useAction();
  const name = product.name.en || product.name.ar;

  const save = async (next: Schedule | null) => {
    if (await run(() => api("PUT", `/products/${product.id}/schedule`, { schedule: next }))) {
      onSaved(next ? `"${name}" is now on ${scheduleText(next)}. Guests see that after each branch publishes.` : `"${name}" is always on again after each branch publishes.`);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(cleanSchedule(schedule));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={`Hours for ${name}`}>
        <h2>Hours for {name}</h2>
        <p className="muted">
          Outside these hours guests don't see the dish, even when its section is on. Applies to every branch, in each branch's local time.
        </p>
        <ScheduleEditor value={schedule} onChange={setSchedule} />
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          {product.schedule && (
            <button type="button" className="ghost" disabled={busy} onClick={() => void save(null)}>
              Always on
            </button>
          )}
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : "Save to draft"}
          </button>
        </div>
      </form>
    </div>
  );
}
