import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "./Confirm";
import { installDialogFocus } from "./dialogFocus";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { SessionProvider, useSession } from "./session";
import { ConsoleShell, RestaurantShell, useOrg } from "./Shell";
import { AcceptInvite, ForgotPassword, ResetPassword, SignIn } from "./pages/Auth";
import { Catalog } from "./pages/Catalog";
import { BranchMenu } from "./pages/BranchMenu";
import { Publish } from "./pages/Publish";
import { Import } from "./pages/Import";
import { Export } from "./pages/Export";
import { Menus } from "./pages/Menus";
import { MenuHours } from "./pages/MenuHours";
import { Promotions } from "./pages/Promotions";
import { Design } from "./pages/Design";
import { BrandKitPage } from "./pages/BrandKit";
import { Banners } from "./pages/Banners";
import { ApprovalDetail, Approvals } from "./pages/Approvals";
import { QrCodes } from "./pages/QrCodes";
import { Bulk } from "./pages/Bulk";
import { DeliveryPrices } from "./pages/DeliveryPrices";
import { Translations } from "./pages/Translations";
import { Branches } from "./pages/Branches";
import { PublishAll } from "./pages/PublishAll";
import { BranchHistory, CatalogHistory } from "./pages/History";
import { Team } from "./pages/Team";
import { Places } from "./pages/Places";
import { Audit } from "./pages/Audit";
import { Loyalty } from "./pages/Loyalty";
import { Account } from "./pages/Account";
import { Notifications } from "./pages/Notifications";
import { Admins, OrganizationDetail, Organizations } from "./pages/Console";
import { AnalyticsHome, PlaceAnalytics, PlatformAnalytics } from "./pages/Analytics";
import { Operations } from "./pages/Operations";
import { PlatformSuggestions } from "./pages/Suggestions";
import { Overrides } from "./pages/Overrides";
import { Compare } from "./pages/Compare";
import { Dispatch } from "./pages/Dispatch";
import { DispatchCod } from "./pages/DispatchCod";
import { DispatchZones } from "./pages/DispatchZones";
import { DispatchDrivers } from "./pages/DispatchDrivers";
import { DispatchNewOrder } from "./pages/DispatchNewOrder";
import { DispatchOrders } from "./pages/DispatchOrders";
import { BranchBoard } from "./pages/BranchBoard";
import { DispatchOrderSlip } from "./pages/DispatchOrderSlip";
import { DispatchHome, DispatchShell } from "./DispatchShell";
import { dispatchUrl, isDispatchHost } from "./hosts";
import { Loading } from "./ui";
import { LangProvider } from "./i18n";
import "./styles.css";
import "./phone.css";
import { usePhoneTableLabels } from "./phoneTables";

/** Restaurant home: the first branch's menu, where most day-to-day work happens. */
function Home() {
  const { brands, branches } = useOrg();
  let remembered: { branchId?: string } = {};
  try {
    remembered = JSON.parse(localStorage.getItem("menu-manager:place") ?? "{}");
  } catch {
    /* nothing remembered */
  }
  const branch = branches.find((b) => b.id === remembered.branchId) ?? branches[0];
  if (branch) return <Navigate to={`/branches/${branch.id}/menu`} replace />;
  if (brands[0]) return <Navigate to={`/brands/${brands[0].id}/catalog`} replace />;
  return null;
}

/** The dashboard's old console address sends people to the console's own address, where there is one. */
function DispatchMoved() {
  const { branchId = "" } = useParams();
  const href = dispatchUrl(`/branches/${encodeURIComponent(branchId)}`);
  useEffect(() => {
    if (href) window.location.replace(href);
  }, [href]);
  return href ? <Loading /> : <Dispatch />;
}

