// The libraries a prototype's page imports, built for the browser
// (docs/31-prototype-role.md, decision 2). React 19 ships CommonJS only, so it
// is bundled here once, into `react-all.js`, and each module a page names in
// its import map is a small file re-exporting from it — one React instance
// for every import, as hooks require. lucide-react is bundled with `react`
// left as an import, so its icons use that same instance. Motion for React —
// the `react-sync` entry, which carries its layout and drag code in the file —
// is bundled the same way. Charts come as `chart.js` (the `auto` entry) and
// `react-chartjs-2` over it. Babel and Tailwind are browser builds already,
// copied as they come.
//
// For the model's pages only — never imported by the app itself (AGENTS.md).
//
//   bun scripts/build-prototype-libs.ts [out dir]   (default: src-tauri/prototype-libs)

import { mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const out = resolve(process.argv[2] ?? "src-tauri/prototype-libs");
mkdirSync(out, { recursive: true });

process.env.NODE_ENV = "production";
const require = createRequire(import.meta.url);

// What a page imports, and the name it has inside `react-all.js`.
const modules = {
  "react.js": ["react", "R"],
  "react-dom-client.js": ["react-dom/client", "D"],
  "react-jsx-runtime.js": ["react/jsx-runtime", "J"],
} as const;

// Beside this script, so `react` resolves from the project's node_modules.
const entry = join(import.meta.dir, ".prototype-libs-entry.js");
writeFileSync(
  entry,
  Object.values(modules).map(([spec, name]) => `import * as ${name} from "${spec}";`).join("\n") +
    `\nexport { ${Object.values(modules).map(([, name]) => name).join(", ")} };\n`,
);
const built = await Bun.build({
  entrypoints: [entry],
  format: "esm",
  minify: true,
  target: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
}).finally(() => Bun.file(entry).delete());
if (!built.success) {
  console.error(built.logs);
  process.exit(1);
}
await Bun.write(join(out, "react-all.js"), built.outputs[0]);

for (const [file, [spec, name]] of Object.entries(modules)) {
  // A CommonJS module's names are known only by loading it.
  const names = Object.keys(require(spec)).filter((key) => key !== "default" && /^[A-Za-z_$][\w$]*$/.test(key));
  writeFileSync(
    join(out, file),
    `import { ${name} } from "./react-all.js";\n` +
      `const m = ${name}.default ?? ${name};\n` +
      `export default m;\n` +
      `export const { ${names.join(", ")} } = m;\n`,
  );
}

const lucideEntry = join(import.meta.dir, ".prototype-libs-lucide.js");
writeFileSync(lucideEntry, `export * from "lucide-react";\n`);
const lucide = await Bun.build({
  entrypoints: [lucideEntry],
  format: "esm",
  minify: true,
  target: "browser",
  external: ["react", "react/jsx-runtime"],
}).finally(() => Bun.file(lucideEntry).delete());
if (!lucide.success || lucide.outputs.length !== 1) {
  console.error(lucide.logs, lucide.outputs.map((o) => o.path));
  process.exit(1);
}
await Bun.write(join(out, "lucide-react.js"), lucide.outputs[0]);

const motionEntry = join(import.meta.dir, ".prototype-libs-motion.js");
writeFileSync(motionEntry, `export * from "motion/react-sync";\n`);
const motion = await Bun.build({
  entrypoints: [motionEntry],
  format: "esm",
  minify: true,
  target: "browser",
  external: ["react", "react/jsx-runtime"],
  define: { "process.env.NODE_ENV": '"production"' },
}).finally(() => Bun.file(motionEntry).delete());
if (!motion.success || motion.outputs.length !== 1) {
  console.error(motion.logs, motion.outputs.map((o) => o.path));
  process.exit(1);
}
await Bun.write(join(out, "motion.js"), motion.outputs[0]);

// Charts: `chart.js` is the `auto` entry, registered for every controller and
// scale it carries; `react-chartjs-2` is its React wrapper with `chart.js`
// left as a bare import, so both specifiers reach one copy of the library.
const chartEntry = join(import.meta.dir, ".prototype-libs-chart.js");
writeFileSync(chartEntry, `export * from "chart.js/auto";\n`);
const chart = await Bun.build({
  entrypoints: [chartEntry],
  format: "esm",
  minify: true,
  target: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
}).finally(() => Bun.file(chartEntry).delete());
if (!chart.success || chart.outputs.length !== 1) {
  console.error(chart.logs, chart.outputs.map((o) => o.path));
  process.exit(1);
}
await Bun.write(join(out, "chart.js"), chart.outputs[0]);

const chartReactEntry = join(import.meta.dir, ".prototype-libs-chart-react.js");
writeFileSync(chartReactEntry, `export * from "react-chartjs-2";\n`);
const chartReact = await Bun.build({
  entrypoints: [chartReactEntry],
  format: "esm",
  minify: true,
  target: "browser",
  external: ["react", "react/jsx-runtime", "chart.js"],
  define: { "process.env.NODE_ENV": '"production"' },
}).finally(() => Bun.file(chartReactEntry).delete());
if (!chartReact.success || chartReact.outputs.length !== 1) {
  console.error(chartReact.logs, chartReact.outputs.map((o) => o.path));
  process.exit(1);
}
await Bun.write(join(out, "react-chartjs-2.js"), chartReact.outputs[0]);

copyFileSync(require.resolve("@babel/standalone/babel.min.js"), join(out, "babel.min.js"));
copyFileSync(require.resolve("@tailwindcss/browser"), join(out, "tailwind.js"));

// The fonts a prototype reaches for by name (docs/31, decision 3): the voices
// current web design leans on, one variable woff2 per script subset, copied as
// `/lib/fonts/<file>` beside a `fonts.css` carrying their `@font-face` rules
// and the `--font-<slug>` tokens that become `font-<slug>` in a page. The frame
// shell puts it in front of the page's own `theme.css`.
const families = [
  { slug: "playfair-display", family: "Playfair Display", fallback: 'Georgia, "Times New Roman", serif' },
  { slug: "fraunces", family: "Fraunces", fallback: 'Georgia, "Times New Roman", serif' },
  { slug: "manrope", family: "Manrope", fallback: '"Avenir Next", "Segoe UI", system-ui, sans-serif' },
  { slug: "onest", family: "Onest", fallback: '"Avenir Next", "Segoe UI", system-ui, sans-serif' },
  { slug: "bricolage-grotesque", family: "Bricolage Grotesque", fallback: '"Avenir Next", "Segoe UI", system-ui, sans-serif' },
  { slug: "unbounded", family: "Unbounded", fallback: '"Avenir Next", "Segoe UI", system-ui, sans-serif' },
  { slug: "rubik", family: "Rubik", fallback: '"Avenir Next", "Segoe UI", system-ui, sans-serif' },
  { slug: "oswald", family: "Oswald", fallback: '"Arial Narrow", "Helvetica Neue", sans-serif' },
  { slug: "jetbrains-mono", family: "JetBrains Mono", fallback: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace' },
  { slug: "caveat", family: "Caveat", fallback: '"Bradley Hand", "Segoe Script", cursive' },
];
// Latin and Cyrillic — the two languages the app's own screens are in; the
// Vietnamese, Greek, Hebrew and Arabic subsets stay out of the bundle.
const subset = /-(latin|latin-ext|cyrillic|cyrillic-ext)-/;

const fontsDir = join(out, "fonts");
rmSync(fontsDir, { recursive: true, force: true });
mkdirSync(fontsDir, { recursive: true });
const faces: string[] = [];
const tokens: string[] = [];
for (const { slug, family, fallback } of families) {
  const dir = dirname(require.resolve(`@fontsource-variable/${slug}`));
  const css = readFileSync(join(dir, "index.css"), "utf8");
  for (const [, block] of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const file = block.match(/url\(\.\/files\/([^)]+)\)/)?.[1];
    if (!file || !subset.test(file)) continue;
    copyFileSync(join(dir, "files", file), join(fontsDir, file));
    faces.push(
      block
        .replace(/font-family:\s*'[^']*';/, `font-family: "${family}";`)
        .replace(`url(./files/${file})`, `url(/lib/fonts/${file})`),
    );
  }
  tokens.push(`  --font-${slug}: "${family}", ${fallback};`);
}
writeFileSync(
  join(out, "fonts.css"),
  "/* Bundled font faces and tokens — written by scripts/build-prototype-libs.ts. */\n" +
    faces.map((face) => `@font-face {${face}}`).join("\n") +
    `\n\n@theme {\n${tokens.join("\n")}\n}\n`,
);
console.log(`prototype libs → ${out}`);
