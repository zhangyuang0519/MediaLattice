import { ShieldCheck } from "lucide-react";
import AppShell from "../components/AppShell";

/** ADM-06 的 root 专属管理入口；账号列表和操作在 ADM-07/08 接入。 */
export default function AdminPage() {
  return (
    <AppShell active="admin">
      <main className="library-main" data-testid="admin-page">
        <section className="library-welcome">
          <span className="placeholder-icon" aria-hidden="true">
            <ShieldCheck size={30} strokeWidth={1.8} />
          </span>
          <p className="placeholder-eyebrow">账号与权限</p>
          <h1>管理员</h1>
          <p>只有 root 可以管理子管理员账号。</p>
          <p className="placeholder-hint">管理员列表与账号操作将在下一步接入。</p>
        </section>
      </main>
    </AppShell>
  );
}
