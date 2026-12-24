import { ChevronDown, Check, Clock3, FolderOpen, ShieldCheck, X } from "lucide-react";
import { AgentBot, Empty, KivoAvatar, useToast } from "../components/ui";
import { agentMeta } from "../lib/agents";
import { fmtClock, relTime } from "../lib/format";
import { hashQuery } from "../lib/router";
import "../styles/approvals.css";
import { useKivo } from "../lib/store";

const ACTION_LABEL: Record<string, string> = {
  read_status: "读取状态",
  read_logs: "读取日志",
  dispatch_task: "派发任务",
  modify_files: "修改文件",
  run_command: "执行命令",
  git_push: "推送代码",
  delete_files: "删除文件",
  desktop_cua: "操控桌面",
  cross_machine: "跨设备执行",
};

export function Approvals() {
  const { nodes, resolveApproval } = useKivo();
  const [toast, showToast] = useToast();
  const scope=hashQuery().get("node");
  const target=nodes.find(n=>n.nodeId===scope);
  const all = nodes.filter(n=>!scope||n.nodeId===scope).flatMap((n) => n.pendingApprovals.map((a) => ({ a, node: n })));
  const focus=hashQuery().get("approval");
  const pending = all.filter((x) => x.a.status === "pending" && (!focus || focus===x.a.approvalId));
  const history = all.filter(x=>x.a.status!=="pending").sort((x,y)=>
    (y.a.resolvedAt??y.a.expiresAt).localeCompare(x.a.resolvedAt??x.a.expiresAt));

  const act = async (nodeId: string, id: string, allow: boolean) => {
    const result = await resolveApproval(nodeId, id, allow);
    if(id.startsWith("renew-") && result!=="failed" && result!=="demo" && focus===id){
      window.location.hash="/tasks?view=files&file="+encodeURIComponent(hashQuery().get("file")??"");
      return;
    }
    showToast(result === "demo" ? "演示模式，未下发操作" : result === "failed" ? "审批未确认，请检查连接并刷新"
      : result === "sent" ? "已转发审批决定，等待目标设备确认" : allow ? "已批准" : "已拒绝");
  };

  return (
    <div className="page-inner approvals">
      <div className="page-head">
        <div>
          <div className="page-title">审批中心</div>
          <div className="page-desc">{scope ? <>{focus?"指定审批":"当前设备"} · {target?.displayName??"设备不可用"}　<a href="#/approvals">查看全部设备</a></> :
            "核对设备和工作目录后再批准。超过有效期的请求将自动关闭。"}</div>
        </div>
      </div>

      {pending.length === 0 ? (
        history.length ? <div className="approval-clear"><ShieldCheck size={17}/>没有待处理的审批</div> :
        <div className="card">
          <Empty icon={<ShieldCheck style={{ width: 40, height: 40, color: "var(--ok)" }} />} title="没有待处理的审批">
            Agent 触发敏感操作或越出白名单目录时，会在这里等你确认。
          </Empty>
        </div>
      ) : (
        <div className="stack">
          {pending.map(({ a, node }) => {
            const remain = Math.max(0, (Date.parse(a.expiresAt) - Date.now()) / 1000);
            return (
              <div key={JSON.stringify([node.nodeId, a.approvalId])} className="card approval-pending">
                {a.adapterType === "cua" ? (
                  <KivoAvatar mood="waiting_approval" size={52} shadow={false} />
                ) : (
                  <AgentBot type={a.adapterType} state="waiting_approval" size={60} shadow={false} />
                )}
                <div style={{ minWidth: 0 }}>
                  <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 800, fontSize: 15 }}>{/^Dispatch to /i.test(a.title) ? agentMeta(a.adapterType).name+" · "+(ACTION_LABEL[a.actionClass]??a.actionClass) : a.title}</span>
                    <span className="pill sm warn">{a.approvalId.startsWith("renew-") ? "文件取回 · 30 分钟" : ACTION_LABEL[a.actionClass] ?? a.actionClass}</span>
                  </div>
                  <div className="approval-body">{a.detail}</div>
                  <div className="hstack dim" style={{ marginTop: 8, fontSize: 12, gap: 14, flexWrap:"wrap" }}>
                    <span>{agentMeta(a.adapterType).name} @ {node.displayName}</span>
                    {a.targetPath && (
                      <span className="hstack mono approval-detail" style={{ gap: 4 }}>
                        <FolderOpen style={{ width: 12, height: 12 }} />
                        {a.targetPath}
                      </span>
                    )}
                    <span className="hstack" style={{ gap: 4, color: remain < 60 ? "var(--warn)" : undefined }}>
                      <Clock3 style={{ width: 12, height: 12 }} />
                      {node.online ? fmtClock(remain)+" 后失效" : "设备离线"}
                    </span>
                  </div>
                </div>
                <div className="hstack">
                  <button className="btn danger" disabled={!node.online || remain <= 0} onClick={() => void act(node.nodeId, a.approvalId, false)}>
                    <X />
                    拒绝
                  </button>
                  <button className="btn success" disabled={!node.online || remain <= 0} onClick={() => void act(node.nodeId, a.approvalId, true)}>
                    <Check />
                    批准
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {history.length > 0 && (
        <div className="card" style={{ marginTop: 18 }}>
          <div className="card-head">
            <div className="card-title">处理记录 <small>{history.length}</small></div><small>当前设备上报 · 展开查看审批原文</small>
          </div>
          <div style={{ padding: "8px 0" }}>
            {history.map(({ a, node }) => (
              <details key={JSON.stringify([node.nodeId, a.approvalId])} className="approval-history">
                <summary className="feed-item">
                {a.adapterType === "cua" ? (
                  <KivoAvatar mood={a.status === "approved" ? "done" : "idle"} size={26} shadow={false} />
                ) : (
                  <AgentBot type={a.adapterType} state={a.status === "approved" ? "done" : "paused"} size={28} shadow={false} />
                )}
                <div style={{ minWidth: 0 }}>
                  <div className="feed-title truncate">{/^Dispatch to /i.test(a.title) ? agentMeta(a.adapterType).name+" · "+(ACTION_LABEL[a.actionClass]??a.actionClass) : a.title}</div>
                  <div className="feed-sub truncate">
                    {node.displayName} · {a.status === "approved" ? "已批准" : a.status === "denied" ? "已拒绝" : "已超时"}
                    {a.resolvedBy ? ` · ${a.resolvedBy}` : ""}
                  </div>
                </div>
                <span className="dim">{relTime(a.resolvedAt ?? a.expiresAt)}</span>
                <ChevronDown size={15}/>
                </summary>
                <section>
                  <div className="approval-info">
                    <strong>{a.approvalId.startsWith("renew-")?"文件取回 · 30 分钟":ACTION_LABEL[a.actionClass]??a.actionClass}</strong>
                    <time dateTime={a.resolvedAt??a.expiresAt}>{a.resolvedAt?"处置时间":"到期时间"}　{new Date(a.resolvedAt??a.expiresAt).toLocaleString("zh-CN",{hour12:false})}</time>
                  </div>
                  <div className="approval-dir"><FolderOpen size={14}/><code>{a.targetPath||"未指定工作目录"}</code></div>
                  <h4>审批原文</h4>
                  <pre className="approval-body">{a.detail||"设备未上报原文"}</pre>
                  <small>{agentMeta(a.adapterType).name} · {node.displayName} · {a.approvalId}</small>
                </section>
              </details>
            ))}
          </div>
        </div>
      )}
      {toast}
    </div>
  );
}
