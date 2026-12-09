import { useState } from "react";
import { api, ApiError } from "../api";
import { t } from "../i18n";

/*
 * The customer's tracking link (apps/api/src/routes/dispatch-track.ts), for orders taken by phone
 * or WhatsApp: the dispatcher makes one and sends it on WhatsApp, or copies it into any chat. A
 * link is shown once; making another leaves the earlier ones working.
 */

/** The message the customer gets, Arabic first: Mabroom's customers read Arabic, whatever language the console is in. */
export const trackingMessage = (ref: string, url: string) => `تابع طلبك ${ref} وموعد وصوله من هنا\nTrack your order ${ref} here\n${url}`;

export function TrackingLink({ taskId, orderRef }: { taskId: string; orderRef: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setUrl((await api<{ url: string }>("POST", `/dispatch/tasks/${taskId}/tracking-links`)).url);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 503 ? t("Customer tracking isn't set up here yet.") : t("Couldn't make the link. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(trackingMessage(orderRef, url!));
      setCopied(true);
    } catch {
      setError(t("Couldn't copy. Select the link and copy it."));
    }
  };

  if (!url)
    return (
      <>
        {error && <p className="small error">{error}</p>}
        <div className="row-end inline">
          <button className="ghost small-button" disabled={busy} onClick={make}>
            {t("Get tracking link")}
          </button>
        </div>
      </>
    );

  return (
    <>
      <input readOnly dir="ltr" value={url} aria-label={t("Tracking link")} onFocus={(e) => e.currentTarget.select()} />
      {error && <p className="small error">{error}</p>}
      <div className="row-end inline">
        <a className="button ghost small-button" href={`https://wa.me/?text=${encodeURIComponent(trackingMessage(orderRef, url))}`} target="_blank" rel="noreferrer">
          {t("Send on WhatsApp")}
        </a>
        <button className="ghost small-button" onClick={copy}>
          {copied ? t("Copied") : t("Copy message")}
        </button>
      </div>
    </>
  );
}
