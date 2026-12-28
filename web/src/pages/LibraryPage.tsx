import { Library } from "lucide-react";
import AppShell from "../components/AppShell";
import { useAuth } from "../features/auth/AuthProvider";

/** AUTH-10 已认证后的资料库落点；资料库主体功能将在 LIB 阶段接入。 */
export default function LibraryPage() {
  const { state } = useAuth();

  if (state.status !== "authenticated") return null;
  const { admin } = state;

  return (
    <AppShell active="library">
      <main className="library-main" data-testid="library-page">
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
    </AppShell>
  );
}
