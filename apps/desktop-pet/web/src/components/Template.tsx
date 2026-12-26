import { useState } from "react";
import { Braces, Check, Copy, Send } from "lucide-react";
import { fields, fill } from "../lib/intents";
import { Dialog } from "./Desk";
export const recipes = [
  {
    id: "preset-doc-spec",
    category: "文档规范",
    title: "学术文档与报告撰写规范",
    body: "请按以下规范撰写或修订 {{文档主题}}：\n\n1. 结构层次分明，结论先行，所有核心论点必须对应代码、实验数据或可靠出处，不编造任何未测指标；\n2. 术语前后统一，代码块、路径、命令与复杂度使用反引号标注，表格对齐清晰；\n3. 行文克制自然、去模板腔，重点突出 {{核心关注点}}，并在末尾列出仍需人工确认的边界。",
  },
  {
    id: "preset-polish",
    category: "学术写作",
    title: "论文段落精修与去 AI 腔",
    body: "请在不改变原始技术事实与数据口径的前提下，精修以下 {{章节名称}} 段落：\n\n{{待润色段落}}\n\n要求：删去空洞套话与连接词堆砌，压缩冗余长句，增强因果逻辑连贯性，并给出一版直接可用的正式成稿与修改要点说明。",
  },
  {
    id: "preset-review",
    category: "代码审查",
    title: "代码审查",
    body: "请审查 {{项目}} 中的 {{范围}}。\n\n按影响程度列出问题，给出文件位置、触发条件及最小修复建议。区分已复现的问题和仍需验证的猜测，本轮只读。",
  },
  {
    id: "preset-bug",
    category: "工程调试",
    title: "复现与定位",
    body: "请在 {{项目}} 中复现以下现象。\n{{问题描述}}\n\n记录环境、复现步骤、实际结果和预期结果。优先定位最小失败用例，保留原始日志。",
  },
  {
    id: "preset-test",
    category: "工程调试",
    title: "回归测试",
    body: "请对 {{模块}} 执行已有的回归测试。逐项记录命令、退出码与用时。若测试失败，说明原因和复现方法，先不要修改源码。",
  },
  {
    id: "preset-research",
    category: "文档规范",
    title: "实验记录整理",
    body: "整理 {{实验编号}} 的结果，和 {{对照组}} 在相同条件下对比。保留失败样例，标注缺失数据，给出可复算的表格与结论边界。",
  },
];
export type TextItem = { title: string; body: string };
export function Variables({
  item,
  insert,
  close,
}: {
  item: TextItem;
  insert: (s: string) => void;
  close: () => void;
}) {
  return (
    <Dialog title={item.title} close={close}>
      <TemplateBody
        body={item.body}
        apply={(text) => {
          insert(text);
          close();
        }}
        label="插入任务"
      />
    </Dialog>
  );
}
export function TemplateBody({
  body,
  apply,
  label,
  copy = true,chat,
}: {
  body: string;
  apply: (s: string) => void;
  label: string;
  copy?: boolean;chat?:(text:string)=>void;
}) {
  const [values, set] = useState(new Map<string, string>()),
    [msg, tell] = useState("");
  const keys = fields(body),
    ready = fill(body, values);
  return (
    <div className="template-body">
      {!!keys.length && (
        <div className="template-fields">
          {keys.map((k, i) => (
            <label key={k}>
              {k}
              <input
                className="input"
                autoFocus={i === 0}
                value={values.get(k) || ""}
                placeholder={"填写" + k}
                autoComplete="off"
                onChange={(e) => {
                  set(new Map(values).set(k, e.target.value));
                  tell("");
                }}
              />
            </label>
          ))}
        </div>
      )}
      <div className="snippet-label">
        <Braces size={14} />
        {keys.length ? "填写后预览" : "正文"}
        <div className="spacer" />
        <small>{(ready || body).length} 字符</small>
      </div>
      <div className="snippet-body">
        {body.split(/(\{\{\s*[^{}]+?\s*\}\})/gu).map((part,i)=>i%2?<mark key={i}>{values.get(part.slice(2,-2).trim())||part}</mark>:part)}
      </div>
      <div className="desk-actions">
        <small role="status">{msg || (!ready ? "请先填写全部变量" : "")}</small>
        {chat&&<button className="btn sm" disabled={!ready} onClick={()=>ready&&chat(ready)}>填入对话</button>}
        {copy && (
          <button
            className="btn sm"
            disabled={!ready}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(ready!);
                tell("已复制");
              } catch {
                tell("请手动复制正文");
              }
            }}
          >
            {msg === "已复制" ? <Check /> : <Copy />}复制提示词
          </button>
        )}
        <button className="btn sm primary" disabled={!ready} onClick={() => ready && apply(ready)}>
          <Send />
          {label}
        </button>
      </div>
    </div>
  );
}
