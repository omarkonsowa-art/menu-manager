import { Link } from "react-router";
import { useOrg } from "./Shell";
import { useSession } from "./session";
import { t } from "./i18n";

/**
 * Where to go after a brand-wide edit (an offer, an import) to put it live. With several branches
 * that's Multi-branch Publishing, not whichever branch happens to come first.
 */
export function PublishLink({ brandId }: { brandId: string }) {
  const { branches } = useOrg();
  const { can } = useSession();
  const mine = branches.filter((b) => b.brandId === brandId);
  if (!mine.length) return null;
  if (mine.length > 1 && can("publish")) return <Link to={`/brands/${brandId}/publish`}>{t("Publish the branches")}</Link>;
  return <Link to={`/branches/${mine[0]!.id}/publish`}>{t("Preview & Publish")}</Link>;
}
