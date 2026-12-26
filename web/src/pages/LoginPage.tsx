import { LoaderCircle, LogIn } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { loginAdmin } from "../api/auth";
import { ApiError, isRecord } from "../api/client";
import { useAuth } from "../features/auth/AuthProvider";

function readField(form: HTMLFormElement, name: string): string {
  const value = new FormData(form).get(name);
  return typeof value === "string" ? value : "";
}

function clearPassword(form: HTMLFormElement): void {
  const control = form.elements.namedItem("password");
  if (control instanceof HTMLInputElement) control.value = "";
}

function focusField(form: HTMLFormElement, name: string): void {
  const control = form.elements.namedItem(name);
  if (control instanceof HTMLInputElement) control.focus();
}

function loginErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "登录失败，请稍后重试";
  const details = error.details;
  if (
    error.code === "LOGIN_RATE_LIMITED" &&
    isRecord(details) &&
    typeof details.retryAfterSeconds === "number" &&
    Number.isFinite(details.retryAfterSeconds) &&
    details.retryAfterSeconds > 0
  ) {
    const seconds = Math.ceil(details.retryAfterSeconds);
    return `${error.message}（约 ${seconds} 秒后可重试）`;
  }
  return error.message;
}

/** 管理员用户名 + 密码登录；成功进入共享资料库，失败只显示服务端的安全中文提示。 */
export default function LoginPage() {
  const { acceptAdmin } = useAuth();
  const formRef = useRef<HTMLFormElement>(null);
  const submittingRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submittingRef.current) return;
    const form = formRef.current;
    if (!form) return;

    setError(null);
    const username = readField(form, "username").trim();
    const password = readField(form, "password");
    if (username.length === 0) {
      setError("请输入用户名和密码");
      focusField(form, "username");
      return;
    }
    if (password.length === 0) {
      setError("请输入用户名和密码");
      focusField(form, "password");
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      const admin = await loginAdmin({ username, password });
      form.reset();
      acceptAdmin(admin);
    } catch (caught) {
      // 失败后只保留用户名，密码不会回填/留在输入框中；提示文本不包含密码。
      clearPassword(form);
      setError(loginErrorMessage(caught));
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <main className="placeholder-shell" data-testid="login-page">
      <section className="placeholder-card auth-card">
        <span className="placeholder-icon" aria-hidden="true">
          <LogIn size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>登录</h1>
        <p className="auth-intro">请使用管理员用户名和密码登录，进入共享资料库。</p>

        <form
          ref={formRef}
          className="auth-form"
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          aria-busy={isSubmitting}
        >
          <div className="auth-field">
            <label htmlFor="login-username">用户名</label>
            <input
              id="login-username"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              disabled={isSubmitting}
            />
          </div>

          <div className="auth-field">
            <label htmlFor="login-password">密码</label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              disabled={isSubmitting}
            />
          </div>

          {error ? (
            <p className="auth-form-error" role="alert">
              {error}
            </p>
          ) : null}

          <button type="submit" className="auth-submit" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <LoaderCircle className="auth-loading-icon" size={18} aria-hidden="true" />
                正在登录…
              </>
            ) : (
              "登录"
            )}
          </button>
        </form>
      </section>
    </main>
  );
}
