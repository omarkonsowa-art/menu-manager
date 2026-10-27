import { useState } from "react";
import { locale, t, tn } from "../i18n";
import { money } from "../ui";
import { GROUPS, nextScheduled, readyInMinutes, slaBar, sortSection, type DispatchTask, type Queue, type SlaState } from "./dispatchModel";
import { CrumbMark } from "./DispatchRecommend";
import { partnerOf, type BatchProposal } from "./dispatchRecommend";
import { DRAG_TYPE } from "./dispatchSearch";

const SECTION_LABEL: Record<Queue, string> = {
  at_risk: "At risk",
  ready_unassigned: "Ready, no driver",
  preparing: "Preparing",
  scheduled: "Scheduled",
  assigned: "Assigned",
  on_route: "On the road",
};

const GROUP_LABEL: Record<(typeof GROUPS)[number]["key"], string> = { needs_action: "Needs action", upcoming: "Upcoming", active: "Active" };

/** What an empty section means, so a quiet queue reads as finished, not unpopulated. */
const EMPTY: Record<Queue, string> = {
  at_risk: "No orders currently at risk.",
  ready_unassigned: "No ready orders waiting for a driver.",
  preparing: "No delivery orders currently being prepared.",
  scheduled: "No orders scheduled for later.",
  assigned: "No orders awaiting pickup.",
  on_route: "No active deliveries.",
};

/** Which sections this device keeps open or closed, when it changed the defaults. */
const REMEMBER = "crumb-dispatch:sections";

function rememberedSections(): Partial<Record<Queue, boolean>> {
  try {
    return JSON.parse(localStorage.getItem(REMEMBER) ?? "{}") as Partial<Record<Queue, boolean>>;
  } catch {
    return {};
  }
}

/** Card colour follows the SLA alone: neutral while there's time, amber near the end, red when critical or late. */
const SLA_TONE: Record<SlaState, string> = { healthy: "", warning: "tone-warn", critical: "tone-danger", late: "tone-danger" };

export const orderRef = (x: DispatchTask) => `#${x.order.externalRef ?? x.order.id.slice(-6)}`;

/** "16 min left" or "2 min late". */
export const slaText = (sla: NonNullable<DispatchTask["sla"]>) => (sla.remainingMinutes >= 0 ? t("{n} min left", { n: sla.remainingMinutes }) : t("{n} min late", { n: -sla.remainingMinutes }));

/** "20:30" today, otherwise with the day ("28 Oct, 20:30"). */
export function wantedAt(iso: string, now: Date): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Where the food is, in the fewest words: waiting, ready soon, or with the driver. */
function readiness(x: DispatchTask, now: Date): string {
  if (x.queue === "scheduled" && x.order.scheduledFor) return t("Scheduled for {time}", { time: wantedAt(x.order.scheduledFor, now) });
  if (x.queue === "on_route") return t("With the driver");
  if (x.task.deliveryState === "at_pickup") return t("Driver at the branch");
  if (x.readyWaitMinutes != null && x.readyWaitMinutes > 0) return t("Ready, waiting {n} min", { n: x.readyWaitMinutes });
  const inMin = readyInMinutes(x, now);
  if (inMin === 0) return t("Ready");
  if (inMin != null) return t("Ready in about {n} min", { n: inMin });
  return x.task.kitchenState === "queued" ? t("Not started") : t("Preparing");
}

function SlaBar({ x, now }: { x: DispatchTask; now: Date }) {
  const bar = slaBar(x, now);
  if (!bar) return null;
  return (
    <span className="sla-bar" aria-hidden="true">
      <span className="sla-bar-done" style={{ inlineSize: `${bar.done * 100}%` }} />
      <span className="sla-bar-mark" style={{ insetInlineStart: `${bar.warning * 100}%` }} />
      <span className="sla-bar-mark critical" style={{ insetInlineStart: `${bar.critical * 100}%` }} />
    </span>
  );
}

/**
 * The order queue, Live Dispatch's left column: what needs action, in sections by risk, each sorted
 * by what's most pressing. Cards stay short (urgency, readiness, SLA, cash); the rest is in the panel.
 */
