import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  HardDrive,
  Laptop,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { basename } from "../lib/format";
import { useKivo } from "../lib/store";
import type { DirListResult, MachineNode } from "../lib/types";

interface RemoteFolderModalProps {
  node: MachineNode;
  initialPath?: string;
  bookmarks?: string[];
  onSelect: (dirPath: string) => void;
  onClose: () => void;
}

export function RemoteFolderModal({
  node,
  initialPath,
  bookmarks = [],
  onSelect,
  onClose,
}: RemoteFolderModalProps) {
  const { listNodeDirs, localNodeId } = useKivo();
  const [data, setData] = useState<DirListResult | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? "");
  const [loading, setLoading] = useState(true);

  const listNodeDirsRef = useRef(listNodeDirs);
  listNodeDirsRef.current = listNodeDirs;
  const initialPathRef = useRef(initialPath);
  const reqSeqRef = useRef(0);

  const loadDir = useCallback(
    async (targetPath?: string) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      const res = await listNodeDirsRef.current(node.nodeId, targetPath?.trim() || undefined);
      if (seq !== reqSeqRef.current) return;
      setData(res);
      setPathInput(res.currentPath ?? "");
      setLoading(false);
    },
    [node.nodeId]
  );

  useEffect(() => {
    void loadDir(initialPathRef.current);
  }, [loadDir]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isLocal = node.nodeId === localNodeId;
  const currentPath = data?.currentPath ?? "";
  const canConfirm = !loading && !data?.error && !!currentPath.trim() && currentPath===pathInput.trim();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="rfm-box" onClick={(e) => e.stopPropagation()}>
        <div className="rfm-head">
          <div className="hstack" style={{ gap: 10, minWidth: 0 }}>
            <span className="rfm-head-ico">
              <Laptop style={{ width: 16, height: 16 }} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div className="hstack" style={{ gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: 14.5 }}>选择目标设备目录</span>
                <span className={`pill sm ${node.online ? "ok" : "warn"}`}>
                  <span className={`dot ${node.online ? "ok" : "warn"}`} />
                  {node.displayName}
                  {isLocal ? " · 本机" : " · 远程"}
                </span>
              </div>
              <div className="dim" style={{ fontSize: 11.5, marginTop: 2 }}>
                直接浏览 {node.displayName} 上的真实磁盘目录，点击进入子目录或直接选定
              </div>
            </div>
          </div>
          <button type="button" className="btn icon sm ghost" onClick={onClose} aria-label="关闭">
            <X />
          </button>
        </div>

        {/* Roots & Node Workspaces Quick Strip */}
        {((data?.roots?.length ?? 0) > 0 || bookmarks.length > 0) && (
          <div className="rfm-roots">
            {data?.platform === "win32" && (
              <button
                type="button"
                className={`rfm-chip${currentPath === "" ? " on" : ""}`}
                onClick={() => void loadDir("")}
                title="查看所有磁盘分区"
              >
                <HardDrive />
                此电脑
              </button>
            )}
            {(data?.roots ?? []).map((r) => (
              <button
                key={r.path}
                type="button"
                className={`rfm-chip mono${currentPath.toLowerCase() === r.path.toLowerCase() ? " on" : ""}`}
                onClick={() => void loadDir(r.path)}
                title={r.path}
              >
                <HardDrive />
                {r.label}
              </button>
            ))}
            {bookmarks.slice(0, 4).map((b) => (
              <button
                key={b}
                type="button"
                className={`rfm-chip mono${currentPath.toLowerCase() === b.toLowerCase() ? " on" : ""}`}
                onClick={() => void loadDir(b)}
                title={`该设备常用目录：${b}`}
              >
                <FolderOpen />
                {basename(b) || b}
              </button>
            ))}
          </div>
        )}

        {/* Path Navigation Bar */}
        <form
          className="rfm-nav"
          onSubmit={(e) => {
            e.preventDefault();
            void loadDir(pathInput);
          }}
        >
          <button
            type="button"
            className="btn sm"
            disabled={loading || data?.parentPath === undefined}
            onClick={() => data?.parentPath !== undefined && void loadDir(data.parentPath)}
            title="返回上一级目录"
          >
            <ArrowUp />
            上级
          </button>
          <input
            className="input mono rfm-path-input"
            placeholder={data?.platform === "win32" ? "输入路径，例如 D:\\Kivo 或点击下方盘符" : "输入路径，例如 /home/user/project"}
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
          />
          <button type="submit" className="btn sm" disabled={loading}>
            前往
          </button>
          <button
            type="button"
            className="btn icon sm"
            disabled={loading}
            onClick={() => void loadDir(currentPath)}
            title="刷新当前目录"
          >
            <RefreshCw className={loading ? "spin" : undefined} />
          </button>
        </form>

        {/* Directory Listing */}
        <div className="rfm-list" style={loading && data ? { opacity: 0.65, transition: "opacity 0.12s ease" } : undefined}>
          {loading && !data ? (
            <div className="rfm-state">
              <Loader2 className="spin" style={{ width: 20, height: 20, color: "#93c5fd" }} />
              <span>正在读取 {node.displayName} 的目录…</span>
            </div>
          ) : data?.error ? (
            <div className="rfm-state err">
              <AlertCircle style={{ width: 20, height: 20, color: "#fca5a5" }} />
              <div>
                <div style={{ fontWeight: 700, color: "#fecaca" }}>读取失败：{data.error}</div>
                <div className="dim" style={{ fontSize: 11.5, marginTop: 4 }}>
                  {data.error.includes("Timed out") || data.error.includes("offline")
                    ? `请确认 ${node.displayName} 在线且已更新到支持远程目录浏览的 Kivo 版本。`
                    : "可以返回上一级、点击上方盘符，或直接手动输入目标路径后点击前往。"}
                </div>
              </div>
            </div>
          ) : (data?.entries?.length ?? 0) === 0 ? (
            <div className="rfm-state">
              <FolderOpen style={{ width: 20, height: 20, color: "var(--text-3)" }} />
              <span>当前目录下没有子文件夹，可直接点击右下角「选择此目录」</span>
            </div>
          ) : (
            data!.entries.map((entry) => (
              <div
                key={entry.path}
                className="rfm-row"
                onClick={() => void loadDir(entry.path)}
                title={`点击进入 ${entry.path}`}
              >
                <span className="rfm-row-main">
                  {currentPath === "" ? (
                    <HardDrive style={{ width: 15, height: 15, color: "#93c5fd", flexShrink: 0 }} />
                  ) : (
                    <Folder style={{ width: 15, height: 15, color: "#fcd34d", flexShrink: 0 }} />
                  )}
                  <span className="truncate">{entry.name}</span>
                  <ChevronRight className="rfm-row-chev" />
                </span>
                <button
                  type="button"
                  className="btn sm rfm-pick-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(entry.path);
                  }}
                >
                  <Check />
                  选定
                </button>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="rfm-foot">
          <div className="mono truncate dim" style={{ fontSize: 11.5, flex: 1, minWidth: 0 }}>
            {currentPath || (pathInput.trim() ? pathInput.trim() : "请先进入一个目录或点击右侧「选定」")}
          </div>
          <div className="hstack" style={{ gap: 8, flexShrink: 0 }}>
            <button type="button" className="btn sm" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={!canConfirm}
              onClick={() => onSelect((currentPath || pathInput).trim())}
            >
              <Check />
              选择此目录
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
