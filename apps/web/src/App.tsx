import { useEffect, useState } from "react";
import Admin from "./Admin";
import Billing from "./Billing";
import BrandLogo from "./BrandLogo";
import Files from "./Files";
import Landing from "./Landing";
import Overview from "./Overview";
import Search from "./Search";
import {
  checkHealth,
  clearStoredAuth,
  getMe,
  getStoredToken,
  getStoredUser,
  onUnauthorized,
  type AuthUser,
  type Health,
} from "./api";

type NavItem = "overview" | "files" | "search" | "billing" | "admin";

function isDashboardPath(pathname: string): boolean {
  return pathname === "/dashboard" || pathname.startsWith("/dashboard/");
}

export default function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser());
  const [checkingAuth, setCheckingAuth] = useState(() => Boolean(getStoredToken()));
  const [nav, setNav] = useState<NavItem>("overview");
  const [health, setHealth] = useState<Health | null>(null);
  const [serverDown, setServerDown] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);

  async function refreshHealth() {
    setCheckingHealth(true);
    const result = await checkHealth();
    setHealth(result);
    setServerDown(result === null);
    setCheckingHealth(false);
  }

  function navigate(to: string) {
    if (window.location.pathname === to) return;
    window.history.pushState({}, "", to);
    setPath(to);
    window.scrollTo({ top: 0 });
  }

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    onUnauthorized(() => {
      setUser(null);
      setNav("overview");
      navigate("/");
    });

    const token = getStoredToken();
    if (!token) {
      setCheckingAuth(false);
      return;
    }

    getMe()
      .then(({ user: me }) => setUser(me))
      .catch(() => {})
      .finally(() => setCheckingAuth(false));
  }, []);

  useEffect(() => {
    let active = true;
    const run = async () => {
      const result = await checkHealth();
      if (!active) return;
      setHealth(result);
      setServerDown(result === null);
    };
    void run();
    const timer = window.setInterval(() => void run(), 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  function handleLogin(loggedIn: AuthUser) {
    setUser(loggedIn);
    navigate("/dashboard");
  }

  function signOut() {
    clearStoredAuth();
    setUser(null);
    setNav("overview");
    navigate("/");
  }

  const serverBanner = serverDown ? (
    <div
      role="alert"
      style={{
        background: "var(--color-signal-magenta)",
        color: "var(--color-paper-white)",
        padding: "10px 16px",
        fontSize: 13,
        fontWeight: 500,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexWrap: "wrap",
        gap: 12,
        textAlign: "center",
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <span
          className="anim-pulse-dot"
          style={{ width: 8, height: 8, borderRadius: "999px", background: "var(--color-paper-white)", flexShrink: 0 }}
        />
        <span>Our servers are down currently — sign-in and live workspace features are unavailable. Please try again later.</span>
      </span>
      <button
        onClick={() => void refreshHealth()}
        disabled={checkingHealth}
        style={{
          height: 26,
          padding: "0 10px",
          borderRadius: "var(--r-sm)",
          border: "1px solid rgba(255,255,255,0.65)",
          background: "transparent",
          color: "var(--color-paper-white)",
          fontFamily: "var(--f-sans)",
          fontSize: 12,
          fontWeight: 500,
          cursor: checkingHealth ? "default" : "pointer",
          opacity: checkingHealth ? 0.7 : 1,
        }}
      >
        {checkingHealth ? "Checking..." : "Retry"}
      </button>
    </div>
  ) : null;

  if (checkingAuth) {
    return (
      <>
        {serverBanner}
        <div style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--color-paper-white)",
          color: "var(--color-slate-muted)",
          fontSize: 14,
        }}>
          Loading session...
        </div>
      </>
    );
  }

  if (!isDashboardPath(path) || !user) {
    return (
      <>
        {serverBanner}
        <Landing
          user={user}
          serverDown={serverDown}
          onLogin={handleLogin}
          onOpenDashboard={() => navigate("/dashboard")}
          onSignOut={signOut}
        />
      </>
    );
  }

  const isAdmin = user.role === "admin";
  const tabs: { id: NavItem; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "files", label: "My Files" },
    { id: "search", label: "Search & Ask" },
    { id: "billing", label: "Billing" },
    ...(isAdmin ? [{ id: "admin" as const, label: "Infrastructure" }] : []),
  ];

  return (
    <div style={{
      minHeight: "100vh",
      display: "flex",
      flexDirection: "column",
      background: "var(--color-soft-canvas)",
      color: "var(--color-ux-black)",
    }}>
      {serverBanner}
      <header style={{
        position: "sticky",
        top: 0,
        zIndex: 40,
        background: "var(--color-paper-white)",
        borderBottom: "1px solid var(--color-steel-border)",
      }}>
        <div className="app-header-inner">
          <div className="app-brand-nav">
            <button
              onClick={() => navigate("/")}
              style={{ background: "transparent", border: "none", cursor: "pointer", padding: 0, flexShrink: 0 }}
              title="Back to landing page"
            >
              <BrandLogo />
            </button>

            <nav className="app-nav">
              {tabs.map((tab) => {
                const active = nav === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setNav(tab.id)}
                    style={{
                      height: 34,
                      padding: "0 14px",
                      borderRadius: "var(--r-md)",
                      border: active ? "1px solid var(--color-ux-black)" : "1px solid transparent",
                      background: active
                        ? tab.id === "admin"
                          ? "var(--color-hiring-lime)"
                          : "var(--color-ux-black)"
                        : "transparent",
                      color: active
                        ? tab.id === "admin"
                          ? "var(--color-ux-black)"
                          : "var(--color-paper-white)"
                        : "var(--color-slate-muted)",
                      fontFamily: "var(--f-sans)",
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="app-user-bar">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {user.picture ? (
                <img
                  src={user.picture}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  style={{ width: 28, height: 28, borderRadius: "var(--r-full)", objectFit: "cover", flexShrink: 0 }}
                />
              ) : (
                <span style={{
                  width: 28,
                  height: 28,
                  borderRadius: "var(--r-full)",
                  background: "var(--color-ux-black)",
                  color: "var(--color-paper-white)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 12,
                  fontWeight: 600,
                  flexShrink: 0,
                }}>
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="app-user-name" style={{ fontSize: 13, fontWeight: 500 }}>{user.name}</span>
              <span style={{
                fontSize: 11,
                fontFamily: "var(--f-mono)",
                padding: "2px 8px",
                borderRadius: "var(--r-full)",
                background: isAdmin ? "var(--color-hiring-lime)" : "var(--color-mist-blue)",
                border: "1px solid var(--color-steel-border)",
                color: "var(--color-ux-black)",
                whiteSpace: "nowrap",
              }}>
                {user.role}
              </span>
            </div>

            <button
              onClick={() => navigate("/")}
              className="ux-btn-secondary"
              style={{ height: 32, padding: "0 10px", fontSize: 12, whiteSpace: "nowrap" }}
            >
              Home
            </button>
            <button
              onClick={signOut}
              className="ux-btn-secondary"
              style={{ height: 32, padding: "0 10px", fontSize: 12, whiteSpace: "nowrap" }}
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="app-main">
        {nav === "overview" && (
          <Overview user={user} health={health} onOpenFiles={() => setNav("files")} />
        )}
        {nav === "files" && <Files />}
        {nav === "search" && <Search user={user} />}
        {nav === "billing" && <Billing />}
        {nav === "admin" && isAdmin && <Admin />}
      </main>

      <footer style={{
        borderTop: "1px solid var(--color-drafting-line)",
        background: "var(--color-paper-white)",
        padding: "16px",
      }}>
        <div style={{
          maxWidth: 1080,
          margin: "0 auto",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          fontSize: 12,
          color: "var(--color-cool-grey)",
        }}>
          <span style={{ wordBreak: "break-word" }}>DBNodesFS · Workspace <code style={{ fontFamily: "var(--f-mono)" }}>{user.workspaceId}</code></span>
          <span>Coordinator {health?.status === "ok" ? "online" : "offline"}</span>
        </div>
      </footer>
    </div>
  );
}
