import { useState, type FormEvent } from "react";
import { api, type Product, type Schedule } from "../api";
import { ScheduleEditor, cleanSchedule, scheduleText } from "../schedule";
import { Notice, useAction } from "../ui";
import { nm, t } from "../i18n";

/**
 * Hours for a single dish (PRD section 4): breakfast-only items, a seasonal week, weekend specials.
 * Set once on the master catalog; every branch reads them in its own timezone from its next publish.
 * Guests don't see the dish outside its hours.
 */

/** The availability schedule dialog, opened from the item drawer, the ⋯ menu or bulk actions. */
export function DishHoursDialog({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (msg: string) => void }) {
  const [schedule, setSchedule] = useState<Schedule>(product.schedule ?? {});
  const { busy, error, run } = useAction();
  const name = nm({ nameEn: product.name.en, nameAr: product.name.ar });

  const save = async (next: Schedule | null) => {
    if (await run(() => api("PUT", `/products/${product.id}/schedule`, { schedule: next }))) {
      onSaved(next ? t("\"{name}\" is now on {hours}. Guests see that after each branch publishes.", { name, hours: scheduleText(next) }) : t("\"{name}\" is always on again after each branch publishes.", { name }));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(cleanSchedule(schedule));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Availability schedule for {name}", { name })}>
        <h2>{t("Availability schedule: {name}", { name })}</h2>
        <p className="muted">
          {t("Outside these hours guests don't see the dish, even when its section is on. Applies to every branch, in each branch's local time.")}
        </p>
        <ScheduleEditor value={schedule} onChange={setSchedule} />
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          {product.schedule && (
            <button type="button" className="ghost" disabled={busy} onClick={() => void save(null)}>
              {t("Always on")}
            </button>
          )}
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {busy ? t("Saving…") : t("Save to draft")}
          </button>
        </div>
      </form>
    </div>
  );
}
