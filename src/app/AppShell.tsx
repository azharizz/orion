import { useCallback } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { BookOpenText, Database, Flag, Home, ShieldCheck } from "lucide-react";
import { BookArt } from "../components/visual/BookArt";
import { useOrion } from "./AppContext";

const navItems = [
  { to: "/app", label: "Learn", icon: Home, end: true },
  { to: "/app/mission", label: "Practice", icon: BookOpenText },
  { to: "/app/passport", label: "Passport", icon: Flag },
  { to: "/app/memory", label: "Memory", icon: Database },
];

const routeLabels: Record<string, string> = {
  "/app": "Next mission",
  "/app/mission": "Practice",
  "/app/review": "Evidence review",
  "/app/return": "Return signal",
  "/app/passport": "Passport",
  "/app/memory": "Memory controls",
  "/app/counterfactual": "Counterfactual",
};

function getRouteLabel(pathname: string) {
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  return routeLabels[normalizedPath] ?? "Workspace";
}

export function AppShell() {
  const { snapshot } = useOrion();
  const location = useLocation();
  const routeLabel = getRouteLabel(location.pathname);
  const focusMain = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    node.focus({ preventScroll: true });
    const resetScroll = () => {
      if (typeof navigator === "undefined" || !/jsdom/i.test(navigator.userAgent)) {
        const root = document.documentElement;
        const previousBehavior = root.style.scrollBehavior;
        root.style.scrollBehavior = "auto";
        window.scrollTo({ top: 0, left: 0, behavior: "auto" });
        root.scrollTop = 0;
        document.body.scrollTop = 0;
        root.style.scrollBehavior = previousBehavior;
      }
    };
    resetScroll();
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => window.requestAnimationFrame(resetScroll));
    }
  }, []);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="app-header">
        <Link className="brand-lockup" to="/" aria-label="Orion landing page">
          <BookArt className="app-header__brand-art" decorative />
          <span className="brand-lockup__name">Orion</span>
          <span className="brand-lockup__descriptor">teach-back memory</span>
        </Link>
        <div className="app-header__right">
          <span className="mode-badge" title={snapshot.mode.description}>
            <span aria-hidden="true" className="mode-badge__dot" />
            <span className="mode-badge__label">{snapshot.mode.label}</span>
          </span>
          <Link className="header-link" to="/">Landing</Link>
        </div>
      </header>
      <p aria-atomic="true" aria-live="polite" className="sr-only">Orion workspace: {routeLabel}</p>
      <div className="app-layout">
        <aside className="app-sidebar" aria-label="Orion workspace navigation">
          <div className="sidebar-intro">
            <span className="orion-kicker">Memory field / 01</span>
            <p>One explanation. One gap. A different next question.</p>
          </div>
          <nav aria-label="Workspace pages" className="workspace-nav">
            {navItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink aria-label={label} className={({ isActive }) => `workspace-nav__link${isActive ? " is-active" : ""}`} end={end} key={to} title={label} to={to}>
                <Icon aria-hidden="true" size={16} strokeWidth={1.5} />
                <span className="workspace-nav__link-label">{label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="sidebar-memory">
            <div className="sidebar-memory__top"><ShieldCheck aria-hidden="true" size={15} /><span>Memory policy</span></div>
            <strong>{snapshot.memoryState === "none" ? "No active gap" : `${snapshot.memoryState} gap`}</strong>
            <p>Only confirmed, searchable memories can change a future mission.</p>
          </div>
          <div className="sidebar-footer">
            <span>learner / {snapshot.learnerId}</span>
            <span>session / {snapshot.sessionId}</span>
          </div>
        </aside>
        <main aria-label={`${routeLabel} page`} className="app-main" id="main-content" key={`${location.key}:${snapshot.restartCount}`} ref={focusMain} tabIndex={-1}><Outlet /></main>
      </div>
    </div>
  );
}
