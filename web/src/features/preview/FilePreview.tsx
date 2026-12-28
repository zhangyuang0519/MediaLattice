import { Download, FileWarning, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "../../api/client";
import {
  fileContentUrl,
  fileDownloadUrl,
  formatFileSize,
  formatUploadedAt,
  type FileSummary,
} from "../../api/files";

const TEXT_PREVIEW_BYTES = 200 * 1024;
const SHEET_MAX_ROWS = 500;
const SHEET_MAX_COLUMNS = 50;

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready" }
  | { readonly status: "error"; readonly message: string };

interface SheetTable {
  readonly name: string;
  readonly rows: string[][];
  readonly columnsTruncated: boolean;
  readonly rowsTruncated: boolean;
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "预览加载失败，可下载原文件后用本地应用查看。";
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function PreviewState({ state, children }: { state: LoadState; children?: React.ReactNode }) {
  if (state.status === "loading") {
    return (
      <div className="preview-state" role="status">
        <LoaderCircle className="preview-spinner" size={26} aria-hidden="true" />
        <p>正在加载预览…</p>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="preview-state preview-state-error" role="alert">
        <FileWarning size={30} aria-hidden="true" />
        <p>{state.message}</p>
        {children}
      </div>
    );
  }
  return null;
}

function DownloadLink({ file, label = "下载原文件" }: { file: FileSummary; label?: string }) {
  return (
    <a className="primary-button preview-download" href={fileDownloadUrl(file.id)}>
      <Download size={16} aria-hidden="true" />
      {label}
    </a>
  );
}

function NativePreview({ file }: { file: FileSummary }) {
  const [failed, setFailed] = useState(false);
  const src = fileContentUrl(file.id);
  const markFailed = () => setFailed(true);

  if (failed) {
    return (
      <div className="preview-state preview-state-error" role="alert">
        <FileWarning size={30} aria-hidden="true" />
        <p>浏览器无法显示这个文件，请下载后用本地应用打开。</p>
        <DownloadLink file={file} label="下载查看" />
      </div>
    );
  }

  if (file.previewKind === "image") {
    return (
      <div className="preview-center preview-image-stage">
        <img className="preview-image" src={src} alt={file.title} onError={markFailed} />
      </div>
    );
  }
  if (file.previewKind === "video") {
    return (
      <div className="preview-center">
        <video className="preview-video" src={src} controls preload="metadata" onError={markFailed}>
          浏览器不支持视频预览。
        </video>
      </div>
    );
  }
  if (file.previewKind === "audio") {
    return (
      <div className="preview-center preview-audio-stage">
        <div className="preview-audio-badge" aria-hidden="true">♪</div>
        <p className="preview-filename">{file.originalName}</p>
        <audio className="preview-audio" src={src} controls preload="metadata" onError={markFailed}>
          浏览器不支持音频预览。
        </audio>
      </div>
    );
  }
  return <iframe className="preview-pdf" src={src} title={`${file.title} PDF 预览`} />;
}

function decodeUtf8Prefix(bytes: Uint8Array, truncated: boolean): string {
  if (!truncated) return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  // Range 截断可能落在多字节字符中间；最多回退 3 个字节再按严格 UTF-8 解码。
  for (let trim = 0; trim <= 3 && bytes.length >= trim; trim += 1) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytes.length - trim));
    } catch {
      // 继续尝试更短的结尾。
    }
  }
  throw new TypeError("unsupported text encoding");
}

