import { useRef, useState } from "react";
import { ArrowDownToLine, Check, Plus, ScrollText, Trash2 } from "lucide-react";
import { Dialog, Find, Head } from "../components/Desk";
import { AgentIcon } from "../components/ui";
import { agentMeta, ALL_KNOWN_AGENTS } from "../lib/agents";
import { parseAddon, saveFile, useLibrary, type Addon, type StudioProps } from "../lib/studio";
export function Extensions({ groups }: StudioProps) {
  const { items, save, error } = useLibrary<Addon>("addons");
  const [tab, select] = useState("Skill"),
    [q, query] = useState(""),
    [err, fail] = useState("");
  const [pending, open] = useState<Addon>(),
    [remove, del] = useState<Addon>();
  const input = useRef<HTMLInputElement>(null);
  const types = [...new Set([...groups.map((g) => g.type), ...ALL_KNOWN_AGENTS])];
  const rows = items.filter(
    (x) => x.kind === tab && (x.name + " " + x.description).toLowerCase().includes(q.toLowerCase()),
  );
  const read = async (file?: File) => {
    if (!file) return;
    fail("");
    try {
      if (file.size > 128000) throw Error("文件不能超过 128 KB");
      const addon = parseAddon(file.name, await file.text());
      if (items.some((x) => x.name === addon.name && x.kind === addon.kind))
        throw Error("存在同名扩展，请先移除原条目。");
      open(addon);
    } catch (e) {
      fail(e instanceof SyntaxError ? "JSON 格式错误" : String(e).replace("Error: ", ""));
    }
  };
  return (
    <div className="page-inner workdesk">
      <Head title="扩展管理">
        <input
          ref={input}
          type="file"
          hidden
          accept=".md,.json"
          onChange={(e) => {
            void read(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <button
          className="btn sm"
          onClick={() =>
            saveFile(
              "plugin.json",
              JSON.stringify(
                {
                  name: "review-kit",
                  description: "代码评审",
                  prompts: [{ title: "检查改动", body: "列出本次修改涉及的边界条件与回归测试。" }],
                },
                null,
                2,
              ),
            )
          }
        >
          <ArrowDownToLine />
          插件示例
        </button>
        <button className="btn primary" onClick={() => input.current?.click()}>
          <Plus />
          导入扩展
        </button>
      </Head>
      <div className="desk-tools">
        <div className="fleet-filter">
          {["Skill", "插件"].map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
              {t}
            </button>
          ))}
        </div>
        <Find label="搜索名称或描述" value={q} set={query} />
      </div>
      <div className="desk-meta">
        导入 {tab === "Skill" ? "含标题信息的 SKILL.md" : "Kivo 指令插件 JSON"}，按 Agent
        分配到派发页。仅手动插入文本，不执行脚本或改写客户端配置。
      </div>
      {(err || error) && <p role="alert">{err || error}</p>}
      <div className="addon-scroll">
        <div
          className="addon-grid"
          style={{ gridTemplateColumns: "minmax(220px,1fr) repeat(" + types.length + ",62px) 48px" }}
        >
          <strong>本机已导入 · {rows.length}</strong>
          {types.map((t) => (
            <span key={t} title={agentMeta(t).name}>
              <AgentIcon type={t} size={20} />
              <small>{agentMeta(t).short}</small>
            </span>
          ))}
          <span />
          {rows.map((x) => (
            <div style={{ display: "contents" }} key={x.name}>
              <details>
                <summary>
                  <b>{x.name}</b> · {x.actions.length} 条指令
                </summary>
                <p>{x.description}</p>
                {x.actions.map((a, i) => (
                  <p key={i}>{a.body}</p>
                ))}
              </details>
              {types.map((t) => {
                const on = x.agents.includes(t);
                return (
                  <button
                    key={t}
                    className="addon-check"
                    aria-label={"分配 " + x.name + " 给 " + agentMeta(t).name}
                    aria-pressed={on}
                    onClick={() =>
                      save(
                        items.map((y) =>
                          x !== y ? y : { ...x, agents: on ? x.agents.filter((v) => v !== t) : [...x.agents, t] },
                        ),
                      )
                    }
                  >
                    <i>{on && <Check size={13} />}</i>
                  </button>
                );
              })}
              <button title="移除本机条目" onClick={() => del(x)}>
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>
      </div>
      {!rows.length && (
        <div className="desk-empty">
          <ScrollText />
          <h2>{q ? "未找到扩展" : "尚未导入" + tab}</h2>
          <small>已分配的指令会随派发时的 Agent 切换。</small>
        </div>
      )}
      {pending && (
        <Dialog title={"检查 " + pending.name} close={() => open(undefined)}>
          <small>请确认来源和指令内容，导入后默认不分配。</small>
          {pending.actions.map((a, i) => (
            <p key={i}>
              {a.title}
              {"\n"}
              {a.body}
            </p>
          ))}
          <div className="desk-actions">
            <button
              className="btn primary"
              onClick={() => {
                if (save([...items, pending])) {
                  select(pending.kind);
                  query("");
                  open(undefined);
                }
              }}
            >
              确认导入
            </button>
          </div>
        </Dialog>
      )}
      {remove && (
        <Dialog title={"移除 " + remove.name + "？"} close={() => del(undefined)}>
          <button
            className="btn"
            onClick={() => {
              if (save(items.filter((x) => x !== remove))) del(undefined);
            }}
          >
            确认移除
          </button>
        </Dialog>
      )}
    </div>
  );
}
