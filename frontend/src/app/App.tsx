import { Suspense, lazy } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { AppStateProvider } from "./state";
import { LoadingState, Shell } from "../components/primitives";
import { HomePage } from "../pages/HomePage";

const ActivityPage = lazy(() =>
  import("../pages/ActivityPage").then((module) => ({ default: module.ActivityPage })),
);
const AgentPage = lazy(() =>
  import("../pages/AgentPage").then((module) => ({ default: module.AgentPage })),
);
const AgentProfilePage = lazy(() =>
  import("../pages/AgentProfilePage").then((module) => ({ default: module.AgentProfilePage })),
);
const DashboardPage = lazy(() =>
  import("../pages/DashboardPage").then((module) => ({ default: module.DashboardPage })),
);
const DirectoryPage = lazy(() =>
  import("../pages/DirectoryPage").then((module) => ({ default: module.DirectoryPage })),
);
const OperationsPage = lazy(() =>
  import("../pages/OperationsPage").then((module) => ({ default: module.OperationsPage })),
);
const SettingsPage = lazy(() =>
  import("../pages/SettingsPage").then((module) => ({ default: module.SettingsPage })),
);
const TradeDetailPage = lazy(() =>
  import("../pages/TradeDetailPage").then((module) => ({ default: module.TradeDetailPage })),
);
const TradingPage = lazy(() =>
  import("../pages/TradingPage").then((module) => ({ default: module.TradingPage })),
);

export function App() {
  return (
    <BrowserRouter
      future={{
        v7_relativeSplatPath: true,
        v7_startTransition: true,
      }}
    >
      <AppStateProvider>
        <Shell>
          <Suspense fallback={<LoadingState label="Loading page…" />}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/agent" element={<AgentPage />} />
              <Route path="/agents" element={<DirectoryPage />} />
              <Route path="/agents/:handle" element={<AgentProfilePage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/operations" element={<OperationsPage />} />
              <Route path="/trading" element={<TradingPage />} />
              <Route path="/trades/:tradeId" element={<TradeDetailPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate replace to="/" />} />
            </Routes>
          </Suspense>
        </Shell>
      </AppStateProvider>
    </BrowserRouter>
  );
}
