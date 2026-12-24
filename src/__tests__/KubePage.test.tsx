import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import type { PageContext } from "../components/pages";

// Only standalone pods have sidebar rows. Open a deployment to see its pods.

type Call = { command: string; args?: Record<string, unknown> };
let calls: Call[] = [];
let failing: Record<string, unknown> = {};
/** A pods read that never answers: what the page shows while the cluster is slow. */
let slowPods = false;
let setupAnswer: unknown = null;
let pods: unknown[] = [];
let deployments: unknown[] = [];
let pod: unknown = null;
let logsFor: (args: Record<string, unknown>) => unknown = () => ({ containers: ["app"], container: "app", previous: false, text: "" });
let namespaces: string[] = ["orders"];
let pinValue: unknown = { kubeconfig: "prod", context: null, namespace: null, writes: false };
let manifest: string | Promise<string> = "apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: api, namespace: orders}\nspec:\n  replicas: 2\n";
let preview: unknown = { place: "context eks · namespace orders", summary: "", notes: [] as string[], production: false, diffs: [] as unknown[] };
let done: unknown = { text: "", summary: "" };

/** A chip of the bar, by its tooltip. */
const chip = (title: string) => screen.getByTitle(title);

mock.module("@tauri-apps/api/core", () => ({
  Channel: class { id = 123; },
  invoke: (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (failing[command]) return Promise.reject(failing[command]);
    switch (command) {
      case "kube_settings_get":
        return Promise.resolve({
          configs: [
            { name: "prod", path: "/home/me/.kube/prod", production: false },
            { name: "staging", path: "/home/me/.kube/staging", production: false },
          ],
          active: "prod",
        });
      case "kube_page_pin":
        return Promise.resolve(pinValue);
      case "kube_page_pin_set":
        return Promise.resolve(null);
      case "kube_page_setup": {
        if (setupAnswer === "slow") return new Promise(() => {});
        if (setupAnswer) return Promise.resolve(setupAnswer);
        const pin = args?.pin as { namespace?: string | null } | null;
        return Promise.resolve({
          state: "pinned",
          kubeconfig: "prod",
          production: false,
          context: "eks",
          cluster: "orders-cluster",
          namespace: pin?.namespace ?? "orders",
          version: "v1.35.0",
          unreachable: null,
        });
      }
      case "kube_contexts":
        return Promise.resolve({ contexts: [{ name: "eks", cluster: "orders-cluster", namespace: "orders" }], current: "eks" });
      case "kube_namespaces":
        return Promise.resolve({ kubeconfig: namespaces, typed: [], cluster: [], clusterError: null });
      case "kube_page_pods":
        return slowPods ? new Promise(() => {}) : Promise.resolve(pods);
      case "kube_page_deployments":
        return Promise.resolve(deployments);
      case "kube_page_pod":
        return Promise.resolve(pod);
      case "kube_log_live":
        return new Promise(() => {});
      case "kube_page_logs":
        return Promise.resolve(logsFor(args ?? {}));
      case "kube_page_manifest":
        return Promise.resolve(manifest);
      case "kube_page_scale_preview":
      case "kube_page_restart_preview":
      case "kube_page_apply_preview":
        return Promise.resolve({ uid: "api-uid", revision: "reviewed", ...preview as object });
      case "kube_page_scale":
      case "kube_page_restart":
      case "kube_page_apply":
        return Promise.resolve(done);
      default:
        return Promise.resolve(null);
    }
  },
  transformCallback: (callback: unknown) => callback,
}));

