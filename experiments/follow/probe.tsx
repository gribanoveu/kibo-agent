import { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ChatPanel } from "../../src/components/ChatPanel";
import { Composer } from "../../src/components/Composer";
import { emptyTurn, type Block } from "../../src/lib/chatTurnReducer";
import "@fontsource-variable/rubik/index.css";
import "@fontsource/ibm-plex-sans/400.css";
import "../../src/styles/tokens.css";
import "../../src/App.css";

const root = createRoot(document.querySelector("#root")!);
const status = document.querySelector("#status")!;
const log = document.querySelector<HTMLAnchorElement>("#log")!;
const events: { top: number; event: string; [key: string]: unknown }[] = [];
const failures: string[] = [];
const since = Date.now();
const flushLayout = new URLSearchParams(location.search).get("flush") === "1";
let layoutReads = 0;
const blocks: Block[] = [{ kind: "user", id: "start", text: "Проверь проект" }];
const queued: { id: number; text: string }[] = [];
const steered: { id: string; text: string }[] = [];
let current = 3;
let noteId = 0;
let sendRevision = 0;
let awaitingReply: { id: string; text: string } | undefined;
let phase = "Открытие";
const noop = () => {};

function Fixture() {
  const [queueList, setQueueList] = useState<HTMLUListElement | null>(null);
  return <>
    <ChatPanel sendRevision={sendRevision} queueList={queueList} chatId="probe" onDecide={noop}
      turn={{ ...emptyTurn(), blocks: [...blocks], status: "running", runningSince: since }}
      checklist={Array.from({ length: 10 }, (_, i) => ({
        id: String(i), title: "Задача " + i,
        status: i < current ? "completed" : i === current ? "inProgress" : "pending",
      }))}
      steered={[...steered]} onWithdraw={noop} />
    <Composer queueRef={setQueueList} running stacked draftKey="follow-probe" queued={[...queued]}
      onQueue={text => queued.push({ id: ++queueId, text })}
      onUnqueue={id => queued.splice(queued.findIndex(item => item.id === id), 1)}
      onSend={text => { awaitingReply = { id: String(++noteId), text }; }}
      onStop={noop} conversation="agent" onConversation={noop} approvalMode="ask"
      onApprovalMode={noop} folderOpen={false} models={{ choices: [], current: null }}
      onModel={noop} onEffort={noop} onLoadModels={noop} usage={null} context={null} onCompact={noop} />
  </>;
}

function render() {
  const commit = () => flushSync(() => root.render(<Fixture />));
  if (!flushLayout) return commit();
  // Force a real layout while React has removed the old row but has yet
  // to insert its replacement. No synthetic scroll positions are assigned.
  const remove = Node.prototype.removeChild;
  try {
    Node.prototype.removeChild = function<T extends Node>(this: Node, child: T): T {
      const thread = this instanceof Element && this.closest(".thread");
      const removed = remove.call(this, child) as T;
      if (thread) {
        void thread.scrollHeight;
        layoutReads++;
      }
      return removed;
    };
    commit();
  } finally {
    Node.prototype.removeChild = remove;
  }
}

function stream(lines: number) {
  blocks.push({ kind: "message", round: blocks.length, id: String(blocks.length),
    text: Array.from({ length: lines }, (_, i) => "Строка ответа " + i).join("  \n") });
  render();
}

let queueId = 0;
stream(65);
const box = document.querySelector<HTMLElement>(".thread")!;
const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
const frame = () => new Promise(requestAnimationFrame);
const gap = () => box.scrollHeight - box.clientHeight - box.scrollTop;
function record(event: string) {
  events.push({ ms: Math.round(performance.now()), phase, event, top: box.scrollTop,
    height: box.scrollHeight, viewport: box.clientHeight, gap: gap(),
    anchor: box.style.overflowAnchor, button: !!document.querySelector(".scroll-to-bottom"),
    todo: document.querySelector(".task-ticker-list")?.scrollTop, current,
    queue: queued.length, pending: steered.length });
}
// Distinguish JS writes (the spring) from native scrolls and layout clamps.
const scroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
Object.defineProperty(box, "scrollTop", {
  get: scroll.get,
  set(value) {
    scroll.set!.call(box, value);
    record("write:" + value);
  },
});
for (const name of ["scroll", "wheel", "keydown", "pointerdown", "input", "click"]) {
  document.addEventListener(name, e => {
    const key = e instanceof KeyboardEvent ? (e.altKey ? "Alt+" : "") + e.code : "";
    record(name + key + ":" + (e.target as HTMLElement).className);
  }, true);
}
const observer = new ResizeObserver(entries => entries.forEach(e => record("resize:" + e.target.className)));
for (const el of [box, box.firstElementChild!, input]) observer.observe(el);

