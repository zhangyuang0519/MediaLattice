import { ShieldAlert } from "lucide-react";
import { Link } from "react-router-dom";

/** 已登录但没有进入当前页面的角色时展示；不请求任何账号数据。 */
export default function ForbiddenPage() {
  return (
    <main className="placeholder-shell" data-testid="forbidden-page">
      <section className="placeholder-card auth-status-card" role="alert">
        <span className="placeholder-icon auth-error-icon" aria-hidden="true">
          <ShieldAlert size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>无权限访问</h1>
        <p>该页面仅 root 管理员可访问。</p>
        <Link to="/library" className="retry-button">
          返回资料库
        </Link>
      </section>
    </main>
  );
}
