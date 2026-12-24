import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../lib/i18n";
import { logsPath, reportFrontendError } from "../lib/frontendLog";
import "./ErrorBoundary.css";

type Props = { children: ReactNode };
type State = { error: Error | null; logPath: string | null };

/**
 * A thrown value that is not an `Error`, as text. `String(value)` itself throws
 * on a value with no prototype (`Object.create(null)`), and a throw inside the
 * boundary's own render takes the boundary down with the tree — the blank
 * window again.
 */
function thrownText(error: unknown): string {
  if (typeof error === "string") return error;
  try {
    return String(error);
  } catch {
    return Object.prototype.toString.call(error);
  }
}

/**
 * What stands between a render that threw and a window with nothing in it:
 * React 19 unmounts the whole tree on an uncaught exception, and the window is
 * transparent — only the traffic lights were left. Instead the failure goes to
 * the log (`lib/frontendLog`) and the window keeps a card that names it.
 *
 * `componentDidCatch` is also where the component stack comes from, which is
 * the half of the report the browser's own `error` event never has.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, logPath: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(thrownText(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // React hands this lifecycle what was thrown, not the Error that
    // `getDerivedStateFromError` made of it: `throw null`, a thrown string or a
    // value with no prototype must neither take this call down (React unmounts
    // the boundary with the tree) nor reach the command without a message.
    const thrown = error instanceof Error ? error : new Error(thrownText(error));
    void reportFrontendError({
      kind: "render",
      message: thrown.message || thrown.name,
      stack: [thrown.stack, info.componentStack].filter(Boolean).join("\n\n"),
    });
    void logsPath().then((logPath) => this.setState({ logPath }));
  }

  render(): ReactNode {
    const { error, logPath } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <div className="error-boundary-card">
          <h1 className="error-boundary-title">{t("ui.error_boundary.title")}</h1>
          <p className="error-boundary-hint">{t("ui.error_boundary.hint")}</p>
          <pre className="error-boundary-message">{error.message || String(error)}</pre>
          {logPath !== null && <p className="error-boundary-log">{t("ui.error_boundary.log", { path: logPath })}</p>}
          <button type="button" className="error-boundary-reload" onClick={() => window.location.reload()}>
            {t("ui.error_boundary.reload")}
          </button>
        </div>
      </div>
    );
  }
}
