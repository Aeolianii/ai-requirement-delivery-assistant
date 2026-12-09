import { useEffect, useId, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  ArrowUp,
  ChevronRight,
  CircleUserRound,
  CornerDownLeft,
  ListChecks,
  LoaderCircle,
  MessageSquareText,
  Terminal,
  TextQuote,
  X,
} from "lucide-react";
import type { Action, ClarificationQuestion, Task } from "./contracts";

export const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

type ChoiceGroup = {
  choices: string[];
  multiple: boolean;
  legend?: string;
  replyPrefix?: string;
  draft?: string;
  replies?: string[];
};
type ReplyPart = string | ChoiceGroup;
const numberedLine = /^\s*(\d+[.)、])\s+/;

function questionGroup(
  question: ClarificationQuestion,
  index: number,
): ChoiceGroup {
  const replyPrefix = (index + 1) + ".";
  const legend = replyPrefix + " " + question.prompt;
  if (question.type === "open")
    return {
      legend,
      replyPrefix,
      multiple: false,
      draft: question.draft,
      choices: ["A. 当前方案", "B. 其他方案"],
      replies: ["A. 当前方案（" + question.draft + "）", "B. 其他方案："],
    };
  return {
    legend: question.type === "multiple" ? legend + "（可多选）" : legend,
    replyPrefix,
    multiple: question.type === "multiple",
    choices: question.options.map((option, i) => "ABCDEFGH"[i] + ". " + option),
  };
}

function inlineChoices(line: string): ChoiceGroup | undefined {
  const markers = [...line.matchAll(/(^|[\s：:；;])([A-Z])[.．、)）]\s*/g)];
  if (
    markers.length < 2 ||
    markers.some((marker, i) => marker[2].charCodeAt(0) !== "A".charCodeAt(0) + i)
  )
    return;
  const heading = line.slice(0, markers[0].index + markers[0][1].length).trim();
  const replyPrefix = line.match(numberedLine)?.[1];
  const numberedOptions = replyPrefix && /[：:]$/.test(heading);
  if (!numberedOptions && !/[？?]|选择|选哪|是否|单选|多选/.test(heading)) return;
  const legend = heading.replace(/[：:]$/, "").trimEnd();
  const options = markers.map((marker, i) =>
    line
      .slice(marker.index + marker[0].length, markers[i + 1]?.index)
      .trim()
      .replace(/[；;]\s*$/, ""),
  );
  if (options.some((option) => !option)) return;
  return {
    legend,
    choices: options.map((option, i) => markers[i][2] + ". " + option),
    multiple: /多选|可选多项/.test(legend),
    replyPrefix,
  };
}

function confirmationChoices(line: string): ChoiceGroup | undefined {
  const number = line.match(numberedLine)?.[1];
  const prompt = line.match(/^[^？?]*是否[^？?]*[？?]/)?.[0];
  if (!number || !prompt || /还是|如何|哪(?:个|种|些)/.test(prompt)) return;
  let choices = ["是", "否"];
  if (/同时满足/.test(prompt) && /\bAND\b/i.test(prompt))
    choices = ["同时满足（AND）", "满足任一条件（OR）"];
  else if (/是否采用/.test(prompt))
    choices = ["采用上述规则", "使用其他规则"];
  return { legend: line.trim(), choices, multiple: false, replyPrefix: number };
}

function separateConclusion(text: string) {
  if (text.includes("```")) return text;
  return text.replace(
    /([。！？?])[ \t]*(?:\r?\n[ \t]*)?(?=确认(?:以上|上述)(?:事项|问题|选项|内容)后[，,])/,
    "$1\n\n",
  );
}