function TextPreview({ file }: { file: FileSummary }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [text, setText] = useState("");
  const truncated = file.size > TEXT_PREVIEW_BYTES;

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    void (async () => {
      try {
        const response = await apiFetch(fileContentUrl(file.id), {
          signal: controller.signal,
          ...(truncated ? { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` } } : {}),
        });
        const bytes = new Uint8Array(await response.arrayBuffer());
        const decoded = decodeUtf8Prefix(bytes, truncated);
        setText(decoded);
        setState({ status: "ready" });
      } catch (error) {
        if (isAbort(error)) return;
        if (error instanceof ApiError) {
          setState({ status: "error", message: error.message });
        } else {
          setState({ status: "error", message: "文本编码不受支持或文件已损坏，请下载后用本地应用查看。" });
        }
      }
    })();
    return () => controller.abort();
  }, [file.id, truncated]);

  if (state.status !== "ready") {
    return (
      <PreviewState state={state}>
        <DownloadLink file={file} label="下载查看" />
      </PreviewState>
    );
  }
  return (
    <div className="preview-text-stage">
      <pre className="preview-text">{text.length > 0 ? text : "（空文件）"}</pre>
      {truncated ? <p className="preview-note">仅显示文件前 200 KB 内容，完整内容请下载查看。</p> : null}
    </div>
  );
}

function SpreadsheetPreview({ file }: { file: FileSummary }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [sheets, setSheets] = useState<SheetTable[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: "loading" });
    void (async () => {
      try {
        const response = await apiFetch(fileContentUrl(file.id), { signal: controller.signal });
        const buffer = await response.arrayBuffer();
        const XLSX = await import("xlsx");
        if (!active) return;
        const workbook = XLSX.read(new Uint8Array(buffer), { type: "array", cellDates: true });
        const tables = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          const matrix =
            sheet === undefined
              ? []
              : (XLSX.utils.sheet_to_json(sheet, {
                  header: 1,
                  defval: "",
                  raw: false,
                  blankrows: false,
                }) as unknown as unknown[][]);
          let columnCount = 0;
          for (const row of matrix.slice(0, SHEET_MAX_ROWS)) {
            if (Array.isArray(row)) columnCount = Math.max(columnCount, Math.min(row.length, SHEET_MAX_COLUMNS));
          }
          const rows = matrix.slice(0, SHEET_MAX_ROWS).map((row) => {
            const cells = Array.isArray(row) ? row : [];
            return Array.from({ length: columnCount }, (_, column) => {
              const value = cells[column];
              return value === null || value === undefined ? "" : String(value);
            });
          });
          return {
            name,
            rows,
            rowsTruncated: matrix.length > SHEET_MAX_ROWS,
            columnsTruncated: matrix.some((row) => Array.isArray(row) && row.length > SHEET_MAX_COLUMNS),
          };
        });
        if (!active) return;
        setSheets(tables);
        setActiveSheet(0);
        setState({ status: "ready" });
      } catch (error) {
        if (isAbort(error) || !active) return;
        setState({ status: "error", message: errorText(error) });
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [file.id]);

  if (state.status !== "ready") {
    return (
      <PreviewState state={state}>
        <DownloadLink file={file} label="下载查看" />
      </PreviewState>
    );
  }
  if (sheets.length === 0) {
    return <div className="preview-state"><p>这个表格里没有工作表。</p></div>;
  }
  const sheet = sheets[Math.min(activeSheet, sheets.length - 1)]!;
  return (
    <div className="preview-spreadsheet">
      {sheets.length > 1 ? (
        <div className="preview-sheet-tabs" role="group" aria-label="工作表">
          {sheets.map((item, index) => (
            <button
              key={item.name}
              type="button"
              className={index === activeSheet ? "preview-sheet-tab preview-sheet-tab-active" : "preview-sheet-tab"}
              aria-pressed={index === activeSheet}
              onClick={() => setActiveSheet(index)}
            >
              {item.name}
            </button>
          ))}
        </div>
      ) : null}
      {sheet.rows.length === 0 || sheet.rows.every((row) => row.every((cell) => cell === "")) ? (
        <div className="preview-state"><p>这个工作表是空的。</p></div>
      ) : (
        <div className="preview-table-wrap" tabIndex={0} aria-label={`${sheet.name} 工作表内容`}>
          <table className="preview-table">
            <tbody>
              {sheet.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className={rowIndex === 0 ? "preview-table-first-row" : undefined}>
                  {row.map((cell, columnIndex) => (
                    <td key={columnIndex}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sheet.rowsTruncated || sheet.columnsTruncated ? (
        <p className="preview-note">
          {sheet.rowsTruncated ? `仅显示前 ${SHEET_MAX_ROWS} 行。` : ""}
          {sheet.columnsTruncated ? `仅显示前 ${SHEET_MAX_COLUMNS} 列。` : ""}
          完整内容请下载查看。
        </p>
      ) : null}
    </div>
  );
}

function DocxPreview({ file }: { file: FileSummary }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: "loading" });
    void (async () => {
      try {
        const response = await apiFetch(fileContentUrl(file.id), { signal: controller.signal });
        const blob = await response.blob();
        if (!active) return;
        const { renderAsync } = await import("docx-preview");
        if (!active) return;
        const host = document.createElement("div");
        containerRef.current?.replaceChildren(host);
        await renderAsync(blob, host, undefined, {
          inWrapper: true,
          ignoreWidth: true,
          ignoreHeight: true,
          useBase64URL: true,
        });
        if (!active) {
          host.remove();
          return;
        }
        setState({ status: "ready" });
      } catch (error) {
        if (isAbort(error) || !active) return;
        setState({ status: "error", message: errorText(error) });
      }
    })();
    return () => {
      active = false;
      controller.abort();
      containerRef.current?.replaceChildren();
    };
  }, [file.id]);

  return (
    <div className="preview-docx">
      {state.status !== "ready" ? (
        <PreviewState state={state}>
          <DownloadLink file={file} label="下载查看" />
        </PreviewState>
      ) : null}
      <div className="preview-docx-render" ref={containerRef} aria-label="Word 文档内容" />
    </div>
  );
}

function PreviewContent({ file }: { file: FileSummary }) {
  switch (file.previewKind) {
    case "image":
    case "video":
    case "audio":
    case "pdf":
      return <NativePreview file={file} />;
    case "docx":
      return <DocxPreview file={file} />;
    case "excel":
      return <SpreadsheetPreview file={file} />;
    case "text":
      return <TextPreview file={file} />;
    default:
      return (
        <div className="preview-state">
          <FileWarning size={32} aria-hidden="true" />
          <p>暂不支持在线预览</p>
          <p className="preview-state-hint">可以下载原文件后在本地应用中打开。</p>
          <DownloadLink file={file} />
        </div>
      );
  }
}

/** 只读预览弹层；用户内容只通过安全 DOM API 渲染，从不拼入 HTML 字符串。 */
export default function FilePreview({ file, onClose }: { file: FileSummary; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      className="preview-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="preview-dialog" role="dialog" aria-modal="true" aria-labelledby="preview-title">
        <header className="preview-header">
          <div className="preview-heading">
            <p className="preview-eyebrow">只读预览</p>
            <h2 id="preview-title">{file.title}</h2>
            <p className="preview-meta">
              <span>{file.originalName}</span>
              <span>{formatFileSize(file.size)}</span>
              <span>{formatUploadedAt(file.uploadedAt)}</span>
            </p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭预览" onClick={onClose} autoFocus>
            <X size={22} aria-hidden="true" />
          </button>
        </header>
        <div className="preview-body">
          <PreviewContent key={file.id} file={file} />
        </div>
        <footer className="preview-footer">
          <span>预览不会修改原文件</span>
          <DownloadLink file={file} />
        </footer>
      </section>
    </div>
  );
}
