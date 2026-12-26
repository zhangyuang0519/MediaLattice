import { KeyRound } from "lucide-react";

/** AUTH-10 路由占位页；完整的初始化表单在 AUTH-11 接入。 */
export default function SetupPage() {
  return (
    <main className="placeholder-shell" data-testid="setup-page">
      <section className="placeholder-card">
        <span className="placeholder-icon" aria-hidden="true">
          <KeyRound size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>设置 root 管理员密码</h1>
        <p>系统尚无管理员。首次使用前需要为 root 管理员设置密码。</p>
        <p className="placeholder-hint">初始化表单尚未接入，将在下一步补齐。</p>
      </section>
    </main>
  );
}
