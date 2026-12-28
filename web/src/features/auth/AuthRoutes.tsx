import { LoaderCircle, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import AdminPage from "../../pages/AdminPage";
import ForbiddenPage from "../../pages/ForbiddenPage";
import LoginPage from "../../pages/LoginPage";
import LibraryPage from "../../pages/LibraryPage";
import SetupPage from "../../pages/SetupPage";
import { useAuth, type AuthState } from "./AuthProvider";

type SettledAuthStatus = Exclude<AuthState["status"], "loading" | "error">;

const HOME_PATHS: Record<SettledAuthStatus, string> = {
  uninitialized: "/setup",
  anonymous: "/login",
  authenticated: "/library",
};

function AuthLoadingScreen() {
  return (
    <main className="placeholder-shell" data-testid="auth-loading" aria-busy="true">
      <section
        className="placeholder-card auth-status-card"
        role="status"
        aria-live="polite"
      >
        <span className="placeholder-icon auth-loading-icon" aria-hidden="true">
          <LoaderCircle size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>正在检查系统状态…</h1>
        <p className="placeholder-hint">正在读取当前登录状态，请稍候。</p>
      </section>
    </main>
  );
}

function AuthBootErrorScreen({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <main className="placeholder-shell" data-testid="boot-error">
      <section className="placeholder-card auth-status-card" role="alert">
        <span className="placeholder-icon auth-error-icon" aria-hidden="true">
          <RefreshCw size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>无法加载登录状态</h1>
        <p>{message}</p>
        <button type="button" className="retry-button" onClick={onRetry}>
          <RefreshCw size={16} aria-hidden="true" />
          重试
        </button>
      </section>
    </main>
  );
}

function AuthGate({
  allowed,
  children,
}: {
  allowed: SettledAuthStatus;
  children: ReactNode;
}) {
  const { state, retryBoot } = useAuth();

  if (state.status === "loading") return <AuthLoadingScreen />;
  if (state.status === "error") {
    return <AuthBootErrorScreen message={state.message} onRetry={retryBoot} />;
  }
  if (state.status !== allowed) {
    return <Navigate to={HOME_PATHS[state.status]} replace />;
  }
  return <>{children}</>;
}

function HomeRedirect() {
  const { state, retryBoot } = useAuth();

  if (state.status === "loading") return <AuthLoadingScreen />;
  if (state.status === "error") {
    return <AuthBootErrorScreen message={state.message} onRetry={retryBoot} />;
  }
  return <Navigate to={HOME_PATHS[state.status]} replace />;
}

function RootGate({ children }: { children: ReactNode }) {
  const { state } = useAuth();

  if (state.status !== "authenticated") return null;
  if (state.admin.role !== "root") return <ForbiddenPage />;
  return <>{children}</>;
}

/**
 * 路由守卫只负责体验与导航；真正的权限仍由服务端每次请求重新校验会话。
 * 任何未知路径都按当前认证状态送回唯一允许的入口，未初始化时不会露出登录或资料库。
 */
export function AuthRoutes() {
  return (
    <Routes>
      <Route
        path="/setup"
        element={
          <AuthGate allowed="uninitialized">
            <SetupPage />
          </AuthGate>
        }
      />
      <Route
        path="/login"
        element={
          <AuthGate allowed="anonymous">
            <LoginPage />
          </AuthGate>
        }
      />
      <Route
        path="/library"
        element={
          <AuthGate allowed="authenticated">
            <LibraryPage />
          </AuthGate>
        }
      />
      <Route
        path="/admin"
        element={
          <AuthGate allowed="authenticated">
            <RootGate>
              <AdminPage />
            </RootGate>
          </AuthGate>
        }
      />
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
  );
}
