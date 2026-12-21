import { useEffect, useRef, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { useKivo } from "../lib/store";
export function Head({ title, children }: { title: string; children?: ReactNode }) {
  const { isDemo } = useKivo();
  return (
    <header className="desk-head">
      <h1>{title}</h1>
      {isDemo && (
        <span className="sample-badge" title="模拟设备与会话">
          演示数据
        </span>
      )}
      <div className="spacer" />
      {children}
    </header>
  );
}
export function Find({ value, set, label }: { value: string; set: (v: string) => void; label: string }) {
  return (
    <label className="studio-input">
      <Search />
      <input
        type="search"
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            set("");
          }
        }}
        placeholder={label}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      {value && (
        <button aria-label="清空输入" onClick={() => set("")}>
          <X />
        </button>
      )}
    </label>
  );
}
export function Filter({
  value,
  set,
  label,
  options,
  all,
}: {
  value: string;
  set: (v: string) => void;
  label: string;
  options: string[][];
  all: string;
}) {
  return (
    <label className="studio-input">
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{all}</option>
        {value && !options.some((a) => a[0] === value) && <option value={value}>目标不可用</option>}
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className="desk-dialog" aria-label={title} onCancel={close}>
      <div className="desk-tools">
        <h2>{title}</h2>
        <div className="spacer" />
        <button aria-label="关闭窗口" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
