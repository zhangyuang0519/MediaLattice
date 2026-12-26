import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { fetchCurrentAdmin, fetchSetupStatus, logoutAdmin, type Admin } from "../../api/auth";
import { ApiError, onUnauthorized } from "../../api/client";

export type AuthState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "uninitialized" }
  | { readonly status: "anonymous" }
  | { readonly status: "authenticated"; readonly admin: Admin };

export interface AuthContextValue {
  readonly state: AuthState;
  /** 启动检查失败后重新读取初始化状态与当前用户。 */
  retryBoot: () => void;
  /** 登录或首次初始化成功后，使用服务端返回的安全管理员资料进入资料库。 */
  acceptAdmin: (admin: Admin) => void;
  /** 退出当前会话；服务端返回 401 时由全局 401 通知清空状态。 */
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function safeErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "加载登录状态失败，请稍后重试";
}

/**
 * 认证引导必须顺序执行：先确认是否已初始化，只有已初始化才用 Cookie 读取当前用户。
 * 这样未初始化时不会发出不必要的 /auth/me 请求，也不会在未知状态下渲染受保护页面。
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const [bootAttempt, setBootAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    const boot = async (): Promise<void> => {
      try {
        const setup = await fetchSetupStatus();
        if (cancelled) return;
        if (!setup.initialized) {
          setState({ status: "uninitialized" });
          return;
        }

        try {
          const admin = await fetchCurrentAdmin();
          if (cancelled) return;
          setState({ status: "authenticated", admin });
        } catch (error) {
          if (cancelled) return;
          if (error instanceof ApiError && error.status === 401) {
            setState({ status: "anonymous" });
            return;
          }
          setState({ status: "error", message: safeErrorMessage(error) });
        }
      } catch (error) {
        if (cancelled) return;
        setState({ status: "error", message: safeErrorMessage(error) });
      }
    };

    void boot();
    return () => {
      cancelled = true;
    };
  }, [bootAttempt]);

  useEffect(
    () =>
      onUnauthorized(() => {
        // 启动阶段的 401 由 boot 自己处理，避免在初始化状态尚未确认时闪现登录页。
        setState((previous) =>
          previous.status === "authenticated" ? { status: "anonymous" } : previous,
        );
      }),
    [],
  );

  const retryBoot = useCallback(() => {
    setState({ status: "loading" });
    setBootAttempt((attempt) => attempt + 1);
  }, []);

  const acceptAdmin = useCallback((admin: Admin) => {
    setState({ status: "authenticated", admin });
  }, []);

  const logout = useCallback(async () => {
    await logoutAdmin();
    setState({ status: "anonymous" });
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ state, retryBoot, acceptAdmin, logout }),
    [state, retryBoot, acceptAdmin, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth 必须在 AuthProvider 内使用");
  return value;
}
