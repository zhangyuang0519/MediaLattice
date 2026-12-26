import { KeyRound, LoaderCircle } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { initializeRoot } from "../api/auth";
import { ApiError } from "../api/client";
import { useAuth } from "../features/auth/AuthProvider";

function readField(form: HTMLFormElement, name: string): string {
  const value = new FormData(form).get(name);
  return typeof value === "string" ? value : "";
}

function clearPasswordFields(form: HTMLFormElement): void {
  for (const name of ["password", "confirmPassword"]) {
    const control = form.elements.namedItem(name);
    if (control instanceof HTMLInputElement) control.value = "";
  }
}

function focusField(form: HTMLFormElement, name: string): void {
  const control = form.elements.namedItem(name);
  if (control instanceof HTMLInputElement) control.focus();
}

/** 首次启动时创建唯一 root 管理员；成功后由 AuthProvider 接管并进入资料库。 */
export default function SetupPage() {
  const { acceptAdmin, retryBoot } = useAuth();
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
    const password = readField(form, "password");
    const confirmPassword = readField(form, "confirmPassword");
    const displayNameInput = readField(form, "displayName").trim();

    if (password.trim().length === 0) {
      setError("请输入密码");
      focusField(form, "password");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致");
      focusField(form, "confirmPassword");
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      const admin = await initializeRoot({
        password,
        confirmPassword,
        ...(displayNameInput.length > 0 ? { displayName: displayNameInput } : {}),
      });
      form.reset();
      acceptAdmin(admin);
    } catch (caught) {
      clearPasswordFields(form);
      if (caught instanceof ApiError && caught.code === "ALREADY_INITIALIZED") {
        // 其他标签页或管理员可能刚刚完成初始化；重新读取状态后路由会切换到登录页。
        retryBoot();
        return;
      }
      setError(caught instanceof ApiError ? caught.message : "初始化失败，请稍后重试");
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <main className="placeholder-shell" data-testid="setup-page">
      <section className="placeholder-card auth-card">
        <span className="placeholder-icon" aria-hidden="true">
          <KeyRound size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>设置 root 管理员密码</h1>
        <p className="auth-intro">
          系统尚无管理员。首次使用前需要为 root 管理员设置密码；用户名固定为 root。
        </p>

        <form
          ref={formRef}
          className="auth-form"
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          aria-busy={isSubmitting}
        >
          <div className="auth-field">
            <label htmlFor="setup-password">密码</label>
            <input
              id="setup-password"
              name="password"
              type="password"
              autoComplete="new-password"
              aria-describedby="setup-password-hint"
              disabled={isSubmitting}
            />
            <p id="setup-password-hint" className="auth-field-hint">
              至少 8 个字符，最多 128 个字符。
            </p>
          </div>

          <div className="auth-field">
            <label htmlFor="setup-confirm-password">确认密码</label>
            <input
              id="setup-confirm-password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              disabled={isSubmitting}
            />
          </div>

          <div className="auth-field">
            <label htmlFor="setup-display-name">
              显示名称 <span className="auth-optional">（可选）</span>
            </label>
            <input
              id="setup-display-name"
              name="displayName"
              type="text"
              autoComplete="nickname"
              placeholder="root"
              disabled={isSubmitting}
              aria-describedby="setup-display-name-hint"
            />
            <p id="setup-display-name-hint" className="auth-field-hint">
              留空时显示为 root；最多 100 个字符。
            </p>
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
                正在创建 root 管理员…
              </>
            ) : (
              "创建管理员并进入资料库"
            )}
          </button>
        </form>
      </section>
    </main>
  );
}