export function DispatchQueue(props: {
  tasks: DispatchTask[];
  now: Date;
  selected: string | null;
  picked: string[];
  /** Order ids a customer moved and a dispatcher still has to decide on. */
  moved: Set<string>;
  /** Crumb's batch for each order that pairs well with another: the card's one recommendation. */
  pairs: Map<string, BatchProposal>;
  canPick: (x: DispatchTask) => boolean;
  onSelect: (taskId: string) => void;
  onPick: (taskId: string) => void;
  /** A waiting order picked up to drop on a driver, and null when it's let go. */
  onDrag: (taskId: string | null) => void;
}) {
  const { tasks, now, selected, picked, moved, pairs, canPick, onSelect, onPick, onDrag } = props;
  const refOf = (id: string) => {
    const x = tasks.find((y) => y.task.id === id);
    return x ? orderRef(x) : `#${id.slice(-6)}`;
  };
  const [open, setOpen] = useState(rememberedSections);
  const toggle = (q: Queue, isOpen: boolean) => {
    const next = { ...open, [q]: !isOpen };
    setOpen(next);
    try {
      localStorage.setItem(REMEMBER, JSON.stringify(next));
    } catch {
      /* private mode: nothing to remember */
    }
  };

  return (
    <section className="ld-queue" aria-label={t("Orders")}>
      {GROUPS.map((g) => (
        <div key={g.key} className={`ld-group group-${g.key}`}>
          <h2 className="ld-group-name">{t(GROUP_LABEL[g.key])}</h2>
          {g.sections.map((s) => {
            const rows = sortSection(s.key, tasks.filter((x) => x.queue === s.key), now);
            // A closed section opens by itself while one of its orders is late.
            const isOpen = open[s.key] ?? (s.open || rows.some((x) => x.sla?.state === "late" || x.sla?.state === "critical"));
            const next = s.key === "scheduled" ? nextScheduled(rows) : null;
            return (
              <div key={s.key} className={`ld-section section-${s.key}${rows.length ? " has-rows" : ""}`}>
                <button type="button" className="ld-section-head" aria-expanded={isOpen} onClick={() => toggle(s.key, isOpen)}>
                  <span className="ld-section-dot" aria-hidden="true" />
                  <span className="ld-section-name">{t(SECTION_LABEL[s.key])}</span>
                  {next && <span className="ld-section-next muted small">{t("Next {time}", { time: wantedAt(next, now) })}</span>}
                  <span className="ld-section-count">{rows.length}</span>
                  <span className="ld-chevron" aria-hidden="true" />
                </button>
                {isOpen && (
                  <div className="ld-cards">
                    {!rows.length && <p className="muted small ld-empty">{t(EMPTY[s.key])}</p>}
                    {rows.map((x) => {
                      const isPicked = picked.includes(x.task.id);
                      return (
                        <article
                          key={x.task.id}
                          className={`ld-card ${x.sla ? SLA_TONE[x.sla.state] : ""}${selected === x.task.id ? " selected" : ""}${isPicked ? " picked" : ""}${canPick(x) ? " draggable" : ""}`}
                          onClick={() => onSelect(x.task.id)}
                          // A waiting order can be dragged onto a driver; Crumb shows the effect before anything is sent.
                          draggable={canPick(x)}
                          onDragStart={(e) => {
                            e.dataTransfer.setData(DRAG_TYPE, x.task.id);
                            e.dataTransfer.effectAllowed = "move";
                            onDrag(x.task.id);
                          }}
                          onDragEnd={() => onDrag(null)}
                        >
                          <div className="ld-card-row">
                            {canPick(x) && (
                              <input
                                type="checkbox"
                                className="ld-pick"
                                checked={isPicked}
                                onClick={(e) => e.stopPropagation()}
                                onChange={() => onPick(x.task.id)}
                                aria-label={t("Pick order {ref}", { ref: orderRef(x) })}
                              />
                            )}
                            <button type="button" className="ld-card-ref" onClick={(e) => {
                                e.stopPropagation();
                                onSelect(x.task.id);
                              }}>
                              {orderRef(x)}
                            </button>
                            <span className="ld-card-state">{readiness(x, now)}</span>
                          </div>
                          {/* Before it's due, minutes to a promised time hours away say nothing. */}
                          {x.sla && x.queue !== "scheduled" && (
                            <div className="ld-card-row ld-sla">
                              <span className="muted">{t("SLA")}</span>
                              <SlaBar x={x} now={now} />
                              <strong className="ld-sla-left">{slaText(x.sla)}</strong>
                            </div>
                          )}
                          <div className="ld-card-row muted small">
                            <span>{tn(x.task.capacityUnits ?? 1, "{n} unit", "{n} units")}</span>
                            {x.task.codAmount > 0 && <span>{t("COD {amount}", { amount: money(x.task.codAmount) })}</span>}
                            {x.task.pin?.needed && <span>{t("PIN")}</span>}
                          </div>
                          {(moved.has(x.task.id) || x.task.customerComingAt) && (
                            <div className="ld-card-row small ld-card-flag">{moved.has(x.task.id) ? t("New drop-off point to check") : t("Customer is coming")}</div>
                          )}
                          {pairs.has(x.task.id) && x.task.deliveryState === "planning" && (
                            <div className="ld-card-row small ld-card-crumb">
                              <CrumbMark />
                              <span>{t("Best plan: {driver} + {order}", { driver: pairs.get(x.task.id)!.name ?? t("Driver"), order: refOf(partnerOf(pairs.get(x.task.id)!, x.task.id)) })}</span>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
