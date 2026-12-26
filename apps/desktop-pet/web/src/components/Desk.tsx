import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal, Search, X } from "lucide-react";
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

export interface MoreMenuItem {
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
}

export function MoreMenu({ items, label = "更多操作" }: { items: MoreMenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const visible = items.filter(Boolean);
  if (!visible.length) return null;

  return (
    <div className="more-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`btn sm more-menu-trigger${open ? " on" : ""}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div className="more-menu-pop" role="menu" aria-label={label}>
          {visible.map((item, idx) => (
            <button
              key={idx}
              type="button"
              role="menuitem"
              className={`more-menu-item${item.danger ? " danger" : ""}`}
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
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
  onClose,
  actions,
  children,
}: {
  title: string;
  close?: () => void;
  onClose?: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const handleClose = close ?? onClose ?? (() => {});
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => {
      if (d.open) d.close();
    };
  }, []);
  return (
    <dialog ref={ref} className="desk-dialog" aria-label={title} onCancel={handleClose}>
      <div className="desk-tools">
        <h2>{title}</h2>
        <div className="spacer" />
        <button aria-label="关闭窗口" onClick={handleClose}>
          <X size={17} />
        </button>
      </div>
      {children}
      {actions && (
        <div className="desk-actions" style={{ marginTop: 14, justifyContent: "flex-end" }}>
          {actions}
        </div>
      )}
    </dialog>
  );
}
