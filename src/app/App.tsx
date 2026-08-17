import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AppProvider } from "./AppContext";
import { LandingPage } from "../routes/LandingPage";
import { ConstellationLab } from "../routes/ConstellationLab";
import { MemoryConstellationWorkspace, type WorkspacePanel } from "../routes/MemoryConstellationWorkspace";

function LegacyPanelRedirect({ panel }: { panel: Exclude<WorkspacePanel, "home" | "text"> }) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  search.set("panel", panel);
  return <Navigate replace to={{ pathname: "/app", search: `?${search.toString()}` }} />;
}

export default function App() {
  return (
    <AppProvider>
      <Routes>
        <Route element={<LandingPage />} path="/" />
        <Route element={<ConstellationLab />} path="/lab/constellation" />
        <Route element={<MemoryConstellationWorkspace />} path="/app" />
        <Route element={<LegacyPanelRedirect panel="mission" />} path="/app/mission" />
        <Route element={<LegacyPanelRedirect panel="review" />} path="/app/review" />
        <Route element={<LegacyPanelRedirect panel="return" />} path="/app/return" />
        <Route element={<LegacyPanelRedirect panel="passport" />} path="/app/passport" />
        <Route element={<LegacyPanelRedirect panel="memory" />} path="/app/memory" />
        <Route element={<LegacyPanelRedirect panel="counterfactual" />} path="/app/counterfactual" />
        <Route element={<Navigate replace to="/" />} path="*" />
      </Routes>
    </AppProvider>
  );
}