const atEnd = () => Math.abs(gap()) <= 2;
async function check(name: string, action: () => void, expected = atEnd, watchBackstep = false) {
  phase = status.textContent = name;
  const priorFailures = failures.length;
  const start = events.length;
  record("before");
  action();
  const deadline = performance.now() + 3000;
  let stable = 0;
  do {
    await frame();
    // rAF precedes ResizeObserver. Keep the raw measurement, then check
    // where layout and the observer actually left the thread for paint.
    record("before-layout");
    await new Promise<void>(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
    record("frame");
    stable = expected() ? stable + 1 : 0;
  } while (stable < 6 && performance.now() < deadline);
  if (stable < 6) failures.push(name);
  // A spring that recovers before the deadline can hide a whole-screen jump.
  if (watchBackstep) {
    let high = events[start].top;
    let drop = 0;
    for (const e of events.slice(start)) {
      if (e.event === "before-layout") continue;
      high = Math.max(high, e.top);
      drop = Math.max(drop, high - e.top);
    }
    if (drop > 2) failures.push(name + " — скачок назад на " + drop + " px");
    if (events.slice(start).some(e => e.anchor === "auto" || e.button)) {
      failures.push(name + " — появилась кнопка возврата или включилась привязка");
    }
  }
  record(failures.length > priorFailures ? "FAIL" : "PASS");
}

function typeDraft(text: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function send(altKey: boolean, defer = false) {
  if (!input.value) typeDraft("Дополнительная проверка");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", altKey, bubbles: true }));
  if (!altKey && !defer) acceptNote();
  else render();
}

function acceptNote() {
  if (!awaitingReply) throw new Error("Сообщение не отправлено");
  sendRevision++;
  steered.push(awaitingReply);
  awaitingReply = undefined;
  render();
}

function applyNote() {
  const note = steered.shift()!;
  blocks.push({ ...note, kind: "steer", id: "steer:" + note.id });
  current++;
  render();
}

async function run() {
  await document.fonts.ready;
  await check("Открытие", noop, () => box.scrollTop > 0 && gap() <= 2 && !!document.querySelector(".task-ticker"));
  await check("Alt+Enter", () => send(true), () => !!document.querySelector(".composer-queue li") && gap() <= 2);
  await check("Рост после очереди", () => { current++; stream(10); }, atEnd, true);
  typeDraft("Проверить ещё один файл\n".repeat(5));
  await frame();
  stream(12);
  await frame();
  await check("Очередь во время ответа", () => {
    current++;
    send(true);
  }, () => queued.length === 2 && gap() <= 2);
  await check("Раскрытие карточки", () => {
    document.querySelectorAll<HTMLButtonElement>(".composer-queue-text")[1].click();
  }, () => !!document.querySelector(".composer-queue-text.open") && gap() <= 2);
  await check("Рост с раскрытой карточкой", () => stream(8), atEnd, true);
  await check("Удаление из очереди", () => {
    document.querySelector<HTMLButtonElement>(".composer-queue-back")!.click();
    render();
  });
  await check("Очистка очереди", () => {
    document.querySelector<HTMLButtonElement>(".composer-queue-back")!.click();
    render();
  }, () => !queued.length && gap() <= 2);
  await check("Enter", () => send(false), () => !!document.querySelector(".unread") && gap() <= 2, true);
  await check("Модель прочитала заметку", applyNote, atEnd, true);
  await check("Рост после заметки", () => stream(60), atEnd, true);
  await check("Новое сообщение", () => {
    sendRevision++;
    blocks.push({ kind: "user", id: "next", text: "Запусти тесты" });
    render();
  }, atEnd, true);
  await check("Короткий ответ", () => stream(2));
  const command: Extract<Block, { kind: "tool" }> = {
    kind: "tool", name: "Bash", arguments: JSON.stringify({ command: "bun test" }),
    round: blocks.length, id: "cmd", status: "running", output: "",
  };
  await check("Запуск команды", () => { blocks.push(command); render(); });
  const viewport = box.clientHeight;
  await check("Многострочный ввод", () => typeDraft("Посмотри ещё логи\n".repeat(6)),
    () => box.clientHeight < viewport);
  // Composer clears before the asynchronous steering command returns.
  await check("Enter во время команды", () => send(false, true),
    () => box.clientHeight === viewport && atEnd(), true);
  await check("Второе сообщение", acceptNote, atEnd, true);
  await check("Команда завершена", () => {
    blocks[blocks.length - 1] = { ...command, status: "done", result: "ok" };
    applyNote();
  }, atEnd, true);
  await check("Рост после команды", () => stream(45), atEnd, true);
  await check("Прокрутка вверх", () => {
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    box.scrollTop -= 200;
  }, () => !!document.querySelector(".scroll-to-bottom"));
  const top = box.scrollTop;
  await check("Очередь при чтении", () => send(true), () => queued.length === 1 && box.scrollTop === top);
  await check("Чтение во время роста", () => stream(8), () => box.scrollTop === top);
  await check("Возврат вниз", () => document.querySelector<HTMLButtonElement>(".scroll-to-bottom")!.click());
  await check("Продолжение ответа", () => stream(10), atEnd, true);

  // The column can be measured twice with the final size unchanged.
  const column = document.querySelector<HTMLElement>("#root")!;
  const height = column.clientHeight;
  const previousStyle = column.style.cssText;
  column.style.flex = "none";
  column.style.height = height + "px";
  for (const extra of [90, 180]) {
    await check("Временное увеличение на " + extra, () => {
      column.style.height = height + extra + "px";
      void box.clientHeight;
      column.style.height = height + "px";
    });
  }
  await check("Рост после двух пересчётов", () => stream(10));
  await check("Уменьшение окна", () => { column.style.height = height - 90 + "px"; });
  await check("Возврат размера окна", () => { column.style.cssText = previousStyle; });

  await check("Чтение у края", () => {
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: -32, bubbles: true }));
    box.scrollTop -= 32;
  }, () => Math.abs(gap() - 33) <= 2);
  const tail = box.querySelector<HTMLElement>(".turn-tail")!;
  const y = tail.getBoundingClientRect().top;
  const still = () => tail.isConnected && Math.abs(tail.getBoundingClientRect().top - y) <= 3;
  await check("Изменение выше читаемой строки", () => {
    const old = blocks[1];
    if (old.kind !== "message") throw new Error("Нет первого ответа");
    blocks[1] = { ...old, text: old.text + "  \nСтрока".repeat(10) };
    render();
  }, still);
  await check("Ответ стал короче на строку", () => {
    const last = blocks[blocks.length - 1];
    if (last.kind !== "message") throw new Error("Нет последнего ответа");
    blocks[blocks.length - 1] = { ...last, text: last.text.split("\n").slice(0, -1).join("\n") };
    render();
  }, still);
  await check("Чтение после сокращения", () => stream(20), still);
  await check("Заметка A", () => send(false));
  await check("Заметка B", () => send(false));
  const away = box.scrollTop - 320;
  await check("Чтение перед отзывом", () => {
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: -320, bubbles: true }));
    box.scrollTop = away;
  }, () => Math.abs(box.scrollTop - away) <= 2);
  await check("Отзыв B оставляет A", () => {
    steered.pop();
    render();
  }, () => steered.length === 1 && Math.abs(box.scrollTop - away) <= 2);
  await check("Принятие A при чтении", applyNote, () => Math.abs(box.scrollTop - away) <= 2);
}
run().catch(error => failures.push(String(error))).finally(() => {
  observer.disconnect();
  const startedAt = new Date(since).toISOString();
  const steps = events.filter(e => e.event === "PASS" || e.event === "FAIL").length;
  const result = failures.length ? "FAIL — " + failures.join(", ") : "PASS";
  status.textContent = `${result} · Этапов ${steps} · ${new Date(since).toLocaleTimeString("ru-RU")}`;
  log.download = `follow-${steps}-${startedAt.replace(/[:.]/g, "-")}.json`;
  log.href = URL.createObjectURL(new Blob([JSON.stringify({ startedAt, steps, flushLayout, layoutReads, nativeAnchor: CSS.supports("overflow-anchor", "auto"), browser: navigator.userAgent,
    width: innerWidth, height: innerHeight, failures, events }, null, 2)], { type: "application/json" }));
  log.hidden = false;
});
