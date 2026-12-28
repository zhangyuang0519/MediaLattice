import { Library, LogOut, ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import type { AdminRole } from "../api/auth";
import { ApiError } from "../api/client";
import { useAuth } from "../features/auth/AuthProvider";

export type AppSection = "library" | "admin";

export function roleLabel(role: AdminRole): string {
  return role === "root" ? "root 管理员" : "子管理员";
}

/**
 * 已认证页面的公共外壳：品牌、账户信息、退出与角色相关侧栏导航。
 * 这里隐藏管理员入口只影响界面；/api/admins 的权限始终由服务端独立校验。
 */
export default function AppShell({
  active,
  children,
}: {
  active: AppSection;
  children: ReactNode;
}) {
  const { state, logout } = useAuth();
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  if (state.status !== "authenticated") return null;
  const { admin } = state;

  const handleLogout = async (): Promise<void> => {
    setLogoutError(null);
    setIsLoggingOut(true);
    try {
      await logout();
    } catch (error) {
      // 会话已失效时，全局 401 通知已把用户送回登录页。
      if (error instanceof ApiError && error.status === 401) return;
      setLogoutError(
        error instanceof ApiError ? error.message : "退出失败，请稍后重试",
      );
      setIsLoggingOut(false);
    }
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
    isActive ? "app-nav-link app-nav-link-active" : "app-nav-link";

  return (
    <div className="library-shell app-shell" data-testid="app-shell" data-section={active}>
      <header className="library-header">
        <div className="library-brand">
          <span className="library-brand-icon" aria-hidden="true">
            <Library size={22} strokeWidth={1.9} />
          </span>
          <span className="library-brand-text">
            <strong>MediaLattice</strong>
            <span>媒体与文档归档系统</span>
          </span>
        </div>
        <div className="library-account">
          <span className="library-account-name">{admin.displayName}</span>
          <span className="library-account-role">{roleLabel(admin.role)}</span>
          <button
            type="button"
            className="library-logout"
            onClick={() => void handleLogout()}
            disabled={isLoggingOut}
          >
            <LogOut size={16} aria-hidden="true" />
            {isLoggingOut ? "正在退出…" : "退出登录"}
          </button>
        </div>
      </header>

      <div className="app-body">
        <aside className="app-sidebar" data-testid="app-sidebar" aria-label="侧栏导航">
          <nav className="app-nav" aria-label="主导航">
            <NavLink to="/library" end className={navLinkClass}>
              <Library size={18} aria-hidden="true" />
              <span>资料库</span>
            </NavLink>
            {admin.role === "root" ? (
              <NavLink to="/admin" end className={navLinkClass}>
                <ShieldCheck size={18} aria-hidden="true" />
                <span>管理员</span>
              </NavLink>
            ) : null}
          </nav>
        </aside>

        <div className="app-main">
          {logoutError ? (
            <div className="app-status-region">
              <p className="library-error" role="alert">
                {logoutError}
              </p>
            </div>
          ) : null}
          {children}
        </div>
      </div>
    </div>
  );
}
