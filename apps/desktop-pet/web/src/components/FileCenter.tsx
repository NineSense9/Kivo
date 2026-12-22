import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, Eye, FileCheck2, FileText, FolderOpen, ShieldCheck, X } from "lucide-react";
import { Find, Filter } from "./Desk";
import { agentMeta } from "../lib/agents";
import { canPreview, CollectionError, collectionState, downloadDelivery, isCollectedFile } from "../lib/collect";
import { basename, relTime } from "../lib/format";
import { useKivo } from "../lib/store";
import type { TaskRow } from "../lib/taskRows";
import type { Delivery } from "../lib/types";
import "../styles/file-center.css";

const filters = { all:"全部文件", ready:"可取回", blocked:"暂不可用", expired:"已过期" };
const formatSize = (n?: number) => !n ? "大小未知" : n < 1024 ? n + " B" :
  n < 1024 * 1024 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(2) + " MiB";

type Operation = "preview" | "save";
type TransferState = {
  pending?: boolean;
  received?: number;
  retry?: Operation;
  message?: string;
  text?: string;
};

function TransferActions({ d, expires }: { d: Delivery; expires: number }) {
  const { settings: {cloudUrl, cloudToken} } = useKivo();
  const [state, set] = useState<TransferState>({});
  const active = useRef<AbortController | null>(null);
  const size = d.execution!.artifact!.bytes!;

  // Never carry a response, save request or preview across a change of controller session.
  useLayoutEffect(() => {
    set({});
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [cloudUrl, cloudToken]);

  async function start(action: Operation) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    set({pending:true});
    try {
      const result = await downloadDelivery(cloudUrl, cloudToken ?? "", d, {
        preview: action === "preview",
        signal: controller.signal,
        progress: received => {
          if (active.current === controller) set({pending:true, received});
        },
      });
      if (active.current === controller) set(result);
    } catch (e) {
      if (active.current === controller) set({
        retry: action,
        message: controller.signal.aborted ? "已取消本次取回" :
          e instanceof CollectionError ? e.message : "取回中断，请检查网络后重试。无需重新派发任务",
      });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  return (
    <div className="tk-retrieve">
      {state.pending ? <>
        <div className="tk-progress">
          <progress aria-label="取回进度" value={state.received} max={size}/>
          {state.received === size ? "正在核对 SHA-256" :
            state.received ? formatSize(state.received) + " / " + formatSize(size) : "正在请求文件…"}
        </div>
        <button type="button" className="btn sm" onClick={() => active.current?.abort()}>取消取回</button>
      </> : <>
        <button type="button" className="btn primary sm" onClick={() => void start("save")}>
          <Download size={14}/>取回文件
        </button>
        {canPreview(d) && (
          <button type="button" className="btn sm" onClick={() => void start("preview")}>
            <Eye size={14}/>预览文本
          </button>
        )}
        {state.retry && <button type="button" className="btn sm" onClick={() => void start(state.retry!)}>重试</button>}
        <span className="fc-help">{new Date(expires).toLocaleTimeString("zh-CN", {hour12:false})} 前可取回 · 后台重启后授权失效</span>
        {state.message && <span className="fc-result" role="status" data-error={!!state.retry}>{state.message}</span>}
        {state.text !== undefined && (
          <section className="fc-preview" aria-label="纯文本预览">
            <header>纯文本预览 · UTF-8
              <button type="button" className="tk-copy" aria-label="关闭预览" onClick={() => set({})}><X size={15}/></button>
            </header>
            <pre>{state.text}</pre>
          </section>
        )}
      </>}
    </div>
  );
}

export function FileTransfer({ d }: { d: Delivery }) {
  const context = useKivo();
  const { reason, expires } = collectionState(d, context);
  if (reason) return (
    <div className="tk-retrieve">
      <button type="button" className="btn primary sm" disabled><Download size={14}/>取回文件</button>
      <span>{reason}</span>
    </div>
  );
  const paired = context.pairedDevices.find(p => p.nodeId === d.targetNodeId);
  const identity = JSON.stringify([d.taskId, d.requestId, d.targetNodeId, paired?.pairedAt,
    d.artifact, d.execution?.artifact, expires]);
  return <TransferActions key={identity} d={d} expires={expires}/>;
}

type Props = {rows: TaskRow[]; openTask: (id: string) => void};
export function FileCenter({ rows, openTask }: Props) {
  const context = useKivo();
  const [query, search] = useState("");
  const [node, pick] = useState("");
  const [status, filter] = useState("all");
  const [selection, select] = useState<string>();
  const now = Date.now();
  const files = rows.filter(isCollectedFile).map(row => ({
    row, d:row.delivery, name:basename(row.delivery.artifact!.output),
    device: context.nodes.find(n => n.nodeId === row.nodeId)?.displayName ||
      context.pairedDevices.find(n => n.nodeId === row.nodeId)?.displayName || row.nodeId,
    state:collectionState(row.delivery, context, now),
  }));
  const matched = files.filter(({row,d,device}) => (!node || row.nodeId === node) &&
    [d.artifact?.output, d.artifact?.source, row.path, d.taskId, d.requestId, device, row.nodeId]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const shown = matched.filter(f => status === "all" || f.state.status === status);
  const current = shown.find(f => f.row.key === selection) ?? shown[0];
  const d = current?.d;
  const proof = d?.execution?.artifact;
  const reset = () => { search(""); pick(""); filter("all"); select(undefined); };

  if (!files.length) return (
    <div className="tk-blank fc-empty">
      <FolderOpen/>
      <b>还没有可查看的交付文件</b>
      <p>新建任务时，在「交付文件」中勾选「允许主控取回文件」。通过核验的文件会显示在这里。</p>
    </div>
  );
  return (
    <section aria-label="文件中心" className="fc-center">
      <div className="desk-tools tk-tools">
        <Find label="搜索文件名、设备或请求号" value={query} set={v => {search(v); select(undefined);}}/>
        <Filter label="筛选文件设备" value={node} set={v => {pick(v); select(undefined);}}
          all="全部设备" options={Array.from(new Map(files.map(f => [f.row.nodeId, f.device])))}/>
      </div>
      <div className="tk-filters">
        {Object.entries(filters).map(([key,label]) => (
          <button key={key} aria-pressed={status === key} onClick={() => { filter(key); select(undefined); }}>
            {label}<span>{key === "all" ? matched.length : matched.filter(f => f.state.status === key).length}</span>
          </button>
        ))}
      </div>
      {!d ? (
        <div className="tk-blank">
          <b>没有匹配的文件</b>
          <button className="btn sm" onClick={reset}>清空筛选</button>
        </div>
      ) : (
        <div className="tk-split">
          <section className="tk-list fc-list" aria-label="交付文件">
            {shown.map(f => (
              <button key={f.row.key} className="tk-row" aria-pressed={current.row.key === f.row.key}
                onClick={() => select(f.row.key)}>
                {canPreview(f.d) ? <FileText size={22}/> : <FileCheck2 size={22}/>}
                <div>
                  <b title={f.d.artifact?.output}>{f.name}</b>
                  <small>{f.device} <span>·</span> {formatSize(f.d.execution?.artifact?.bytes)}</small>
                </div>
                <div>
                  <span className={"tk-status fc-" + f.state.status}><i/>{filters[f.state.status]}</span>
                  <small>{relTime(f.d.execution?.endedAt, now)}</small>
                </div>
              </button>
            ))}
          </section>
          <aside key={current.row.key} className="tk-detail fc-detail" aria-label="文件详情">
            <div className="tk-kicker">
              <span className="fc-verified"><ShieldCheck size={15}/>文件已核验</span>
              <button className="btn ghost sm" onClick={() => openTask(d.taskId)}>查看关联任务<ArrowUpRight/></button>
            </div>
            <h2>{current.name}</h2>
            <div className="tk-owner">{current.device} · {agentMeta(current.row.agent).name} · {formatSize(proof?.bytes)}</div>
            <FileTransfer d={d}/>
            <dl>
              <div className="tk-pair"><dt>输出文件</dt><dd>{d.artifact?.output}</dd></div>
              {d.artifact?.source && <div className="tk-pair"><dt>比对原文</dt><dd>{d.artifact.source}</dd></div>}
              {current.row.path && <div className="tk-pair"><dt>工作目录</dt><dd>{current.row.path}</dd></div>}
              <div className="tk-pair"><dt>完成时间</dt><dd>{new Date(d.execution!.endedAt).toLocaleString("zh-CN")}</dd></div>
              <div className="tk-pair"><dt>请求编号</dt><dd>{d.requestId}</dd></div>
              {proof?.sha256 && <div className="tk-pair"><dt>SHA-256</dt><dd><code>{proof.sha256}</code></dd></div>}
            </dl>
            <p className="fc-help">每次取回均会重新检查授权与文件摘要。仅支持预览 64 KiB 以内的 UTF-8 文本文件（TXT、MD、CSV、JSON）。</p>
          </aside>
        </div>
      )}
    </section>
  );
}