function replyParts(text: string): ReplyPart[] {
  if (text.includes("```")) return [text];
  const lines = text.split("\n");
  const parts: ReplyPart[] = [];
  let start = 0;
  for (const [i, line] of lines.entries()) {
    const options = inlineChoices(line) ?? confirmationChoices(line);
    if (!options) continue;
    if (i > start) parts.push(lines.slice(start, i).join("\n"));
    parts.push(options);
    start = i + 1;
  }
  if (parts.length) {
    if (start < lines.length) parts.push(lines.slice(start).join("\n"));
    return parts;
  }
  const optionLine = /^\s*(?:[-*]|\d+[.)、])\s+/;
  const options = lines.filter((line) => optionLine.test(line));
  if (options.length > 1) {
    const intro = lines
      .slice(0, lines.findIndex((line) => optionLine.test(line)))
      .join("\n");
    const labels = options.map((line) => line.replace(optionLine, "").trim());
    const hasCheckboxes = labels.every((label) => /^\[[ xX]\]/.test(label));
    if (
      !hasCheckboxes &&
      (!/单选|多选|请选择|可选多项/.test(intro) ||
        labels.some((label) => /[？?]/.test(label)))
    )
      return [text];
    return [
      lines.filter((line) => !optionLine.test(line)).join("\n"),
      {
        choices: labels.map((label) => label.replace(/^\[[ xX]\]\s*/, "")),
        multiple: hasCheckboxes || /多选|可选多项/.test(intro),
      },
    ];
  }
  const match = text.match(
    /([^。！？?\n，,]+)[，,]?还是([^。？?\n]+)[？?]\s*$/,
  );
  if (match)
    return [
      text,
      {
        choices: [match[1].replace(/^(想要|想|希望|选择|是)/, ""), match[2]],
        multiple: false,
      },
    ];
  return [text];
}
function Choices({
  choices,
  multiple,
  legend,
  replyPrefix,
  draft,
  replies,
  insert,
}: ChoiceGroup & { insert?: (s: string) => void }) {
  const [selected, choose] = useState<number[]>([]);
  const [alternative, setAlternative] = useState("");
  const group = useId();
  const needsAlternative = !!draft && selected.includes(1);
  return (
    <fieldset className="choices" disabled={!insert}>
      <legend>{legend ?? (multiple ? "可选多项" : "单项选择")}</legend>
      {draft && <p className="choiceDraft">当前方案 · {draft}</p>}
      {choices.map((c, i) => (
        <label key={i}>
          <input
            type={multiple ? "checkbox" : "radio"}
            name={multiple ? undefined : group}
            checked={selected.includes(i)}
            onChange={() =>
              choose(
                multiple
                  ? selected.includes(i)
                    ? selected.filter((x) => x !== i)
                    : [...selected, i]
                  : [i],
              )
            }
          />
          {c}
        </label>
      ))}
      {insert && needsAlternative && (
        <input
          className="choiceAlternative"
          type="text"
          aria-label="填写其他方案"
          placeholder="填写其他方案"
          value={alternative}
          onChange={(e) => setAlternative(e.target.value)}
        />
      )}
      {insert && selected.length > 0 && (
        <button
          type="button"
          className="textAction"
          disabled={needsAlternative && !alternative.trim()}
          onClick={() => {
            const label = selected
              .map((i) => replies?.[i] ?? choices[i])
              .join("、");
            const answer = needsAlternative ? label + alternative.trim() : label;
            insert(replyPrefix ? replyPrefix + " " + answer : answer);
          }}
        >
          填入回复 <CornerDownLeft size={13} />
        </button>
      )}
    </fieldset>
  );
}
function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown skipHtml components={{ img: ({ alt }) => <span>{alt}</span> }}>
        {text}
      </Markdown>
    </div>
  );
}

