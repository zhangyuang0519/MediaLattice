import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { ApiError } from "../api/client";
import {
  deleteFile,
  fetchFiles,
  fileDownloadUrl,
  formatFileSize,
  formatUploadedAt,
  uploadFile,
  type FilePage,
  type FileSummary,
  type FileSystemType,
} from "../api/files";
import AppShell from "../components/AppShell";
import { useAuth } from "../features/auth/AuthProvider";
import FilePreview from "../features/preview/FilePreview";

const PAGE_SIZE = 12;

const TYPE_LABELS: Record<FileSystemType, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  pdf: "PDF",
  word: "Word",
  excel: "表格",
  text: "文本",
  other: "其他",
};

const TYPE_FILTERS: readonly FileSystemType[] = [
  "image",
  "video",
  "audio",
  "pdf",
  "word",
  "excel",
  "text",
  "other",
];

function fileTypeIcon(type: FileSystemType): ReactNode {
  switch (type) {
    case "image":
      return <FileImage size={22} aria-hidden="true" />;
    case "video":
      return <FileVideo size={22} aria-hidden="true" />;
    case "audio":
      return <FileAudio size={22} aria-hidden="true" />;
    case "pdf":
      return <FileText size={22} aria-hidden="true" />;
    case "word":
      return <FileText size={22} aria-hidden="true" />;
    case "excel":
      return <FileSpreadsheet size={22} aria-hidden="true" />;
    case "text":
      return <FileText size={22} aria-hidden="true" />;
    case "other":
      return type === "other" ? <FileArchive size={22} aria-hidden="true" /> : <FileIcon size={22} aria-hidden="true" />;
  }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function DeleteConfirmDialog({
  file,
  deleting,
  error,
  onCancel,
  onConfirm,
}: {
  file: FileSummary;
  deleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleting) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [deleting, onCancel]);

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (!deleting && event.target === event.currentTarget) onCancel();
      }}
    >
      <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-description">
        <span className="confirm-icon" aria-hidden="true">
          <TriangleAlert size={26} />
        </span>
        <h2 id="delete-title">确认永久删除？</h2>
        <p id="delete-description">
          即将删除 <strong>“{file.title}”</strong>。删除后无法恢复，原文件也会从服务器永久移除。
        </p>
        {error ? <p className="library-error" role="alert">{error}</p> : null}
        <div className="confirm-actions">
          <button type="button" className="secondary-button" onClick={onCancel} disabled={deleting} autoFocus>
            取消
          </button>
          <button type="button" className="danger-button" onClick={onConfirm} disabled={deleting}>
            {deleting ? <LoaderCircle size={16} className="preview-spinner" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
            {deleting ? "正在删除…" : "永久删除"}
          </button>
        </div>
      </section>
    </div>
  );
}

