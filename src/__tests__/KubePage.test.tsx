import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PageContext } from "../components/pages";

// The Kubernetes page: the pods and deployments of the namespace its pin
// names, read on opening and on Refresh; a pod opens in the sheet with its
// findings and one container's log — the previous run when the container
// restarted, its own log when the window asks for one.

type Call = { command: string; args?: Record<string, unknown> };
let calls: Call[] = [];
let failing: Record<string, string> = {};
let setupAnswer: unknown = null;
let pods: unknown[] = [];
let deployments: unknown[] = [];
let pod: unknown = null;
let logsFor: (args: Record<string, unknown>) => unknown = () => ({ containers: ["app"], container: "app", previous: false, text: "" });
let namespaces: string[] = ["orders"];
let pinValue: unknown = { kubeconfig: "prod", context: null, namespace: null, writes: false };

/** A chip of the bar, by its tooltip. */
const chip = (title: string) => screen.getByTitle(title);

mock.module("@tauri-apps/api/core", () => ({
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
        return Promise.resolve(pods);
      case "kube_page_deployments":
        return Promise.resolve(deployments);
      case "kube_page_pod":
        return Promise.resolve(pod);
      case "kube_page_logs":
        return Promise.resolve(logsFor(args ?? {}));
      default:
        return Promise.resolve(null);
    }
  },
  transformCallback: (callback: unknown) => callback,
}));

mock.module("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { KubePage } = await import("../components/KubePage");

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
  failing = {};
  setupAnswer = null;
  namespaces = ["orders"];
  pinValue = { kubeconfig: "prod", context: null, namespace: null, writes: false };
  pods = [
    { name: "api-7c9", ready: "2/2", status: "Running", restarts: 0, age: "5m", problem: false },
    { name: "api-7ca", ready: "0/1", status: "CrashLoopBackOff", restarts: 7, age: "2m", problem: true },
  ];
  deployments = [
    { name: "api", ready: "2/2", upToDate: 2, available: 2, age: "1h", rollout: "2 of 2 pods up to date and available", stuck: false },
    { name: "worker", ready: "0/1", upToDate: 1, available: 0, age: "1h", rollout: "no progress within its deadline", stuck: true },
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
    await waitFor(() => expect(screen.getByText("api-7c9")).toBeTruthy());
    expect(screen.getByText("CrashLoopBackOff")).toBeTruthy();
    expect(screen.getByText("api-7ca").closest("tr")!.className).toContain("kube-page-row-problem");
    expect(screen.getByText("api-7c9").closest("tr")!.className).not.toContain("kube-page-row-problem");
    expect(asked("kube_page_pods")[0].args).toEqual({ pin: { kubeconfig: "prod", context: null, namespace: null, writes: false } });
    expect(screen.getByText("version v1.35.0")).toBeTruthy();

    pods = [{ name: "api-7c9", ready: "2/2", status: "Running", restarts: 0, age: "6m", problem: false }];
    fireEvent.click(screen.getByLabelText("Refresh"));
    await waitFor(() => expect(screen.queryByText("api-7ca")).toBeNull());
    expect(asked("kube_page_pods").length).toBe(2);
  });

  test("the deployments tab shows readiness and where each rollout stands", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("api-7c9")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Deployments" }));
    expect(screen.getByText("api")).toBeTruthy();
    expect(screen.getByText("no progress within its deadline")).toBeTruthy();
    expect(screen.getByText("worker").closest("tr")!.className).toContain("kube-page-row-problem");
    expect(screen.queryByText("api-7c9")).toBeNull();
  });

  test("an empty namespace says so", async () => {
    pods = [];
    renderPage();
    await waitFor(() => expect(screen.getByText("No pods in this namespace.")).toBeTruthy());
  });

  test("a pod opens in the sheet with its findings and the log the pod suggests", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("api-7ca")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "api-7ca" }));
    await waitFor(() => expect(screen.getByText("panic: boom")).toBeTruthy());
    expect(screen.getByText("container app: 7 restarts")).toBeTruthy();
    expect(asked("kube_page_pod")[0].args?.name).toBe("api-7ca");
    expect(asked("kube_page_logs")[0].args).toEqual({ pin: expect.anything(), pod: "api-7ca", container: null, previous: null, tail: null });
    // The pod's own word: its previous log explains a container in CrashLoopBackOff.
    expect(screen.getByRole("switch", { name: "Previous" }).getAttribute("aria-checked")).toBe("true");
  });

  test("the Previous switch and the container menu ask for another log", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("api-7ca")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "api-7ca" }));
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
    await waitFor(() => expect(screen.getByText("api-7c9")).toBeTruthy());
    namespaces = ["orders", "billing"];
    fireEvent.click(chip("The namespace this page lists"));
    fireEvent.click(await screen.findByRole("option", { name: /billing/ }));
    await waitFor(() =>
      expect(asked("kube_page_pin_set")[0].args).toEqual({ pin: { kubeconfig: "prod", context: null, namespace: "billing", writes: false } }),
    );
    await waitFor(() => expect(asked("kube_page_pods").length).toBe(2));
    expect(asked("kube_page_pods")[1].args?.pin).toEqual({ kubeconfig: "prod", context: null, namespace: "billing", writes: false });
    expect(asked("kubeconfig_pick").length).toBe(0);
  });

  test("picking another kubeconfig there is the page's own pin, never a chat's", async () => {
    pinValue = { kubeconfig: "prod", context: "eks", namespace: "orders", writes: false };
    renderPage();
    await waitFor(() => expect(screen.getByText("api-7c9")).toBeTruthy());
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
    expect(screen.queryByText("No pods in this namespace.")).toBeNull();
  });
});