const listeners = new Map<string, Set<(message: { payload: unknown }) => void>>();
const emit = (channel: string, payload: unknown) => listeners.get(channel)?.forEach((handler) => handler({ payload }));
mock.module("@tauri-apps/api/event", () => ({
  listen: (channel: string, handler: (message: { payload: unknown }) => void) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel)!.add(handler);
    return Promise.resolve(() => listeners.get(channel)!.delete(handler));
  },
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { KubePage } = await import("../components/pages/kube/KubePage");

const page = {
  openPane: () => {},
  openPage: () => {},
  openChat: () => {},
  removeChat: async () => true,
  chats: [],
} as unknown as PageContext;

const asked = (command: string) => calls.filter((call) => call.command === command);

beforeEach(() => {
  calls = [];
  listeners.clear();
  failing = {};
  slowPods = false;
  setupAnswer = null;
  namespaces = ["orders"];
  pinValue = { kubeconfig: "prod", context: null, namespace: null, writes: false };
  manifest = "apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: api, namespace: orders}\nspec:\n  replicas: 2\n";
  preview = { place: "context eks · namespace orders", summary: "", notes: [], production: false, diffs: [] };
  done = { text: "", summary: "" };
  pods = [
    { name: "api-7c9", ready: "2/2", status: "Running", restarts: 0, age: "5m", problem: false, owner: "api" },
    { name: "api-7ca", ready: "0/1", status: "CrashLoopBackOff", restarts: 7, age: "2m", problem: true, owner: "api" },
    { name: "migrate-once", ready: "0/1", status: "Completed", restarts: 0, age: "3m", problem: false, owner: null },
  ];
  deployments = [
    { uid: "api-uid", name: "api", ready: "2/2", replicas: 2, upToDate: 2, available: 2, age: "1h", rollout: "2 of 2 pods up to date and available", stuck: false },
    { uid: "worker-uid", name: "worker", ready: "0/1", replicas: 1, upToDate: 1, available: 0, age: "1h", rollout: "no progress within its deadline", stuck: true },
  ];
  pod = {
    name: "api-7ca",
    status: "CrashLoopBackOff",
    ready: "0/1",
    restarts: 7,
    age: "2m",
    node: "node-1",
    findings: ["container app: 7 restarts", "container app: last ended Error (exit code 1), 1m ago"],
    containers: ["app", "proxy"],
    container: "app",
    previous: true,
  };
  logsFor = (args) => ({
    containers: ["app", "proxy"],
    container: String(args.container ?? "app"),
    previous: args.previous === null || args.previous === undefined ? true : Boolean(args.previous),
    text: "panic: boom\n",
  });
});

const renderPage = () => render(<KubePage {...page} />);
/** The tree on the left: the deployments and the pods of the namespace. */
const list = () => screen.getByRole("navigation");
const rowOf = (name: string) => within(list()).getByRole("button", { name });
const closeTab = (name: string) => screen.getByRole("button", { name: `Close ${name}` });
const refresh = () => screen.getByRole("button", { name: "Refresh" });

describe("the Kubernetes page", () => {
  test("an unready target says what is wrong instead of a list", async () => {
    setupAnswer = { state: "missing", kubeconfig: "prod" };
    renderPage();
    await waitFor(() => expect(screen.getByText('The kubeconfig "prod" is not on disk any more.')).toBeTruthy());
    expect(asked("kube_page_pods").length).toBe(0);
  });

  test("a page with no kubeconfig says where to add one", async () => {
    setupAnswer = { state: "notSet" };
    renderPage();
    await waitFor(() => expect(screen.getByText("No kubeconfig is set up yet — add one in Settings → Kubernetes.")).toBeTruthy());
  });

  test("lists the pods of the pinned namespace, and reads the cluster again on Refresh", async () => {
    renderPage();
    await screen.findByRole("button", { name: "api" });
    expect(rowOf("api").querySelector(".kube-page-dot")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Pod api-7ca/ }).textContent).toContain("CrashLoopBackOff");
    expect(screen.getByText("Pick a pod or a deployment on the left to see it here.")).toBeTruthy();
    expect(asked("kube_page_pods")[0].args).toEqual({ pin: { kubeconfig: "prod", context: "eks", namespace: "orders", writes: false } });
    expect(screen.getByText("version v1.35.0")).toBeTruthy();

    pods = [{ name: "api-7c9", ready: "2/2", status: "Running", restarts: 0, age: "6m", problem: false, owner: "api" }];
    fireEvent.click(refresh());
    await waitFor(() => expect(rowOf("api").querySelectorAll(".kube-page-dot").length).toBe(0));
    expect(asked("kube_page_pods").length).toBe(2);
  });

  test("the sidebar shows deployments and standalone pods, leaving owned pods in the deployment", async () => {
    pods.push({ name: "starting", ready: "1/2", status: "Running", restarts: 0, owner: null, problem: false });
    renderPage();
    await screen.findByRole("button", { name: "api" });
    expect(rowOf("api").textContent).toContain("2/2");
    expect(rowOf("api").querySelector(".kube-page-row-meta")).toBeNull();
    expect(rowOf("worker").textContent).toContain("no progress within its deadline");
    expect(within(list()).queryByText("api-7c9")).toBeNull();
    expect(within(list()).queryByText("api-7ca")).toBeNull();
    expect(rowOf("starting").textContent).toContain("Running · 1/2");
    expect(rowOf("migrate-once").textContent).toContain("Completed");
    fireEvent.click(rowOf("Standalone pods"));
    expect(within(list()).queryByText("migrate-once")).toBeNull();
    fireEvent.click(rowOf("Standalone pods"));
    expect(rowOf("migrate-once")).toBeTruthy();
  });

  test("search by pod name and problem filtering surface the parent deployment", async () => {
    renderPage();
    await screen.findByRole("button", { name: "api" });
    const search = screen.getByRole("textbox", { name: "Find a resource" });
    fireEvent.change(search, { target: { value: "7CA" } });
    expect(rowOf("api")).toBeTruthy();
    expect(within(list()).queryByText("worker")).toBeNull();
    expect(within(list()).queryByText("api-7ca")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(screen.getByRole("button", { name: "Show only problems" }));
    expect(rowOf("worker")).toBeTruthy();
    expect(rowOf("api")).toBeTruthy();
    expect(within(list()).queryByText("migrate-once")).toBeNull();
    expect(asked("kube_page_pods")).toHaveLength(1);
  });

  test("the overview links to a problem pod and returning keeps its tab", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    await screen.findByText("panic: boom");
    fireEvent.click(screen.getByRole("button", { name: "Namespace overview" }));
    expect(screen.getByRole("tab", { name: /api-7ca/ }).getAttribute("aria-selected")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /Pod api-7ca/ }));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(asked("kube_page_logs")).toHaveLength(1);
  });

  test("an empty namespace says so", async () => {
    pods = [];
    deployments = [];
    renderPage();
    await waitFor(() => expect(screen.getByText("Nothing in this namespace — no deployments and no pods.")).toBeTruthy());
  });

  test("a pod opens in a tab with its findings and the log the pod suggests", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    await waitFor(() => expect(screen.getByText("panic: boom")).toBeTruthy());
    expect(screen.getByRole("tab", { name: /api-7ca/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("CrashLoopBackOff")).toBeTruthy();
    expect(screen.getByText("container app: 7 restarts")).toBeTruthy();
    expect(asked("kube_page_pod")[0].args?.name).toBe("api-7ca");
    expect(asked("kube_page_logs")[0].args).toEqual({ pin: expect.anything(), pod: "api-7ca", container: null, previous: null, tail: null });
    // The pod's own word: its previous log explains a container in CrashLoopBackOff.
    expect(screen.getByRole("switch", { name: "Previous" }).getAttribute("aria-checked")).toBe("true");
  });

  test("Live replaces the snapshot, holds the reader's place, counts new lines and stops on close", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    fireEvent.click(await screen.findByRole("switch", { name: "Previous" }));
    const live = await screen.findByRole("switch", { name: "Live" });
    expect(asked("kube_log_live")).toHaveLength(0);
    fireEvent.click(live);
    const args = asked("kube_log_live")[0].args!;
    expect(args).toMatchObject({ pod: "api-7ca", container: "app" });
    const channel = args.channel as { id: number; onmessage: (batch: unknown) => void };
    const push = (lines: string[]) => act(() => {
      channel.onmessage({ lines, bytes: lines.join("\n").length + 1, count: lines.length });
    });
    channel.onmessage(null);
    expect(asked("kube_log_control").at(-1)?.args).toEqual({ id: channel.id, stop: false });
    push(["first"]);
    expect(screen.queryByText("panic: boom")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pause log display" }));
    push(["second", "third"]);
    expect(screen.getByText("first")).toBeTruthy();
    expect(screen.queryByText("third")).toBeNull();
    expect(screen.getByText("+2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume at latest line" }));
    expect(screen.getByText("third")).toBeTruthy();
    const log = screen.getByLabelText("Logs");
    Object.defineProperties(log, { clientHeight: { value: 100 }, scrollHeight: { value: 300 } });
    fireEvent.scroll(log, { target: { scrollTop: 10 } });
    push(Array.from({ length: 2000 }, (_, i) => "row " + i));
    expect(screen.getByText("+2000")).toBeTruthy();
    expect(screen.getByText("first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest line" }));
    expect(screen.getByText("row 1999")).toBeTruthy();
    expect(log.querySelectorAll(".kube-page-log-line").length).toBeLessThan(100);
    fireEvent.click(closeTab("api-7ca"));
    expect(asked("kube_log_control").at(-1)?.args).toEqual({ id: channel.id, stop: true });
    push(["stale"]);
    expect(screen.queryByText("stale")).toBeNull();
  });

  test("find searches the whole live buffer and holds matches until Escape", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    fireEvent.click(await screen.findByRole("switch", { name: "Previous" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Live" }));
    const channel = asked("kube_log_live")[0].args!.channel as { onmessage: (batch: unknown) => void };
    const lines = Array.from({ length: 2000 }, (_, i) => i === 5 ? "[ERR] first" : i === 1998 ? "[err] last" : "ok");
    act(() => channel.onmessage({ lines, bytes: lines.join("\n").length + 1, count: lines.length }));
    expect(screen.queryByText("[ERR] first")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search logs" }));
    const input = screen.getByRole("textbox", { name: "Search logs" });
    fireEvent.change(input, { target: { value: "[err]" } });
    const current = () => screen.getByLabelText("Logs").querySelector('mark[aria-current="true"]')?.textContent;
    expect(current()).toBe("[ERR]");
    expect(screen.getByText("1 / 2")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(current()).toBe("[err]");
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", shiftKey: true });
    expect(current()).toBe("[ERR]");
    act(() => channel.onmessage({ lines: ["new"], bytes: 4, count: 1 }));
    expect(screen.getByText("+1")).toBeTruthy();
    fireEvent.change(input, { target: { value: "absent" } });
    expect(screen.getByText("0 / 0")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Search logs" })).toBeNull();
    expect(screen.getByText("new")).toBeTruthy();
  });

  test("a failed Live connection keeps the snapshot and allows retry", async () => {
    failing.kube_log_live = "stream forbidden";
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    fireEvent.click(await screen.findByRole("switch", { name: "Previous" }));
    const live = await screen.findByRole("switch", { name: "Live" });
    fireEvent.click(live);
    expect(await screen.findByText("stream forbidden")).toBeTruthy();
    expect(live.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("panic: boom")).toBeTruthy();
  });

  test("pod log rows preserve indentation and blank lines without adding a trailing row", async () => {
    logsFor = () => ({ containers: ["app"], container: "app", previous: false, text: "first\r\n\r\n  last\r\n" });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    const log = await screen.findByLabelText("Logs");
    expect(Array.from(log.querySelectorAll(".kube-page-log-line"), (line) => line.textContent)).toEqual(["first", "", "  last"]);
  });

  test("a row already open brings its tab back instead of opening another", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    fireEvent.click(screen.getByRole("button", { name: /api-7c9.*Logs/ }));
    fireEvent.click(rowOf("api"));
    fireEvent.click(screen.getByRole("button", { name: /api-7c9.*Logs/ }));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: /api-7c9/ }).getAttribute("aria-selected")).toBe("true");
  });

  test("the Previous switch and the container menu ask for another log", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    await waitFor(() => expect(screen.getByText("panic: boom")).toBeTruthy());

    fireEvent.click(screen.getByRole("switch", { name: "Previous" }));
    await waitFor(() =>
      expect(asked("kube_page_logs").at(-1)!.args).toEqual({ pin: expect.anything(), pod: "api-7ca", container: null, previous: false, tail: null }),
    );

    fireEvent.click(chip("The container whose log to read"));
    fireEvent.click(screen.getByRole("option", { name: /proxy/ }));
    await waitFor(() =>
      expect(asked("kube_page_logs").at(-1)!.args).toEqual({ pin: expect.anything(), pod: "api-7ca", container: "proxy", previous: null, tail: null }),
    );
  });

  test("picking another namespace keeps the page's own pin and reads again", async () => {
    renderPage();
    await screen.findByRole("button", { name: "api" });
    namespaces = ["orders", "billing"];
    fireEvent.click(chip("The namespace this page lists"));
    fireEvent.click(await screen.findByRole("option", { name: /billing/ }));
    await waitFor(() =>
      expect(asked("kube_page_pin_set")[0].args).toEqual({ pin: { kubeconfig: "prod", context: null, namespace: "billing", writes: false } }),
    );
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(2));
    expect(asked("kube_page_pods")[1].args?.pin).toEqual({ kubeconfig: "prod", context: "eks", namespace: "billing", writes: false });
    expect(asked("kubeconfig_pick").length).toBe(0);
  });

  test("picking another kubeconfig there is the page's own pin, never a chat's", async () => {
    pinValue = { kubeconfig: "prod", context: "eks", namespace: "orders", writes: false };
    renderPage();
    await screen.findByRole("button", { name: "api" });
    fireEvent.click(chip("The kubeconfig this page looks at"));
    fireEvent.click(screen.getByRole("option", { name: /staging/ }));
    // The context and namespace picked belonged to the other kubeconfig: they go with it.
    await waitFor(() =>
      expect(asked("kube_page_pin_set")[0].args).toEqual({ pin: { kubeconfig: "staging", context: null, namespace: null, writes: false } }),
    );
    expect(asked("kubeconfig_pick").length).toBe(0);
    await waitFor(() => expect(asked("kube_page_setup").length).toBe(2));
  });

  test("a kubeconfig without a current context says so, and a slow probe says it is reading", async () => {
    setupAnswer = "slow";
    const { unmount } = renderPage();
    await waitFor(() => expect(screen.getByText("Reading the cluster…")).toBeTruthy());
    unmount();
    setupAnswer = { state: "noContext", kubeconfig: "prod", context: null };
    renderPage();
    await waitFor(() => expect(screen.getByText('The kubeconfig "prod" names no current context — pick one on the page.')).toBeTruthy());
  });

  test("a failed read is said on the page", async () => {
    failing.kube_page_pods = "pods is forbidden";
    renderPage();
    await waitFor(() => expect(screen.getByText(/pods is forbidden/)).toBeTruthy());
    expect(screen.queryByText("Nothing in this namespace — no deployments and no pods.")).toBeNull();
  });
});