function LibraryWorkspace({ displayName }: { displayName: string }) {
  const [pageData, setPageData] = useState<FilePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<FileSystemType | "all">("all");
  const [reloadKey, setReloadKey] = useState(0);
  const [previewFile, setPreviewFile] = useState<FileSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError(null);
    void (async () => {
      try {
        const data = await fetchFiles(
          {
            ...(appliedQuery ? { q: appliedQuery } : {}),
            ...(typeFilter === "all" ? {} : { type: typeFilter }),
            page,
            pageSize: PAGE_SIZE,
          },
          { signal: controller.signal },
        );
        setPageData(data);
        if (data.page !== page) setPage(data.page);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) return;
        setListError(errorMessage(error, "资料库加载失败，请稍后重试。"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [appliedQuery, typeFilter, page, reloadKey]);

  const closePreview = useCallback(() => setPreviewFile(null), []);
  const cancelDelete = useCallback(() => {
    if (!deleting) setDeleteTarget(null);
  }, [deleting]);

  function refreshFiles(): void {
    setReloadKey((value) => value + 1);
  }

  function handleSearch(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setPage(1);
    setAppliedQuery(queryInput.trim());
    refreshFiles();
  }

  function clearFilters(): void {
    setQueryInput("");
    setAppliedQuery("");
    setTypeFilter("all");
    setPage(1);
    refreshFiles();
  }

  async function handleFilesChosen(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (selected.length === 0 || uploading) return;
    setActionError(null);
    setNotice(null);
    setUploading(true);
    let uploaded = 0;
    let firstFailure: { name: string; message: string } | null = null;
    for (let index = 0; index < selected.length; index += 1) {
      const file = selected[index]!;
      setUploadStatus(`正在上传 ${index + 1} / ${selected.length}：${file.name}`);
      try {
        await uploadFile(file);
        uploaded += 1;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setUploading(false);
          setUploadStatus(null);
          return;
        }
        if (!firstFailure) {
          firstFailure = { name: file.name, message: errorMessage(error, "上传失败，请稍后重试。") };
        }
      }
    }
    setUploading(false);
    setUploadStatus(null);
    if (uploaded > 0) {
      setQueryInput("");
      setAppliedQuery("");
      setTypeFilter("all");
      setPage(1);
      setNotice(`已上传 ${uploaded} 个文件。`);
      refreshFiles();
    }
    if (firstFailure) {
      setActionError(
        `“${firstFailure.name}”上传失败：${firstFailure.message}${uploaded > 0 ? `（其余 ${uploaded} 个文件已上传）` : ""}`,
      );
    }
  }

  function openDelete(file: FileSummary): void {
    setNotice(null);
    setActionError(null);
    setDeleteError(null);
    setDeleteTarget(file);
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    const removed = deleteTarget;
    try {
      await deleteFile(removed.id);
      setDeleteTarget(null);
      if (previewFile?.id === removed.id) setPreviewFile(null);
      setNotice(`已永久删除“${removed.title}”。`);
      if (page > 1 && pageData?.files.length === 1) setPage(page - 1);
      refreshFiles();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      setDeleteError(errorMessage(error, "删除失败，请稍后重试。"));
    } finally {
      setDeleting(false);
    }
  }

  const files = pageData?.files ?? [];
  const hasFilters = appliedQuery.length > 0 || typeFilter !== "all";
  const total = pageData?.total ?? 0;
  const totalPages = pageData?.totalPages ?? 0;

  return (
    <main className="library-main library-workspace" data-testid="library-page">
      <section className="library-intro">
        <div>
          <p className="placeholder-eyebrow">共享资料库</p>
          <h1>资料库</h1>
          <p>欢迎，{displayName}。上传的文件会保存在这里，所有管理员都能查看和使用。</p>
        </div>
        <div className="upload-box">
          <input
            ref={fileInputRef}
            id="library-file-input"
            className="visually-hidden"
            data-testid="file-input"
            type="file"
            multiple
            onChange={(event) => void handleFilesChosen(event)}
            disabled={uploading}
          />
          <button
            type="button"
            className="primary-button upload-button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? (
              <LoaderCircle size={18} className="preview-spinner" aria-hidden="true" />
            ) : (
              <Upload size={18} aria-hidden="true" />
            )}
            {uploading ? "正在上传…" : "上传文件"}
          </button>
          <p>可一次选择多个文件；文件名会作为标题，可选图片、音视频、文档等。</p>
        </div>
      </section>

      <div className="library-feedback" aria-live="polite">
        {uploadStatus ? <p className="library-notice" role="status"><LoaderCircle size={16} className="preview-spinner" aria-hidden="true" />{uploadStatus}</p> : null}
        {notice ? <p className="library-notice" role="status">{notice}</p> : null}
        {actionError ? <p className="library-error" role="alert">{actionError}</p> : null}
      </div>

      <form className="library-toolbar" onSubmit={handleSearch} role="search">
        <label className="search-box">
          <span className="visually-hidden">搜索文件</span>
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            placeholder="搜索标题、原始文件名或描述"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            maxLength={100}
          />
        </label>
        <label className="filter-box">
          <span className="visually-hidden">按类型筛选</span>
          <select
            aria-label="按类型筛选"
            value={typeFilter}
            onChange={(event) => {
              setTypeFilter(event.target.value as FileSystemType | "all");
              setPage(1);
            }}
          >
            <option value="all">全部类型</option>
            {TYPE_FILTERS.map((type) => (
              <option key={type} value={type}>{TYPE_LABELS[type]}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="secondary-button search-button">搜索</button>
        {hasFilters ? (
          <button type="button" className="text-button clear-filter-button" onClick={clearFilters}>
            <X size={15} aria-hidden="true" />清除筛选
          </button>
        ) : null}
      </form>

      <div className="library-results-head">
        <p>
          {loading && !pageData ? "正在加载资料库…" : `共 ${total} 个文件`}
          {appliedQuery ? ` · 搜索“${appliedQuery}”` : ""}
          {typeFilter !== "all" ? ` · ${TYPE_LABELS[typeFilter]}` : ""}
        </p>
        <button type="button" className="icon-button" aria-label="刷新资料库" title="刷新资料库" onClick={refreshFiles} disabled={loading}>
          <RefreshCw size={17} className={loading ? "preview-spinner" : undefined} aria-hidden="true" />
        </button>
      </div>

      {listError ? (
        <div className="library-state library-state-error" role="alert">
          <TriangleAlert size={28} aria-hidden="true" />
          <h2>资料库加载失败</h2>
          <p>{listError}</p>
          <button type="button" className="secondary-button" onClick={refreshFiles}>重新加载</button>
        </div>
      ) : loading && !pageData ? (
        <div className="library-state" role="status">
          <LoaderCircle size={30} className="preview-spinner" aria-hidden="true" />
          <p>正在加载文件…</p>
        </div>
      ) : files.length === 0 ? (
        <div className="library-state library-empty">
          <span className="library-state-icon" aria-hidden="true"><FolderOpen size={32} /></span>
          <h2>{hasFilters ? "没有找到匹配的文件" : "资料库还是空的"}</h2>
          <p>{hasFilters ? "换个关键词或清除筛选后再试。" : "选择第一个文件上传，就可以在这里预览、下载和管理。"}</p>
          {hasFilters ? (
            <button type="button" className="secondary-button" onClick={clearFilters}>清除筛选</button>
          ) : (
            <button type="button" className="primary-button" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
              <Upload size={17} aria-hidden="true" />上传第一个文件
            </button>
          )}
        </div>
      ) : (
        <>
          <section className="file-grid" aria-label="文件列表" aria-busy={loading}>
            {files.map((file) => (
              <article className="file-card" data-testid="file-card" key={file.id}>
                <button
                  type="button"
                  className="file-card-main"
                  onClick={() => setPreviewFile(file)}
                  aria-label={`预览 ${file.title}`}
                >
                  <span className={`file-type-icon file-type-${file.systemType}`} aria-hidden="true">
                    {fileTypeIcon(file.systemType)}
                  </span>
                  <span className="file-card-copy">
                    <span className="file-card-title">{file.title}</span>
                    <span className="file-card-original">{file.originalName}</span>
                  </span>
                </button>
                <div className="file-card-details">
                  <span className="file-type-chip">{TYPE_LABELS[file.systemType]}</span>
                  <span>{formatFileSize(file.size)}</span>
                  <span>{formatUploadedAt(file.uploadedAt)}</span>
                  <span>上传者 {file.uploaderName}</span>
                </div>
                {file.description ? <p className="file-description">{file.description}</p> : null}
                <div className="file-card-actions">
                  <button type="button" className="card-button" onClick={() => setPreviewFile(file)}>
                    <Eye size={16} aria-hidden="true" />预览
                  </button>
                  <a className="card-button" href={fileDownloadUrl(file.id)}>
                    <Download size={16} aria-hidden="true" />下载
                  </a>
                  <button type="button" className="card-button card-button-danger" onClick={() => openDelete(file)}>
                    <Trash2 size={16} aria-hidden="true" />删除
                  </button>
                </div>
              </article>
            ))}
          </section>
          {totalPages > 1 ? (
            <nav className="pagination" aria-label="资料库分页">
              <button type="button" className="secondary-button" onClick={() => setPage(page - 1)} disabled={page <= 1 || loading}>
                <ChevronLeft size={16} aria-hidden="true" />上一页
              </button>
              <span>第 {page} / {totalPages} 页</span>
              <button type="button" className="secondary-button" onClick={() => setPage(page + 1)} disabled={page >= totalPages || loading}>
                下一页<ChevronRight size={16} aria-hidden="true" />
              </button>
            </nav>
          ) : null}
        </>
      )}

      {previewFile ? <FilePreview file={previewFile} onClose={closePreview} /> : null}
      {deleteTarget ? (
        <DeleteConfirmDialog
          file={deleteTarget}
          deleting={deleting}
          error={deleteError}
          onCancel={cancelDelete}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
    </main>
  );
}

export default function LibraryPage() {
  const { state } = useAuth();
  if (state.status !== "authenticated") return null;
  return (
    <AppShell active="library">
      <LibraryWorkspace displayName={state.admin.displayName} />
    </AppShell>
  );
}
