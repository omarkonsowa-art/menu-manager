import { useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { api, get, type AppNotification, type NotificationInbox } from "../api";
import { t } from "../i18n";
import { Loading, Notice, dateTime, useAction, useLoad } from "../ui";

/** Fired after notifications are read, so the header count follows without waiting for the next check. */
const CHANGED = "menu-manager:notifications";
const announceChange = () => window.dispatchEvent(new Event(CHANGED));

/**
 * Header link to the inbox with the unread count. Checks every minute while the tab is visible and
 * whenever the page changes; a tab left open in the background must not keep the database awake.
 */
export function InboxLink() {
  const location = useLocation();
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let alive = true;
    const check = () =>
      document.hidden ||
      void get<NotificationInbox>("/notifications?unread=1")
        .then((r) => alive && setUnread(r.unread))
        .catch(() => {
          /* the count is a convenience; the inbox page shows errors */
        });
    check();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener(CHANGED, check);
    document.addEventListener("visibilitychange", check);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener(CHANGED, check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [location.pathname]);
  return (
    <NavLink to="/notifications" className="inbox-link" aria-label={unread ? t("Inbox, {n} unread", { n: unread }) : t("Inbox")}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.7 21a2 2 0 0 1-3.4 0" />
      </svg>
      <span className="inbox-label">{t("Inbox")}</span>
      {unread > 0 && <span className="inbox-count">{unread > 99 ? "99+" : unread}</span>}
    </NavLink>
  );
}

/** Everything you've been told about: approvals, publications, access. Email follows your preferences; this list has it all. */
export function Notifications() {
  const navigate = useNavigate();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [older, setOlder] = useState<AppNotification[]>([]);
  const [end, setEnd] = useState(false);
  const { data, error, reload, setData } = useLoad(() => get<NotificationInbox>(`/notifications${onlyUnread ? "?unread=1" : ""}`), [onlyUnread]);
  const action = useAction();

  useEffect(() => {
    setOlder([]);
    setEnd(false);
  }, [data?.items[0]?.id, onlyUnread]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading what={t("your inbox")} />;
  const items = [...data.items, ...older];

  const markRead = async (ids: string[] | "all", unread = false) => {
    const r = await action.run(() => api<{ unread: number }>("POST", "/notifications/read", ids === "all" ? { all: true } : { ids, unread }));
    if (!r) return;
    const now = new Date().toISOString();
    const apply = (n: AppNotification) => (ids === "all" || ids.includes(n.id) ? { ...n, readAt: unread ? null : now } : n);
    setData({ items: data.items.map(apply), unread: r.unread });
    setOlder((o) => o.map(apply));
    announceChange();
  };

  const open = async (n: AppNotification) => {
    if (!n.readAt) await markRead([n.id]);
    if (n.link) navigate(n.link);
  };

  const loadOlder = async () => {
    const last = items.at(-1);
    if (!last) return;
    const r = await action.run(() => get<NotificationInbox>(`/notifications?before=${encodeURIComponent(last.createdAt)}${onlyUnread ? "&unread=1" : ""}`));
    if (!r) return;
    setOlder((o) => [...o, ...r.items]);
    if (r.items.length < 50) setEnd(true);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Inbox")}</h1>
          <p className="muted">
            {data.unread
              ? t("{n} unread. Choose which of these also come by email on your account page.", { n: data.unread })
              : t("All caught up. Choose which of these also come by email on your account page.")}
          </p>
        </div>
        <div className="row-end">
          <div className="chips" role="group" aria-label={t("Show")}>
            <button className={`chip${onlyUnread ? "" : " on"}`} aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>
              {t("All")}
            </button>
            <button className={`chip${onlyUnread ? " on" : ""}`} aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>
              {t("Unread")}
            </button>
          </div>
          <button disabled={action.busy || !data.unread} onClick={() => void markRead("all")}>
            {t("Mark all read")}
          </button>
          <button className="ghost" onClick={() => void reload()}>
            {t("Refresh")}
          </button>
        </div>
      </div>
      <Notice kind="error">{action.error}</Notice>
      {items.length === 0 ? (
        <Notice>{onlyUnread ? t("Nothing unread.") : t("Nothing here yet. Approval requests, decisions, publications and access changes will show up here.")}</Notice>
      ) : (
        <ul className="inbox-list">
          {items.map((n) => (
            <li key={n.id} className={`card inbox-item${n.readAt ? "" : " unread"}`}>
              <button className="inbox-open" onClick={() => void open(n)}>
                <span className="inbox-title">
                  {!n.readAt && <span className="sr-only">{t("Unread:")} </span>}
                  {n.title}
                </span>
                {n.body && <span className="inbox-body muted">{n.body}</span>}
                <span className="small muted">{dateTime(n.createdAt)}</span>
              </button>
              <button className="link small" disabled={action.busy} onClick={() => void markRead([n.id], !!n.readAt)}>
                {n.readAt ? t("Mark unread") : t("Mark read")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length >= 50 && !end && (
        <div className="row-end">
          <button disabled={action.busy} onClick={() => void loadOlder()}>
            {t("Show older")}
          </button>
        </div>
      )}
    </>
  );
}
