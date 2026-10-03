import type { Localized } from "@menu/core";
import { api, get } from "../api";
import { useSession } from "../session";
import { Notice, useAction, useLoad } from "../ui";

interface Picker {
  enabled: boolean;
  url: string | null;
  branches: { id: string; name: Localized }[];
}

/**
 * The brand QR code: one code for the whole brand (flyers, social posts) that opens a page where
 * guests choose a branch. A restaurant setting, off by default. Branch and table codes always open
 * their own branch and never pass through the picker.
 */
export function BrandQr({ brandId }: { brandId: string }) {
  const { can } = useSession();
  const picker = useLoad(() => get<Picker>(`/brands/${brandId}/picker`), [brandId]);
  const { busy, error, run } = useAction();
  const p = picker.data;
  const toggle = async (enabled: boolean) => {
    if (await run(() => api("PATCH", `/brands/${brandId}/picker`, { enabled }))) await picker.reload();
  };
  if (!p) return null;
  return (
    <section className="card stack">
      <h2>Brand QR code with a branch picker</h2>
      <p className="muted small">One code for the whole brand, for flyers and social posts. It opens a page where guests choose a branch; with only one branch live it goes straight to that menu. The codes above always open this branch.</p>
      {can("qr.manage") && (
        <label className="check">
          <input type="checkbox" checked={p.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
          <span>Use a brand QR code with a branch picker</span>
        </label>
      )}
      <Notice kind="error">{error}</Notice>
      {p.enabled && p.url && (
        <div className="qr-card">
          <img src={`/api/brands/${brandId}/picker/code.svg`} alt="Brand QR code" width={140} height={140} />
          <a className="small qr-url" href={p.url} target="_blank" rel="noreferrer">
            {p.url}
          </a>
          <div className="qr-actions">
            <a href={`/api/brands/${brandId}/picker/code.svg?caption=1`} download>
              SVG
            </a>
            <a href={`/api/brands/${brandId}/picker/code.png?scale=16`} download>
              PNG
            </a>
            <a href={`/api/brands/${brandId}/picker/code.pdf`} target="_blank" rel="noreferrer">
              PDF card
            </a>
          </div>
          <p className="muted small">
            {p.branches.length
              ? `Lists ${p.branches.map((b) => b.name.en).join(", ")} (each once its menu is published).`
              : "No branch has a whole-branch code yet, so the picker has nothing to list."}
          </p>
        </div>
      )}
    </section>
  );
}
