import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { t } from "./i18n";

interface Ask {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  /** Set for a question that needs a word back, such as a name. */
  field?: { label: string; placeholder?: string; initial?: string; required?: boolean };
}

type Pending = Ask & { resolve: (value: string | null) => void };

const AskContext = createContext<(ask: Ask) => Promise<string | null>>(async () => null);

/**
 * In-page confirmations, in place of the browser's own confirm and prompt boxes: those are drawn
 * by the phone or computer, land in the wrong place and ignore the dashboard's type and colour.
 * `const ask = useConfirm()` then `if (!(await ask({ title: "Archive this item?" }))) return;`.
 * Resolves to the typed text ("ok" when there is no field), or null when the person backs out.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [text, setText] = useState("");
  const ask = useCallback((a: Ask) => {
    setText(a.field?.initial ?? "");
    return new Promise<string | null>((resolve) => setPending({ ...a, resolve }));
  }, []);

  const close = (value: string | null) => {
    pending?.resolve(value);
    setPending(null);
  };

  return (
    <AskContext.Provider value={ask}>
      {children}
      {pending && (
        <div className="dialog-backdrop" onClick={() => close(null)}>
          <form
            className="dialog confirm-dialog"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              close(pending.field ? text.trim() : "ok");
            }}
            aria-label={pending.title}
          >
            <h2>{pending.title}</h2>
            {pending.body && <div className="confirm-body">{pending.body}</div>}
            {pending.field && (
              <label>
                {pending.field.label}
                {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                <input autoFocus value={text} placeholder={pending.field.placeholder} onChange={(e) => setText(e.target.value)} />
              </label>
            )}
            <div className="row-end">
              <button type="button" className="ghost" onClick={() => close(null)}>
                {t("Cancel")}
              </button>
              <button className={pending.danger ? "danger-solid" : "primary"} disabled={!!pending.field?.required && !text.trim()}>
                {pending.confirmLabel ?? t("Confirm")}
              </button>
            </div>
          </form>
        </div>
      )}
    </AskContext.Provider>
  );
}

export const useConfirm = () => useContext(AskContext);
