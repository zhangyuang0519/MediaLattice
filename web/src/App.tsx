import { Library } from "lucide-react";

export default function App() {
  return (
    <main className="placeholder-shell">
      <div className="placeholder-card">
        <span className="placeholder-icon" aria-hidden="true">
          <Library size={30} strokeWidth={1.8} />
        </span>
        <p className="placeholder-eyebrow">MediaLattice</p>
        <h1>媒体与文档归档系统</h1>
        <p>工程底座已就绪，功能模块正在按开发计划逐步接入。</p>
      </div>
    </main>
  );
}
