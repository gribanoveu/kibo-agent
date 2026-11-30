import { useState } from "react";
import { Dropdown } from "./Dropdown";
import { Field } from "./EntryField";
import { Steps } from "./Steps";
import {
  EMPTY_SERVER,
  entrySecrets,
  fillSecrets,
  keyClash,
  pastedServers,
  previousEntry,
  readMcpServer,
  serverKey,
  writeMcpServer,
  type McpServerFields,
  type PastedServer,
} from "../lib/configEntries";
import { isObject, parseFile } from "../lib/configSnippets";
import { t, useT, type MessageKey } from "../lib/i18n";
import "./McpInstall.css";

// Installing a server, or editing one: a snippet pasted from a README fills the
// fields, the steps go across — how it runs, how the model reaches its tools,
// the entry itself — and the last shows what goes into mcp.json. What is
// written is the file the JSON editor edits: a way in, not a second copy.

const TRANSPORTS: Record<McpServerFields["transport"], MessageKey> = {
  command: "ui.mcpi.transport.command",
  url: "ui.mcpi.transport.url",
};

type Option<T extends string> = { value: T; title: MessageKey; text: MessageKey };

// In the order the step offers them: the one a new server starts on first.
const EXPOSURE_OPTIONS: Option<McpServerFields["exposure"]>[] = [
  {
    value: "deferred",
    title: "ui.mcpi.exposure.deferred",
    text: "ui.mcpi.exposure.deferred.text",
  },
  {
    value: "direct",
    title: "ui.mcpi.exposure.direct",
    text: "ui.mcpi.exposure.direct.text",
  },
  {
    value: "hidden",
    title: "ui.mcpi.exposure.hidden",
    text: "ui.mcpi.exposure.hidden.text",
  },
];

const RESULT_OPTIONS: Option<"cleared" | "kept">[] = [
  {
    value: "cleared",
    title: "ui.mcpi.results.cleared",
    text: "ui.mcpi.results.cleared.text",
  },
  {
    value: "kept",
    title: "ui.mcpi.results.kept",
    text: "ui.mcpi.results.kept.text",
  },
];

/**
 * A server typed in from scratch starts with its tools found by search: a
 * README's snippet rarely says, and declaring a whole server's tools in every
 * request is the expensive way to begin.
 */
const NEW_SERVER: McpServerFields = { ...EMPTY_SERVER, exposure: "deferred" };

type Step = "paste" | "connection" | "tools" | "secrets" | "review";

// In the order the screen walks them. `secrets` is only there when the entry
// holds a placeholder to fill.
const STEPS: { id: Step; label: string }[] = [
  { id: "paste", label: "Paste" },
  { id: "connection", label: "Connection" },
  { id: "tools", label: "Tools" },
  { id: "secrets", label: "Secrets" },
  { id: "review", label: "Review" },
];

type Props = {
  /** The server being edited, `null` for a new one. */
  name: string | null;
  /** The file as it stands on disk. */
  text: string | undefined;
  /** Where the file lives, for the review. */
  path: string;
  /** What the backend said about the last save. */
  error: string | null;
  /** Resolves to whether it was stored. */
  onSave: (text: string) => Promise<boolean>;
  onClose: () => void;
  /** Leaves the screen for the whole file. */
  onEditJson: () => void;
};

/** How a server runs, on one line, for the list a paste of several makes. */
const commandLine = (fields: McpServerFields) =>
  fields.transport === "url" ? fields.url : [fields.command, ...fields.args.split("\n")].filter(Boolean).join(" ");

/** One way of doing something, and the reason it is worth taking. */
function Choice<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: Option<T>[];
  onPick: (value: T) => void;
}) {
  return (
    <div className="mcp-install-choices" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={`mcp-install-choice${option.value === value ? " active" : ""}`}
          onClick={() => onPick(option.value)}
        >
          <span className="mcp-install-choice-title">{t(option.title)}</span>
          <span className="mcp-install-choice-text">{t(option.text)}</span>
        </button>
      ))}
    </div>
  );
}

