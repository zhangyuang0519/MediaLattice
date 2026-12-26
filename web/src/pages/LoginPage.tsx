import { LogIn } from "lucide-react";

/** AUTH-10 路由占位页；完整的登录表单在 AUTH-11 接入。 */
export default function LoginPage() {
  return (
    <main className="placeholder-shell" data-testid="login-page">
      <section className="placeholder-card">
        <span className="placeholder-icon" aria-hidden="true">
          <LogIn size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>登录</h1>
        <p>请使用管理员用户名和密码登录，进入共享资料库。</p>
        <p className="placeholder-hint">登录表单尚未接入，将在下一步补齐。</p>
      </section>
    </main>
  );
}
