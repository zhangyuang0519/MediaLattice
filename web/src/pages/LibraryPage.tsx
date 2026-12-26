import { Library, LogOut } from "lucide-react";
import { useState } from "react";
import { ApiError } from "../api/client";
import { useAuth } from "../features/auth/AuthProvider";

function roleLabel(role: "root" | "subadmin"): string {
  return role === "root" ? "root 管理员" : "子管理员";
}

/** AUTH-10 已认证后的资料库落点；资料库主体功能将在 LIB 阶段接入。 */
export default function LibraryPage() {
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

  return (
    <div className="library-shell">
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

      <main className="library-main" data-testid="library-page">
        {logoutError ? (
          <p className="library-error" role="alert">
            {logoutError}
          </p>
        ) : null}
        <section className="library-welcome">
          <span className="placeholder-icon" aria-hidden="true">
            <Library size={30} strokeWidth={1.8} />
          </span>
          <p className="placeholder-eyebrow">共享资料库</p>
          <h1>资料库</h1>
          <p>欢迎，{admin.displayName}。这里将展示所有管理员共享的文件。</p>
          <p className="placeholder-hint">资料库的浏览、上传与归档功能将按计划逐步接入。</p>
        </section>
      </main>
    </div>
  );
}