export function McpInstall({ name, text, path, error, onSave, onClose, onEditJson }: Props) {
  useT();
  const [step, setStep] = useState<Step>(name === null ? "paste" : "connection");
  const [fields, setFields] = useState<McpServerFields>(
    () => (name !== null && text ? readMcpServer(text, name) : null) ?? NEW_SERVER,
  );
  const [draft, setDraft] = useState("");
  // What the last paste held, or why it held nothing.
  const [found, setFound] = useState<{ servers: PastedServer[] } | { error: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // What each `${NAME}` in the entry is given, asked for at the review and
  // kept nowhere but the file it goes into.
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});

  const typed = fields.name.trim();
  // A pasted name that is already in the file replaces that entry where it
  // stands, as the file editor's own paste does.
  const previous = previousEntry(text ?? "", name, typed);
  // What the agent will call this server's tools, and whose prefix it takes
  // away from if another server in the file is spelled differently.
  const key = serverKey(typed);
  const clash = keyClash(text ?? "", previous, typed);
  const written = writeMcpServer(text ?? "", previous, fields);
  const writtenText = "text" in written ? written.text : "";
  const writtenFile = writtenText ? parseFile(writtenText) : null;
  const entry = writtenFile && isObject(writtenFile.mcpServers) ? writtenFile.mcpServers[typed] : undefined;
  const secrets = writtenText ? entrySecrets(writtenText, typed) : [];
  const secretsFilled = secrets.every((secret) => secretValues[secret]?.trim());
  // The entry the file will get: what the step before was given is already in
  // place of its placeholder, and that is what the review shows.
  const filled = secrets.length > 0 ? fillSecrets(writtenText, typed, secretValues) : written;
  const finalFile = parseFile("text" in filled ? filled.text : "");
  const finalEntry = finalFile && isObject(finalFile.mcpServers) ? finalFile.mcpServers[typed] : entry;
  // The block the chosen transport does not keep: a server at a URL never runs
  // env, and a command server never sends headers.
  const leftOut = fields.transport === "url" ? Boolean(fields.env.trim()) : Boolean(fields.headers.trim());

  const steps = STEPS.filter((s) => (s.id !== "paste" || name === null) && (s.id !== "secrets" || secrets.length > 0));
  // A placeholder typed away while this step was behind it takes the step
  // with it: what is shown is a step the strip still has.
  const shown: Step = steps.some((s) => s.id === step) ? step : "review";
  const at = steps.findIndex((s) => s.id === shown);
  const go = (next: Step) => {
    setProblem(null);
    setStep(next);
  };

  const pick = (server: PastedServer) => {
    setFields(server.fields);
    go("connection");
  };

  // A paste that holds one server goes on by itself; several are listed to
  // choose from, since the fields hold one.
  const read = () => {
    const result = pastedServers(draft, NEW_SERVER.exposure);
    setFound(result);
    if ("servers" in result && result.servers.length === 1) pick(result.servers[0]);
  };

  // Nothing is written over a file that was never read: an unreadable file is
  // empty here, and saving would leave its servers behind.
  // The step after this one: the fields, how its tools are reached, the
  // placeholders to fill — the last only when the entry holds any.
  const next = () => {
    if (text === undefined) return setProblem(error ?? t("ui.mcpi.unread"));
    if ("error" in written) return setProblem(written.error);
    go(shown === "connection" ? "tools" : shown === "tools" && secrets.length > 0 ? "secrets" : "review");
  };

  const install = async () => {
    if (text === undefined) return setProblem(error ?? t("ui.mcpi.unread"));
    if ("error" in written) return setProblem(written.error);
    if ("error" in filled) return setProblem(filled.error);
    setSaving(true);
    const stored = await onSave(filled.text);
    setSaving(false);
    if (stored) onClose();
  };

  const submit = () => {
    if (shown === "paste") {
      if (draft.trim()) read();
      return;
    }
    if (shown === "review") return void install();
    next();
  };

  const set = (key: keyof McpServerFields) => (e: { target: { value: string } }) => {
    setProblem(null);
    setFields((f) => ({ ...f, [key]: e.target.value }));
  };

  // A tool name may hold only A-Z, 0-9, _ and -, so a name typed with anything
  // else would reach the agent as a row of underscores: it is not taken.
  const setName = (e: { target: { value: string } }) =>
    set("name")({ target: { value: e.target.value.replace(/[^\x20-\x7e]/g, "") } });

  return (
    <form
      className="mcp-install text-scale"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Steps steps={steps} current={shown} onGo={go} />

      {/* Any refusal, wherever it came from, stands here until the next move. */}
      {(problem ?? error) && <p className="entry-error">{problem ?? error}</p>}

      {shown === "paste" && (
        <div className="mcp-install-paste">
          <p className="modal-note">
            Paste a server as its README prints it: a whole <code>{'{"mcpServers": {…}}'}</code>, a bare{" "}
            <code>{'{"name": {…}}'}</code>, or the entry alone. What is read fills the fields next step.
          </p>
          <textarea
            className="mcp-install-text"
            aria-label={t("ui.mcpi.json")}
            spellCheck={false}
            rows={12}
            placeholder={'{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "server-github"] }\n  }\n}'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          {found && "error" in found && <p className="entry-error">{found.error}</p>}
          {found && "servers" in found && found.servers.length > 1 && (
            <div className="mcp-install-found">
              <p className="modal-note">
                The paste holds {found.servers.length} servers. Set one up here; to add them all as they are, paste
                them into the file's JSON editor.
              </p>
              {found.servers.map((server, i) => (
                <button
                  key={`${server.name}/${i}`}
                  type="button"
                  className="mcp-install-found-row"
                  aria-label={server.name ? t("ui.mcpi.setup", { name: server.name }) : t("ui.mcpi.setup.unnamed")}
                  onClick={() => pick(server)}
                >
                  <b>{server.name || t("ui.mcpi.no_name")}</b>
                  <span className="mono">{commandLine(server.fields)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {shown === "connection" && (
        <>
          <div className="mcp-install-columns">
            <section className="mcp-install-col" aria-label={t("ui.mcpi.how_runs")}>
              <h4 className="mcp-install-head">{t("ui.mcpi.how_runs")}</h4>
              <Field label={t("ui.mcpi.name")} hint={t("ui.mcpi.name.hint")}>
                <input className="entry-input" value={fields.name} onChange={setName} autoFocus={name === null} />
                <code className="mcp-install-key">
                  {`mcp__${key || "name"}__`}
                  <span className="mcp-install-key-tool">tool</span>
                </code>
              </Field>
              {key && !/[a-z0-9]/.test(key) && (
                <p className="mcp-install-warn">
                  {t("ui.mcpi.name.warn", { key })}
                </p>
              )}
              {clash && (
                <p className="mcp-install-warn">
                  {t("ui.mcpi.clash", { other: clash, key })}
                </p>
              )}
              <Field label={t("ui.mcpi.runs")} menu>
                <Dropdown
                  below
                  title={t("ui.mcpi.how_runs")}
                  label={t(TRANSPORTS[fields.transport])}
                  value={fields.transport}
                  options={[
                    { value: "command", label: t(TRANSPORTS.command), hint: t("ui.mcpi.runs.command.hint") },
                    { value: "url", label: t(TRANSPORTS.url), hint: t("ui.mcpi.runs.url.hint") },
                  ]}
                  onPick={(transport) => setFields((f) => ({ ...f, transport: transport as McpServerFields["transport"] }))}
                />
              </Field>
              {leftOut && (
                <p className="mcp-install-warn">
                  {fields.transport === "url"
                    ? t("ui.mcpi.left_out.url")
                    : t("ui.mcpi.left_out.command")}
                </p>
              )}
              {fields.transport === "command" ? (
                <>
                  <Field label={t("ui.mcpi.command")} hint={t("ui.mcpi.command.hint")}>
                    <input className="entry-input mono" value={fields.command} onChange={set("command")} placeholder="npx" />
                  </Field>
                  <Field label={t("ui.mcpi.args")} hint={t("ui.mcpi.args.hint")}>
                    <textarea className="entry-input mono mcp-install-area" value={fields.args} onChange={set("args")} />
                  </Field>
                </>
              ) : (
                <>
                  <Field label={t("ui.mcpi.url")} hint={t("ui.mcpi.url.hint")}>
                    <input className="entry-input mono" value={fields.url} onChange={set("url")} placeholder="https://example.com/mcp" />
                  </Field>
                  <Field label={t("ui.mcpi.headers")} hint={t("ui.mcpi.headers.hint")}>
                    <textarea className="entry-input mono mcp-install-area" value={fields.headers} onChange={set("headers")} spellCheck={false} />
                  </Field>
                </>
              )}
            </section>

            <section className="mcp-install-col" aria-label={t("ui.mcpi.agent_uses")}>
              <h4 className="mcp-install-head">{t("ui.mcpi.agent_uses")}</h4>
              {fields.transport === "command" && (
                <Field label={t("ui.mcpi.env")} hint={t("ui.mcpi.env.hint")}>
                  <textarea className="entry-input mono mcp-install-area" value={fields.env} onChange={set("env")} spellCheck={false} />
                </Field>
              )}
              <div className="entry-row">
                <Field label={t("ui.mcpi.weight")} hint={t("ui.mcpi.weight.hint")}>
                  <input className="entry-input" inputMode="numeric" value={fields.weight} onChange={set("weight")} />
                </Field>
                <Field label={t("ui.mcpi.timeout")} hint={t("ui.mcpi.timeout.hint")}>
                  <input className="entry-input" inputMode="numeric" value={fields.timeoutSecs} onChange={set("timeoutSecs")} />
                </Field>
              </div>
            </section>
          </div>
        </>
      )}

      {shown === "tools" && (
        <div className="mcp-install-columns">
          <section className="mcp-install-col">
            <h4 className="mcp-install-head">{t("ui.mcpi.reaches")}</h4>
            <Choice
              label={t("ui.mcpi.reaches")}
              value={fields.exposure}
              options={EXPOSURE_OPTIONS}
              onPick={(exposure) => setFields((f) => ({ ...f, exposure }))}
            />
            <p className="mcp-install-note">
              {t("ui.mcpi.reaches.note")}
            </p>
          </section>
          <section className="mcp-install-col">
            <h4 className="mcp-install-head">{t("ui.mcpi.results")}</h4>
            <Choice
              label={t("ui.mcpi.results.label")}
              value={fields.keepResults ? "kept" : "cleared"}
              options={RESULT_OPTIONS}
              onPick={(value) => setFields((f) => ({ ...f, keepResults: value === "kept" }))}
            />
          </section>
        </div>
      )}

      {shown === "secrets" && (
        <>
          <p className="mcp-install-note">
            {t("ui.mcpi.secrets.note", { file: path || t("ui.mcpi.file") })} <code>{"${…}"}</code>
          </p>
          <div className="mcp-install-secrets">
            {secrets.map((secret) => (
              <Field key={secret} label={secret}>
                <input
                  className="entry-input mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={secretValues[secret] ?? ""}
                  onChange={(e) => setSecretValues((v) => ({ ...v, [secret]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
        </>
      )}

      {shown === "review" && (
        <>
          <p className="mcp-install-note">
            {previous !== null
              ? t("ui.mcpi.review.replace", { name: typed || previous, file: path || t("ui.mcpi.mcp_file") })
              : t("ui.mcpi.review.add", { name: typed, file: path || t("ui.mcpi.mcp_file") })}
          </p>
          {finalEntry !== undefined && <pre className="mcp-install-entry">{JSON.stringify(finalEntry, null, 2)}</pre>}
          <p className="modal-note">
            {t("ui.mcpi.review.layout", { file: path || t("ui.mcpi.file") })}
          </p>
        </>
      )}

      <div className="mcp-install-actions">
        {shown === "paste" && (
          <>
            <button className="btn btn-primary" type="submit" disabled={!draft.trim()}>
              {t("ui.mcpi.continue")}
            </button>
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => {
                setFields(NEW_SERVER);
                go("connection");
              }}
            >
              {t("ui.mcpi.scratch")}
            </button>
          </>
        )}
        {(shown === "connection" || shown === "tools" || shown === "secrets") && (
          <>
            <button className="btn btn-primary" type="submit" disabled={shown === "secrets" && !secretsFilled}>
              {t("ui.mcpi.next")}
            </button>
            {at > 0 && (
              <button className="btn btn-ghost" type="button" onClick={() => go(steps[at - 1].id)}>
                {t("ui.mcpi.back")}
              </button>
            )}
          </>
        )}
        {shown === "review" && (
          <>
            <button className="btn btn-primary" type="submit" disabled={saving || !secretsFilled}>
              {name !== null ? t("ui.mcpi.save") : previous !== null ? t("ui.mcpi.replace") : t("ui.mcpi.install")}
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => go(steps[at - 1].id)}>
              {t("ui.mcpi.back")}
            </button>
          </>
        )}
        <button className="link-btn mcp-install-json" type="button" onClick={onEditJson}>
          {t("ui.mcpi.edit_json")}
        </button>
      </div>
    </form>
  );
}
