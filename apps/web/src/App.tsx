import { useEffect, useState } from "react";
import Admin from "./Admin";
import Billing from "./Billing";
import BrandLogo from "./BrandLogo";
import Files from "./Files";
import Landing from "./Landing";
import Overview from "./Overview";
import Search from "./Search";
import {
  api,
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
    if (!user) return;
    api<Health>("/health").then(setHealth).catch(() => setHealth(null));
  }, [user]);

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

  if (checkingAuth) {
    return (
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
    );
  }

  if (!isDashboardPath(path) || !user) {
    return (
      <Landing
        user={user}
        onLogin={handleLogin}
        onOpenDashboard={() => navigate("/dashboard")}
        onSignOut={signOut}
      />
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
      <header style={{
        position: "sticky",
        top: 0,
        zIndex: 40,
        background: "var(--color-paper-white)",
        borderBottom: "1px solid var(--color-steel-border)",
      }}>
        <div style={{
          maxWidth: 1080,
          margin: "0 auto",
          padding: "0 24px",
          height: 64,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
            <button
              onClick={() => navigate("/")}
              style={{ background: "transparent", border: "none", cursor: "pointer", padding: 0 }}
              title="Back to landing page"
            >
              <BrandLogo />
            </button>

            <nav style={{ display: "flex", alignItems: "center", gap: 6 }}>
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
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {user.picture ? (
                <img
                  src={user.picture}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  style={{ width: 28, height: 28, borderRadius: "var(--r-full)", objectFit: "cover" }}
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
                }}>
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span style={{ fontSize: 13, fontWeight: 500 }}>{user.name}</span>
              <span style={{
                fontSize: 11,
                fontFamily: "var(--f-mono)",
                padding: "2px 8px",
                borderRadius: "var(--r-full)",
                background: isAdmin ? "var(--color-hiring-lime)" : "var(--color-mist-blue)",
                border: "1px solid var(--color-steel-border)",
                color: "var(--color-ux-black)",
              }}>
                {user.role}
              </span>
            </div>

            <button
              onClick={() => navigate("/")}
              className="ux-btn-secondary"
              style={{ height: 32, padding: "0 10px", fontSize: 12 }}
            >
              Home
            </button>
            <button
              onClick={signOut}
              className="ux-btn-secondary"
              style={{ height: 32, padding: "0 10px", fontSize: 12 }}
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main style={{
        flex: 1,
        width: "100%",
        maxWidth: 1080,
        margin: "0 auto",
        padding: "32px 24px 48px",
      }}>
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
        padding: "16px 24px",
      }}>
        <div style={{
          maxWidth: 1080,
          margin: "0 auto",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: 12,
          color: "var(--color-cool-grey)",
        }}>
          <span>DBNodesFS · Workspace <code style={{ fontFamily: "var(--f-mono)" }}>{user.workspaceId}</code></span>
          <span>Coordinator {health?.status === "ok" ? "online" : "offline"}</span>
        </div>
      </footer>
    </div>
  );
}
