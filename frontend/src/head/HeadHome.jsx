import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Tabs, useLoad } from "../ui";
import { getLocationRequests } from "../api/admin";
import PlanPage from "./PlanPage";
import PeoplePage from "./PeoplePage";
import VansPage from "./VansPage";
import DocumentsReviewPage from "./DocumentsReviewPage";
import LeavesPage from "./LeavesPage";
import SettingsPage from "./SettingsPage";

/* Head area: the daily plan (main screen) and the admin pages (contract section 7). */
const TABS = [
  { to: "/head", label: "Daily plan", end: true },
  { to: "/head/people", label: "People" },
  { to: "/head/vans", label: "Vans" },
  { to: "/head/documents", label: "Documents" },
  { to: "/head/leaves", label: "Leaves" },
];

export default function HeadHome() {
  // People shows how many home location requests are waiting (refreshed on each page change).
  const { pathname } = useLocation();
  const requests = useLoad(() => getLocationRequests("pending"), [pathname]);
  const items = TABS.map((t) => (t.to === "/head/people" ? { ...t, badge: requests.data?.length || 0 } : t));
  return (
    <>
      <Tabs items={items} label="Head pages" />
      <Routes>
        <Route index element={<PlanPage />} />
        <Route path="people" element={<PeoplePage />} />
        <Route path="vans" element={<VansPage />} />
        <Route path="documents" element={<DocumentsReviewPage />} />
        <Route path="leaves" element={<LeavesPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/head" replace />} />
      </Routes>
    </>
  );
}
