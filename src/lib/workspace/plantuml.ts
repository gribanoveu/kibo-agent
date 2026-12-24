// Seven megabytes of engine and Graphviz, loaded the first time a diagram is
// drawn. Graphviz is a classic script the engine finds on `window`; its address
// is asked for with the engine, not at the top of this file: Vite's `?url`
// hands back the file's address, while Bun — which has no such loader — would
// run the seven megabytes wherever this file is imported, and they cannot run
// without a page to measure themselves against.
let engine: Promise<typeof import("@plantuml/core")> | null = null;
const load = () =>
  (engine ??= import("@plantuml/core/viz-global.js?url")
    .then(({ default: vizUrl }) =>
      new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = vizUrl;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("the diagram engine did not load"));
        document.head.append(script);
      }),
    )
    .then(() => import("@plantuml/core"))
    .catch((e: unknown) => {
      engine = null;
      throw e;
    }));

// One at a time: the engine keeps its state between renders.
let queue: Promise<unknown> = Promise.resolve();

/** A PlantUML diagram's source as SVG; `@startuml`/`@enduml` are added when it has none. */
export function plantumlSvg(source: string): Promise<string> {
  const text = /^\s*@start/.test(source) ? source : `@startuml\n${source}\n@enduml`;
  const run = queue
    .then(load)
    .then(({ renderToString }) => new Promise<string>((resolve, reject) => renderToString(text.split(/\r?\n/), resolve, (e) => reject(new Error(e)))));
  queue = run.catch(() => {});
  return run;
}