/** dispatch.crumblabs.app: only the Dispatcher Console. Signing in uses the same accounts as the dashboard. */
function DispatchApp() {
  const { me, loading } = useSession();
  const location = useLocation();
  usePhoneTableLabels();
  if (loading) return <main className="page"><Loading /></main>;
  return (
    <Routes>
      <Route path="/sign-in" element={me ? <Navigate to="/" replace /> : <SignIn />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      {me && <Route path="/branches/:branchId/board" element={<BranchBoard />} />}
      {me ? (
        <Route element={<DispatchShell />}>
          <Route path="/" element={<DispatchHome />} />
          <Route path="/branches/:branchId" element={<Dispatch />} />
          <Route path="/branches/:branchId/drivers" element={<DispatchDrivers />} />
          <Route path="/branches/:branchId/cod" element={<DispatchCod />} />
          <Route path="/branches/:branchId/orders" element={<DispatchOrders />} />
          <Route path="/branches/:branchId/orders/new" element={<DispatchNewOrder />} />
          <Route path="/branches/:branchId/orders/:orderId" element={<DispatchOrderSlip />} />
          <Route path="/branches/:branchId/orders/:orderId/edit" element={<DispatchNewOrder />} />
          <Route path="/branches/:branchId/zones" element={<DispatchZones mode="operate" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      ) : (
        <Route path="*" element={<Navigate to="/sign-in" replace state={{ from: location.pathname }} />} />
      )}
    </Routes>
  );
}

function App() {
  if (isDispatchHost()) return <DispatchApp />;
  return <DashboardApp />;
}

function DashboardApp() {
  const { me, loading } = useSession();
  const location = useLocation();
  usePhoneTableLabels();
  if (loading) return <main className="page"><Loading /></main>;

  const publicRoutes = (
    <>
      <Route path="/sign-in" element={me ? <Navigate to="/" replace /> : <SignIn />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/accept-invite" element={<AcceptInvite />} />
    </>
  );

  if (!me) {
    return (
      <Routes>
        {publicRoutes}
        <Route path="*" element={<Navigate to="/sign-in" replace state={{ from: location.pathname }} />} />
      </Routes>
    );
  }

  // A platform admin viewing an organization under support access gets the restaurant screens, read-only.
  if (me.user.kind === "platform" && !me.support) {
    return (
      <Routes>
        {publicRoutes}
        <Route element={<ConsoleShell />}>
          <Route path="/console" element={<Organizations />} />
          <Route path="/console/organizations/:orgId" element={<OrganizationDetail />} />
          <Route path="/console/admins" element={<Admins />} />
          <Route path="/console/analytics" element={<PlatformAnalytics />} />
          <Route path="/console/operations" element={<Operations />} />
          <Route path="/console/suggestions" element={<PlatformSuggestions />} />
          <Route path="/console/analytics/brands/:brandId" element={<PlaceAnalytics base="/console/analytics" />} />
          <Route path="/console/analytics/branches/:branchId" element={<PlaceAnalytics base="/console/analytics" />} />
          <Route path="/account" element={<Account />} />
          <Route path="/notifications" element={<Notifications />} />
        </Route>
        <Route path="*" element={<Navigate to="/console" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      {publicRoutes}
      {/* Full screen, for a tablet at the pass. */}
      <Route path="/branches/:branchId/board" element={<BranchBoard />} />
      <Route element={<RestaurantShell />}>
        <Route path="/" element={<Home />} />
        <Route path="/brands/:brandId/catalog" element={<Catalog />} />
        <Route path="/brands/:brandId/import" element={<Import />} />
        <Route path="/brands/:brandId/export" element={<Export />} />
        <Route path="/brands/:brandId/menus" element={<Menus />} />
        <Route path="/brands/:brandId/offers" element={<Promotions />} />
        <Route path="/brands/:brandId/design" element={<Design />} />
        <Route path="/brands/:brandId/banners" element={<Banners />} />
        <Route path="/brands/:brandId/branding" element={<BrandKitPage />} />
        <Route path="/brands/:brandId/bulk" element={<Bulk />} />
        <Route path="/brands/:brandId/delivery-prices" element={<DeliveryPrices />} />
        <Route path="/brands/:brandId/translations" element={<Translations />} />
        <Route path="/brands/:brandId/branches" element={<Branches />} />
        <Route path="/brands/:brandId/publish" element={<PublishAll />} />
        <Route path="/brands/:brandId/history" element={<CatalogHistory />} />
        <Route path="/brands/:brandId/compare" element={<Compare />} />
        <Route path="/branches/:branchId/menu" element={<BranchMenu />} />
        <Route path="/branches/:branchId/overrides" element={<Overrides />} />
        <Route path="/branches/:branchId/schedule" element={<MenuHours />} />
        <Route path="/branches/:branchId/publish" element={<Publish />} />
        <Route path="/branches/:branchId/qr" element={<QrCodes />} />
        <Route path="/branches/:branchId/history" element={<BranchHistory />} />
        <Route path="/branches/:branchId/dispatch" element={<DispatchMoved />} />
        <Route path="/branches/:branchId/dispatch/drivers" element={<DispatchDrivers />} />
        <Route path="/branches/:branchId/zones" element={<DispatchZones mode="setup" />} />
        <Route path="/approvals" element={<Approvals />} />
        <Route path="/approvals/:id" element={<ApprovalDetail />} />
        <Route path="/team" element={<Team />} />
        <Route path="/places" element={<Places />} />
        <Route path="/audit" element={<Audit />} />
        <Route path="/loyalty" element={<Loyalty />} />
        <Route path="/analytics" element={<AnalyticsHome />} />
        <Route path="/analytics/brands/:brandId" element={<PlaceAnalytics base="/analytics" />} />
        <Route path="/analytics/branches/:branchId" element={<PlaceAnalytics base="/analytics" />} />
        <Route path="/account" element={<Account />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

// Date and time fields open their calendar from a click anywhere on the field, not only its icon.
// The field looks the same, and typing into it still works.
const PICKER_TYPES = new Set(["date", "datetime-local", "time", "month", "week"]);
document.addEventListener("click", (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || !PICKER_TYPES.has(el.type) || el.disabled || el.readOnly) return;
  try {
    el.showPicker();
  } catch {
    // Older browsers, or the picker is already open: the field still works as before.
  }
});

if (isDispatchHost()) document.title = "Crumb Dispatch";

installDialogFocus();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Everything below is drawn again in the chosen language when it changes. */}
    <LangProvider>
      {() => (
        <BrowserRouter>
          <SessionProvider>
            <ConfirmProvider>
              <App />
            </ConfirmProvider>
          </SessionProvider>
        </BrowserRouter>
      )}
    </LangProvider>
  </StrictMode>,
);