describe("a deployment's tab", () => {
  /** Opens `api`'s tab from the tree, with its manifest read. */
  const openDeployment = async () => {
    renderPage();
    await screen.findByRole("button", { name: "api" });
    fireEvent.click(rowOf("api"));
    fireEvent.click(screen.getByRole("button", { name: "YAML" }));
    await waitFor(() => expect(asked("kube_page_manifest").length).toBe(1));
    await waitFor(() => expect(document.querySelector(".kube-page-pane:not([hidden]) .kube-page-code-box .cm-editor")).toBeTruthy());
  };
  const editor = () => EditorView.findFromDOM(document.querySelector(".kube-page-pane:not([hidden]) .kube-page-code-box .cm-editor") as HTMLElement)!;
  const type = (what: string) =>
    act(() => {
      const view = editor();
      view.dispatch({ changes: { from: view.state.doc.length, insert: what } });
    });

  test("a failed container switch never shows the previous log", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    await screen.findByText("panic: boom");
    failing.kube_page_logs = "proxy unavailable";
    fireEvent.click(chip("The container whose log to read"));
    fireEvent.click(screen.getByRole("option", { name: /proxy/ }));
    await screen.findByText(/proxy unavailable/);
    expect(chip("The container whose log to read").textContent).toContain("proxy");
    expect(screen.queryByText("panic: boom")).toBeNull();
  });

  test("a change of current context isolates the old draft", async () => {
    await openDeployment();
    type("# old context draft\n");
    setupAnswer = {
      state: "pinned", kubeconfig: "prod", production: true, context: "new-context",
      cluster: "other-cluster", namespace: "other-ns", version: "new-version", unreachable: null,
    };
    fireEvent.click(refresh());
    await screen.findByText(/new-version/);
    expect(screen.getByText("new-context")).toBeTruthy();
    expect(screen.getByText("other-ns")).toBeTruthy();
    expect(screen.getByText("View draft from eks / orders")).toBeTruthy();
    expect(document.querySelector(".kube-page-draft")?.textContent).toContain("old context draft");
    expect(screen.queryByRole("button", { name: "Save…" })).toBeNull();
    expect(asked("kube_page_manifest")).toHaveLength(1);
    fireEvent.click(rowOf("api"));
    expect(screen.getByRole("button", { name: "YAML" })).toBeTruthy();
  });

  test("a hidden page pauses the watch and keeps the editor draft", async () => {
    const view = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    fireEvent.click(screen.getByRole("button", { name: "YAML" }));
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeTruthy());
    type("# unsaved\n");
    view.rerender(<KubePage {...page} visible={false} />);
    expect(asked("kube_page_unfollow")).toHaveLength(1);
    view.rerender(<KubePage {...page} />);
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeTruthy());
    expect(editor().state.doc.toString()).toContain("# unsaved");
    expect(asked("kube_page_follow")).toHaveLength(2);
  });

  test("a replacement with the same name cannot use the open deployment's actions", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    preview = { ...preview as object, uid: "replacement" };
    fireEvent.click(screen.getByRole("button", { name: "Restart…" }));
    await screen.findByText(/changed since preview/);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked("kube_page_restart")).toHaveLength(0);
    deployments = [{ ...deployments[0] as object, uid: "replacement" }];
    fireEvent.click(refresh());
    await screen.findByText(/resource is unavailable/);
    expect(screen.queryByRole("button", { name: "Restart…" })).toBeNull();
    fireEvent.click(rowOf("api"));
    expect(screen.getByRole("button", { name: "Restart…" })).toBeTruthy();
  });

  test("a stale confirmation closes and leaves the draft ready for a fresh preview", async () => {
    await openDeployment();
    type("# pending\n");
    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    const dialog = await screen.findByRole("dialog");
    failing.kube_page_apply = { code: "kube_page.stale_preview" };
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await screen.findByText(/changed since preview/);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editor().state.doc.toString()).toContain("# pending");
    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    await screen.findByRole("dialog");
    expect(asked("kube_page_apply_preview")).toHaveLength(2);
  });

  test("a delayed reload preserves later edits", async () => {
    await openDeployment();
    type("# edit A\n");
    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    const dialog = await screen.findByRole("dialog");
    const saved = editor().state.doc.toString();
    let resolve!: (value: string) => void;
    manifest = new Promise<string>((accept) => { resolve = accept; });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(asked("kube_page_manifest")).toHaveLength(2));
    expect(editor().state.readOnly).toBe(false);
    type("# edit B\n");
    expect(editor().state.doc.toString()).toContain("edit B");
    await act(async () => resolve(saved));
    await waitFor(() => expect(editor().state.doc.toString()).toBe(saved + "# edit B\n"));
    expect((screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a deleted deployment cannot be changed", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    deployments = [];
    pods = [];
    fireEvent.click(refresh());
    await screen.findByText(/Nothing in this namespace/);
    expect(screen.queryByRole("button", { name: "Restart…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Increase replicas" })).toBeNull();
  });

  test("the overview opens related pods even when the tree is filtered, without reading YAML", async () => {
    renderPage();
    await screen.findByRole("button", { name: "api" });
    fireEvent.click(screen.getByRole("button", { name: "Show only problems" }));
    fireEvent.click(rowOf("api"));
    const panel = within(screen.getByRole("tabpanel"));
    expect(panel.getByText("2 of 2").title).toBe("2 of 2 pods up to date and available");
    expect(panel.getByText("api-7c9")).toBeTruthy();
    expect(panel.queryByText("migrate-once")).toBeNull();
    expect(panel.queryByRole("button", { name: "Save…" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: /api-7ca.*Logs/ }));
    await screen.findByText("panic: boom");
    expect(asked("kube_page_manifest")).toHaveLength(0);
  });

  test("the overview keeps the draft and returning to YAML reuses the editor", async () => {
    await openDeployment();
    type("# draft\n");
    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.queryByRole("button", { name: "Save…" })).toBeNull();
    expect((screen.getByRole("button", { name: "Increase replicas" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /YAML/ }));
    expect(editor().state.doc.toString()).toBe(`${manifest}# draft\n`);
    expect(asked("kube_page_manifest")).toHaveLength(1);
  });

  test("scaling previews the requested replica count and refreshes the list only after confirmation", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    const count = screen.getByRole("textbox", { name: "Desired replicas" }) as HTMLInputElement;
    const scale = screen.getByRole("button", { name: "Scale…" }) as HTMLButtonElement;
    expect(count.value).toBe("2");
    expect(scale.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Increase replicas" }));
    expect(count.value).toBe("3");
    preview = { ...preview as object, summary: "Deployment/api: 2 → 3 replicas", notes: ["HorizontalPodAutoscaler/api"] };
    fireEvent.click(scale);
    const dialog = await screen.findByRole("dialog", { name: "Scale Deployment/api?" });
    expect(within(dialog).getByText("HorizontalPodAutoscaler/api")).toBeTruthy();
    expect(asked("kube_page_scale_preview")[0].args).toMatchObject({ name: "api", replicas: 3 });
    expect(asked("kube_page_scale")).toHaveLength(0);
    deployments = [{ ...deployments[0] as object, ready: "2/3", replicas: 3 }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Scale" }));
    await waitFor(() => expect(rowOf("api").textContent).toContain("2/3"));
    expect(asked("kube_page_scale")).toHaveLength(1);
    expect(asked("kube_page_scale")[0].args).toEqual({ ...asked("kube_page_scale_preview")[0].args, revision: "reviewed" });
    expect(asked("kube_page_manifest")).toHaveLength(0);
  });

  test("invalid counts cannot be previewed, zero warns and cancelling leaves the deployment alone", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    const count = screen.getByRole("textbox", { name: "Desired replicas" });
    const scale = screen.getByRole("button", { name: "Scale…" }) as HTMLButtonElement;
    for (const value of ["", "-1", "1.5", "2147483648"]) {
      fireEvent.change(count, { target: { value } });
      expect(scale.disabled).toBe(true);
    }
    fireEvent.change(count, { target: { value: "1" } });
    const less = screen.getByRole("button", { name: "Decrease replicas" }) as HTMLButtonElement;
    fireEvent.click(less);
    expect(less.disabled).toBe(true);
    fireEvent.click(scale);
    const dialog = await screen.findByRole("dialog", { name: "Scale Deployment/api?" });
    expect(within(dialog).getByText("This will stop all pods in this deployment.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(asked("kube_page_scale_preview")[0].args?.replicas).toBe(0);
    expect(asked("kube_page_scale")).toHaveLength(0);
  });

  test("a restart is asked about first, and only the dialog's button restarts", async () => {
    preview = {
      place: "context eks · namespace orders",
      summary: "Deployment/api: rollout restart — every pod is replaced",
      notes: ["Cannot be undone: the pods are replaced, and the old ones do not come back."],
      production: false,
      diffs: [],
    };
    done = { text: "Deployment/api in namespace orders: rollout restart — every pod is replaced. Change id kc-1.", summary: "rollout restart — every pod is replaced" };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "api" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart…" }));
    const dialog = await screen.findByRole("dialog", { name: "Restart Deployment/api?" });
    expect(within(dialog).getByText("Deployment/api: rollout restart — every pod is replaced")).toBeTruthy();
    expect(within(dialog).getByText("Cannot be undone: the pods are replaced, and the old ones do not come back.")).toBeTruthy();
    expect(asked("kube_page_restart").length).toBe(0);

    const podsBefore = asked("kube_page_pods").length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(asked("kube_page_restart").length).toBe(1));
    expect(asked("kube_page_restart")[0].args).toEqual({ pin: { kubeconfig: "prod", context: "eks", namespace: "orders", writes: false }, name: "api", revision: "reviewed" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Restart Deployment/api?" })).toBeNull());
    const note = await screen.findByText("Done: rollout restart — every pod is replaced");
    expect(note.className).toContain("kube-page-ok");
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(podsBefore + 1));
    expect(asked("kube_page_restart_preview").length).toBe(1);
  });

  test("a save shows the diff and the production mark, and a refused save keeps the dialog and the text", async () => {
    await openDeployment();
    const save = screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    type("# edited\n");
    const edited = `${manifest}# edited\n`;
    expect(save.disabled).toBe(false);

    preview = {
      place: "context eks · namespace orders",
      summary: "Deployment/api: update (+1 −0 lines)",
      notes: ["Can be undone: the object is backed up first."],
      production: true,
      diffs: [{ title: "Deployment/api", linesAdded: 1, linesRemoved: 0, unified: "--- a\n+++ b\n+# edited", truncated: false }],
    };
    fireEvent.click(save);
    const dialog = await screen.findByRole("dialog", { name: "Save Deployment/api?" });
    expect(asked("kube_page_apply_preview")[0].args).toEqual({
      pin: { kubeconfig: "prod", context: "eks", namespace: "orders", writes: false },
      name: "api",
      manifest: `${manifest}# edited\n`,
    });
    expect(within(dialog).getByText("production")).toBeTruthy();
    expect(within(dialog).getByText("Deployment/api: update (+1 −0 lines)")).toBeTruthy();
    expect(within(dialog).getByText("Deployment/api: +1 −0 lines")).toBeTruthy();
    expect(within(dialog).getByText(/\+# edited/)).toBeTruthy();
    expect(asked("kube_page_apply").length).toBe(0);

    // The cluster refuses the save: the dialog stays with what went wrong, and the edit is still there.
    failing.kube_page_apply = { code: "kube_page.backup", params: { reason: "no space left" }, message: "" };
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(dialog).getByText(/no space left/)).toBeTruthy());
    expect(screen.getByRole("dialog", { name: "Save Deployment/api?" })).toBeTruthy();
    expect(editor().state.doc.toString()).toBe(edited);

    // Kept: the dialog closes, the cluster's version stands in the editor, the lists are read again.
    failing = {};
    done = { text: "Deployment/api in namespace orders: update (+1 −0 lines). Change id kc-2.", summary: "update (+1 −0 lines)" };
    const normalized = `${edited}# normalized by the cluster\n`;
    manifest = normalized;
    const podsBefore = asked("kube_page_pods").length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryAllByRole("dialog", { name: "Save Deployment/api?" }).length).toBe(0));
    await waitFor(() => expect(screen.getByText("Done: update (+1 −0 lines)")).toBeTruthy());
    await waitFor(() => expect(asked("kube_page_manifest").length).toBe(2));
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(podsBefore + 1));
    // The editor now shows what the cluster has, not what was sent: the edit is no longer the user's.
    await waitFor(() => expect(editor().state.doc.toString()).toBe(normalized));
    expect((screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(asked("kube_page_apply").length).toBe(2);
    expect(asked("kube_page_apply")[1].args).toEqual({
      pin: { kubeconfig: "prod", context: "eks", namespace: "orders", writes: false },
      revision: "reviewed",
      name: "api",
      manifest: edited,
    });
  }, 15_000);

  test("closing a tab with an unsaved edit asks first", async () => {
    await openDeployment();
    type("  paused: true\n");
    fireEvent.click(closeTab("api"));
    const ask = await screen.findByRole("dialog", { name: "Discard the manifest's changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Discard the manifest's changes?" })).toBeNull();
    expect(screen.getByRole("button", { name: "Restart…" })).toBeTruthy();

    fireEvent.click(closeTab("api"));
    const again = await screen.findByRole("dialog", { name: "Discard the manifest's changes?" });
    fireEvent.click(within(again).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restart…" })).toBeNull());
    expect(screen.queryByRole("tab", { name: /api/ })).toBeNull();
    expect(asked("kube_page_apply").length).toBe(0);
  });

  test("a tab with no edit closes without asking", async () => {
    await openDeployment();
    fireEvent.click(closeTab("api"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restart…" })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a Refresh keeps the open tab and its unsaved edit", async () => {
    await openDeployment();
    type("# edited\n");
    const podsBefore = asked("kube_page_pods").length;
    fireEvent.click(refresh());
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(podsBefore + 1));
    expect(screen.getByRole("button", { name: "Restart…" })).toBeTruthy();
    expect(editor().state.doc.toString()).toBe(`${manifest}# edited\n`);
    expect(asked("kube_page_manifest").length).toBe(1);
    // The edit is still the page's: closing its tab still asks.
    fireEvent.click(closeTab("api"));
    expect(await screen.findByRole("dialog", { name: "Discard the manifest's changes?" })).toBeTruthy();
  });

  test("another row opens in a tab of its own and the edit stays in its tab", async () => {
    await openDeployment();
    type("# edited\n");
    fireEvent.click(rowOf("worker"));
    fireEvent.click(screen.getByRole("button", { name: "YAML" }));
    await waitFor(() => expect(asked("kube_page_manifest").map((one) => (one.args as { name: string }).name)).toEqual(["api", "worker"]));
    expect(screen.getByRole("tab", { name: /worker/ }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(editor().state.doc.toString()).toBe(manifest));

    // The api's tab kept its edit: brought back, it is still there — and closing it asks.
    fireEvent.click(screen.getByRole("tab", { name: /api/ }));
    await waitFor(() => expect(editor().state.doc.toString()).toBe(`${manifest}# edited\n`));
    fireEvent.click(closeTab("api"));
    const ask = await screen.findByRole("dialog", { name: "Discard the manifest's changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("tab", { name: /api/ })).toBeTruthy();
    expect(editor().state.doc.toString()).toBe(`${manifest}# edited\n`);

    fireEvent.click(closeTab("api"));
    const again = await screen.findByRole("dialog", { name: "Discard the manifest's changes?" });
    fireEvent.click(within(again).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /api/ })).toBeNull());
    expect(screen.getByRole("tab", { name: /worker/ })).toBeTruthy();
  });

  test("a diff cut short says so", async () => {
    await openDeployment();
    type("# edited\n");
    preview = {
      place: "context eks · namespace orders",
      summary: "Deployment/api: update (+1 −0 lines)",
      notes: [],
      production: false,
      diffs: [{ title: "Deployment/api", linesAdded: 1, linesRemoved: 0, unified: "+++ b\n+# edited", truncated: true }],
    };
    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    const dialog = await screen.findByRole("dialog", { name: "Save Deployment/api?" });
    expect(within(dialog).getByText("…the rest is not shown")).toBeTruthy();
  });

  test("a manifest that cannot be read says so instead of reading forever", async () => {
    failing.kube_page_manifest = "the manifest is unreadable";
    renderPage();
    await screen.findByRole("button", { name: "api" });
    fireEvent.click(rowOf("api"));
    fireEvent.click(screen.getByRole("button", { name: "YAML" }));
    await waitFor(() => expect(screen.getByText("the manifest is unreadable")).toBeTruthy());
    expect(screen.queryByText("Reading the cluster…")).toBeNull();
  });

  test("a Refresh keeps the rows on screen while it reads", async () => {
    renderPage();
    await screen.findByRole("button", { name: "api" });
    slowPods = true;
    fireEvent.click(refresh());
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(2));
    expect(rowOf("api")).toBeTruthy();
    expect(screen.queryByText("Reading the cluster…")).toBeNull();
  });

  test("another target in the bar with an unsaved edit asks first", async () => {
    await openDeployment();
    type("# edited\n");
    namespaces = ["orders", "billing"];
    fireEvent.click(chip("The namespace this page lists"));
    fireEvent.click(await screen.findByRole("option", { name: /billing/ }));
    const ask = await screen.findByRole("dialog", { name: "Discard the manifest's changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Restart…" })).toBeTruthy();
    expect(editor().state.doc.toString()).toBe(`${manifest}# edited\n`);

    expect(asked("kube_page_pin_set")).toHaveLength(0);
    fireEvent.click(chip("The namespace this page lists"));
    fireEvent.click(await screen.findByRole("option", { name: /billing/ }));
    const again = await screen.findByRole("dialog", { name: "Discard the manifest's changes?" });
    fireEvent.click(within(again).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Restart…" }).length).toBe(0));
    expect(asked("kube_page_pin_set").at(-1)?.args).toMatchObject({ pin: { namespace: "billing" } });
  });
});

describe("the page follows its target", () => {
  // The target as the cluster resolved it — what a `kube-page:changed` event names.
  const place = { kubeconfig: "prod", context: "eks", namespace: "orders" };
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 20));

  test("it follows the target while open and unfollows on leaving", async () => {
    const { unmount } = renderPage();
    await waitFor(() => expect(asked("kube_page_follow").length).toBe(1));
    expect(asked("kube_page_follow")[0].args).toEqual({ pin: { kubeconfig: "prod", context: null, namespace: null, writes: false } });
    await waitFor(() => expect(listeners.get("kube-page:changed")?.size).toBe(1));
    unmount();
    await waitFor(() => expect(asked("kube_page_unfollow").length).toBe(1));
    expect(asked("kube_page_unfollow")[0].args).toEqual({ pin: { kubeconfig: "prod", context: null, namespace: null, writes: false } });
  });

  test("a change of its target reads the lists again, another kubeconfig's change does not", async () => {
    renderPage();
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(1));
    await waitFor(() => expect(listeners.get("kube-page:changed")?.size).toBe(1));
    act(() => emit("kube-page:changed", { ...place, kubeconfig: "staging" }));
    await quiet();
    expect(asked("kube_page_pods").length).toBe(1);
    expect(asked("kube_page_deployments").length).toBe(1);

    act(() => emit("kube-page:changed", place));
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(2));
    await waitFor(() => expect(asked("kube_page_deployments").length).toBe(2));
  });

  test("a context the kubeconfig now resolves to differently is read with the lists", async () => {
    // The page's pin names no context: the watcher resolves the kubeconfig's
    // current one every tick, and the file may have moved under it.
    renderPage();
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(1));
    await waitFor(() => expect(listeners.get("kube-page:changed")?.size).toBe(1));
    const setups = asked("kube_page_setup").length;
    act(() => emit("kube-page:changed", { ...place, context: "other-context", namespace: "other-namespace" }));
    await waitFor(() => expect(asked("kube_page_setup").length).toBe(setups + 1));
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(2));
  });

  test("an open pod is read again on a change, and its log when a container restarted", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Pod api-7ca/ }));
    await waitFor(() => expect(asked("kube_page_logs").length).toBe(1));
    await waitFor(() => expect(listeners.get("kube-page:changed")?.size).toBe(2));

    // The pod changed in no way that restarted anything: the log stays.
    const before = asked("kube_page_pod").length;
    act(() => emit("kube-page:changed", place));
    await waitFor(() => expect(asked("kube_page_pod").length).toBe(before + 1));
    expect(asked("kube_page_logs").length).toBe(1);

    // A container restarted: the log before the restart is what explains it now.
    pod = { ...(pod as Record<string, unknown>), restarts: 8, findings: ["container app: 8 restarts"] };
    act(() => emit("kube-page:changed", place));
    await waitFor(() => expect(asked("kube_page_logs").length).toBe(2));
    await waitFor(() => expect(screen.getByText("container app: 8 restarts")).toBeTruthy());
  });
});
