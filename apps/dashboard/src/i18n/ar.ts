import type { Dictionary } from "./phrase";
import { COMMON } from "./ar-common";
import { CATALOG } from "./ar-catalog";
import { BRANCH } from "./ar-branch";
import { PUBLISH } from "./ar-publish";
import { TEAM } from "./ar-team";
import { ANALYTICS } from "./ar-analytics";
import { SERVER } from "./ar-server";
import { DESIGN } from "./ar-design";
import { DESIGN_ASSETS } from "./ar-design-assets";
import { DESIGN_CONTACT } from "./ar-design-contact";
import { DESIGN_HISTORY } from "./ar-design-history";
import { DESIGN_SCHEDULES } from "./ar-design-schedules";
import { DESIGN_SURFACE } from "./ar-design-surface";
import { MEDIA } from "./ar-media";
import { DESIGN_FEATURES } from "./ar-design-features";
import { PLACES } from "./ar-places";
import { SUGGESTIONS } from "./ar-suggestions";
import { POS } from "./ar-pos";
import { TRANSLATIONS } from "./ar-translations";
import { DISPATCH } from "./ar-dispatch";
import { BRAND_KIT } from "./ar-brand-kit";
import { IMPORT } from "./ar-import";
import { ORDERS } from "./ar-orders";
import { ORDERS_LIST } from "./ar-orders-list";
import { ZONES } from "./ar-zones";
import { LOYALTY } from "./ar-loyalty";
import { BOARD } from "./ar-board";

/**
 * Arabic for the dashboard, keyed by the English on screen. Each area keeps its own file so screens
 * can be translated in parallel without touching each other's words. Western digits throughout.
 * Terms follow the Arabic staff guide: منيو, المنيو الأساسي (Master Catalog), نشر, نفد, سعر خاص بالفرع.
 * Areas may repeat a phrase COMMON already has; the same English always gets the same Arabic.
 */
export const AR: Dictionary = { ...SERVER, ...CATALOG, ...BRANCH, ...PUBLISH, ...TEAM, ...ANALYTICS, ...DESIGN, ...DESIGN_ASSETS, ...DESIGN_CONTACT, ...DESIGN_HISTORY, ...DESIGN_SCHEDULES, ...DESIGN_SURFACE, ...MEDIA, ...DESIGN_FEATURES, ...PLACES, ...SUGGESTIONS, ...POS, ...TRANSLATIONS, ...DISPATCH, ...BRAND_KIT, ...IMPORT, ...ORDERS, ...ORDERS_LIST, ...ZONES, ...LOYALTY, ...BOARD, ...COMMON };