export function AgentChat({
  t,
  act,
  busy,
  msg,
  set,
}: {
  t: Task;
  act: (a: Action) => Promise<boolean>;
  busy: boolean;
  msg: string;
  set: (text: string) => void;
}) {
  const [quick, toggle] = useState(false);
  const log = useRef<HTMLDivElement>(null),
    editor = useRef<HTMLTextAreaElement>(null),
    prev = useRef(t.messages.length);
  const focusReply = useRef(false);
  useEffect(() => {
    if (t.messages.length > prev.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
    prev.current = t.messages.length;
  }, [t.messages.length]);
  useEffect(() => {
    if (!focusReply.current || !editor.current) return;
    focusReply.current = false;
    editor.current.focus();
    editor.current.setSelectionRange(msg.length, msg.length);
  }, [msg]);
  function insert(s: string) {
    focusReply.current = true;
    set(msg ? msg + "\n" + s : s);
    toggle(false);
  }
  async function send() {
    if (
      !busy &&
      msg.trim() &&
      (await act({ kind: "message", text: msg.trim() }))
    )
      set("");
  }
  return (
    <section className="surface chat">
      <header className="paneTitle">
        <span className="paneIcon">
          <MessageSquareText />
        </span>
        <h2>需求对话</h2>
      </header>
      <div
        className="transcript"
        ref={log}
        role="region"
        aria-label="对话记录"
        tabIndex={0}
      >
        {t.messages.map((m, i) => {
          const ai = m.role === "assistant";
          const text = ai ? separateConclusion(m.text) : m.text;
          const interactive =
            ai && t.status === "draft" && i === t.messages.length - 1;
          const parts =
            ai && m.questions
              ? [text, ...m.questions.map(questionGroup)]
              : interactive
                ? replyParts(text)
                : [text];
          return (
            <article className={"turn " + (ai ? "agent" : "human")} key={i}>
              <div className="speaker">
                <span className="speakerIcon">
                  {ai ? <Terminal size={15} /> : <CircleUserRound size={17} />}
                </span>
                <strong>{ai ? "交付助手" : "我"}</strong>
              </div>
              <div className="turnText">
                {parts.map((part, index) =>
                  typeof part === "string" ? (
                    part.trim() && <ChatMarkdown key={index} text={part} />
                  ) : (
                    <Choices
                      key={index}
                      {...part}
                      insert={interactive && !busy ? insert : undefined}
                    />
                  ),
                )}
              </div>
            </article>
          );
        })}
        {t.logs.length > 0 && (
          <details className="trace">
            <summary>
              <ChevronRight />
              <Terminal size={14} />
              Agent 操作记录
            </summary>
            {t.logs.map((l, i) => (
              <p key={i}>
                <time>{timeOf(l.at)}</time> <b>{l.stage}</b> {l.text}
              </p>
            ))}
          </details>
        )}
      </div>
      {t.status === "draft" && (
        <div className="composerDock">
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              ref={editor}
              readOnly={busy}
              aria-label="补充需求"
              value={msg}
              onChange={(e) => set(e.target.value)}
              rows={2}
              placeholder="补充需求…"
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="tools">
              <button
                type="button"
                aria-expanded={quick}
                onClick={() => toggle(!quick)}
              >
                <TextQuote size={15} />
                快捷回复
              </button>
              <button
                className="send"
                title="发送消息（Ctrl / ⌘ + Enter）"
                aria-label="发送消息"
                disabled={!msg.trim() || busy}
              >
                {busy ? <LoaderCircle className="spin" /> : <ArrowUp />}
              </button>
            </div>
            {quick && (
              <div
                className="quickMenu"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    toggle(false);
                    editor.current?.focus();
                  }
                }}
              >
                <div>
                  <strong>补充需求</strong>
                  <button
                    type="button"
                    aria-label="关闭快捷回复"
                    onClick={() => toggle(false)}
                  >
                    <X size={14} />
                  </button>
                </div>
                <Choices
                  multiple={false}
                  choices={[
                    "沿用当前需求范围。",
                    "我想补充一个边界情况。",
                    "请进一步说明验收方式。",
                  ]}
                  insert={insert}
                />
                {t.card.criteria.length > 0 && (
                  <>
                    <h4>
                      <ListChecks size={14} />
                      引用验收标准
                    </h4>
                    <Choices
                      multiple
                      choices={t.card.criteria}
                      insert={insert}
                    />
                  </>
                )}
              </div>
            )}
          </form>
        </div>
      )}
    </section>
  );
}
