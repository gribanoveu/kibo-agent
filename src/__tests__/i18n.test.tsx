import { describe, expect, test, afterEach } from "bun:test";
import { act, render } from "@testing-library/react";
import { memo, useState } from "react";
import { applyLanguage, errorText, language, locale, resolveLanguage, systemChange, t, useT } from "../lib/ui/i18n";
import { TOUR_STEPS } from "../lib/window/tour";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

// The interface language's mechanism (`docs/65-interface-language.md`, LC-5):
// reading a text, Russian's forms of a count, the English fallback, and a
// component redrawing in place when the language changes.

const AFTER = () => applyLanguage("auto", "en-US");
afterEach(AFTER);

/** The `{name}` placeholders of a catalog text, sorted. */
function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

describe("reading a text", () => {
  test("a key is read from the catalog with its values filled", () => {
    applyLanguage("english");
    expect(t("ui.settings.title.models")).toBe("Model provider");
    expect(t("ui.settings.agent.default", { value: 40 })).toBe("Default 40.");
  });

  test("a selected language is the one texts are read in", () => {
    applyLanguage("russian");
    expect(language()).toBe("ru");
    expect(t("ui.settings.title.models")).toBe("Провайдер моделей");
    applyLanguage("english");
    expect(t("ui.settings.title.models")).toBe("Model provider");
  });

  /// Both catalogs hold every key the backend can send now — the test beside
  /// this one keeps them level — so the fallback is asked of a key only the
  /// English catalog has, which is what a half-translated screen would meet.
  test("a key the Russian catalog lacks reads in English, so a half-translated screen reads", () => {
    const onlyEnglish = "ui.settings.only_in_english";
    (en as Record<string, string>)[onlyEnglish] = "kept in English: {reason}";
    try {
      applyLanguage("russian");
      expect(t(onlyEnglish as never, { reason: "gone" })).toBe("kept in English: gone");
    } finally {
      delete (en as Record<string, string>)[onlyEnglish];
      applyLanguage("english");
    }
  });

  test("a key nobody wrote is shown as itself rather than swallowed", () => {
    applyLanguage("english");
    expect(t("ui.settings.no_such_key")).toBe("ui.settings.no_such_key");
  });

  test("a value the text has no placeholder for is left alone", () => {
    applyLanguage("english");
    expect(t("ui.settings.agent.default", { value: 3 })).toBe("Default 3.");
  });
});

describe("Russian counts", () => {
  test("each number takes the form it asks for: 1, 2, 5, 11, 21, 101", () => {
    applyLanguage("russian");
    const said = (n: number) => t("ui.settings.skills.read", { count: n, on: n, total: 4 });
    expect(said(1)).toBe("1 из 4 прочитана");
    expect(said(2)).toBe("2 из 4 прочитаны");
    expect(said(5)).toBe("5 из 4 прочитано");
    expect(said(11)).toBe("11 из 4 прочитано");
    expect(said(21)).toBe("21 из 4 прочитана");
    expect(said(101)).toBe("101 из 4 прочитана");
  });

  test("English has its own two forms for the same key", () => {
    applyLanguage("english");
    expect(t("ui.settings.skills.read", { count: 1, on: 1, total: 4 })).toBe("1 of 4 folder read");
    expect(t("ui.settings.skills.read", { count: 3, on: 3, total: 4 })).toBe("3 of 4 folders read");
  });

  test("the count of models takes the Russian form too: 1, 2, 5", () => {
    applyLanguage("russian");
    const said = (n: number) => t("ui.onboarding.connect.models", { count: n });
    expect(said(1)).toBe("1 модель");
    expect(said(3)).toBe("3 модели");
    expect(said(5)).toBe("5 моделей");
    expect(said(21)).toBe("21 модель");
  });

  test("the counts of the provider list take their forms too", () => {
    applyLanguage("russian");
    expect(t("ui.onboarding.provider.more", { count: 1 })).toBe("Искать среди 1 провайдера");
    expect(t("ui.onboarding.provider.more", { count: 22 })).toBe("Искать среди 22 провайдеров");
    expect(t("ui.onboarding.catalog.search", { count: 5 })).toBe("Искать среди 5 провайдеров");
    expect(t("ui.onboarding.catalog.search", { count: 21 })).toBe("Искать среди 21 провайдера");
    applyLanguage("english");
    expect(t("ui.onboarding.provider.more", { count: 1 })).toBe("Search 1 more provider");
    expect(t("ui.onboarding.provider.more", { count: 212 })).toBe("Search 212 more providers");
  });

  test("a count without a form in the catalog falls back to the plain key", () => {
    applyLanguage("english");
    // `ui.settings.agent.default` has no `_one`/`_other` beside it.
    expect(t("ui.settings.agent.default", { count: 2, value: 9 })).toBe("Default 9.");
  });
});

describe("choosing the language", () => {
  test("auto follows the system: Russian for any ru, English for everything else", () => {
    for (const [system, expected] of [
      ["ru", "ru"],
      ["ru-RU", "ru"],
      ["RU", "ru"],
      ["en-US", "en"],
      ["de-DE", "en"],
      ["", "en"],
    ] as const) {
      expect(resolveLanguage("auto", system)).toBe(expected);
    }
  });

  test("a picked language ignores the system", () => {
    expect(resolveLanguage("english", "ru-RU")).toBe("en");
    expect(resolveLanguage("russian", "en-US")).toBe("ru");
  });

  test("only a setting of auto follows a change of the system's language", async () => {
    Object.defineProperty(navigator, "language", { value: "ru-RU", configurable: true });
    try {
      // Picked English on a machine that later turns Russian: the pick stands.
      applyLanguage("english", "en-US");
      await systemChange(async () => "english");
      expect(language()).toBe("en");
      // `auto` is the one that follows.
      await systemChange(async () => "auto");
      expect(language()).toBe("ru");
    } finally {
      Object.defineProperty(navigator, "language", { value: "en-US", configurable: true });
    }
  });

  /// `auto` on a Russian system resolves to the language the module already
  /// holds, so the early return must not skip `<html lang>`: the page ships
  /// `lang="en"`, and a reader goes by the attribute, not the catalog.
  test("the html lang is said even when the language does not move", () => {
    applyLanguage("russian");
    document.documentElement.lang = "en"; // as index.html ships it
    applyLanguage("auto", "ru-RU");
    expect(document.documentElement.lang).toBe("ru");
  });

  test("Intl formats with the language on screen", () => {
    applyLanguage("russian");
    expect(locale()).toBe("ru-RU");
    applyLanguage("english");
    expect(locale()).toBe("en-US");
  });
});

describe("the catalogs", () => {
  const source = en as Record<string, string>;
  const translated = ru as Record<string, string>;

  /** The base of a plural form — `read_few` is `read`. */
  const baseOf = (key: string) => /^(.*)_(?:one|few|many|other)$/.exec(key)?.[1];

  test("every Russian key is in the English one with the same placeholders", () => {
    for (const [key, text] of Object.entries(translated)) {
      const base = baseOf(key) ?? key;
      // Russian has four forms where English has two. A `_few` or a `_many` is
      // the plural, so it is read against the English `_other`; its `_one` may
      // carry no count at all («read a file» beside «прочитал {count} файла»).
      const suffix = key.slice(base.length);
      const english =
        source[key] ??
        source[`${base}_${suffix === "_one" ? "one" : "other"}`] ??
        Object.entries(source).find(([other]) => other.startsWith(`${base}_`))?.[1];
      expect(english, `${key} has no English text under ${base}`).toBeString();
      expect(placeholders(text), key).toEqual(placeholders(english as string));
    }
  });

  /// A count is read through the group's base: `t("x" as PluralBase, { count })`
  /// looks up `x_one`, `x_few` and so on, and falls back to `x` itself — a base
  /// with no forms of its own reads «1 findings» and says nothing about why.
  test("every count a screen asks for has its base and both forms in the catalogs", () => {
    const roots = ["src/components", "src/lib", "src/hooks"];
    // Recursive: components live in feature folders (chat/, workspace/, pages/…).
    const files = roots.flatMap((root) =>
      [...new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: `${import.meta.dir}/../${root.replace("src/", "")}` })].map(
        (name) => `${import.meta.dir}/../${root.replace("src/", "")}/${name}`,
      ),
    );
    const bases = new Set<string>();
    for (const file of files) {
      const text = require("fs").readFileSync(file, "utf8") as string;
      for (const match of text.matchAll(/t\("([a-z0-9.]+)" as PluralBase/g)) bases.add(match[1]);
    }
    expect(bases.size).toBeGreaterThan(10);
    const missing = [...bases].flatMap((base) =>
      [base, `${base}_one`, `${base}_other`].filter((key) => source[key] === undefined || translated[key] === undefined),
    );
    expect(missing).toEqual([]);
  });

  /// A key nothing reads is a screen still in English: `ui.mcpi.paste.hint` was
  /// written, translated and never called, and the paste step stayed as it was.
  /// A key built by a template (`ui.files.touch.${touch}`) counts as read.
  test("every text a screen may show is read by the code", () => {
    const roots = ["components", "lib", "hooks"];
    // `App.tsx` and `main.tsx` stand at the root of `src/`, beside the folders.
    // The folders are scanned recursively (components live in feature folders);
    // the root stays flat — a recursive "." would read the tests themselves.
    const sources = [...roots, "."].flatMap((root) =>
      [...new Bun.Glob(root === "." ? "*.{ts,tsx}" : "**/*.{ts,tsx}").scanSync({ cwd: `${import.meta.dir}/../${root}` })].map((name) =>
        require("fs").readFileSync(`${import.meta.dir}/../${root}/${name}`, "utf8"),
      ),
    );
    const code = sources.join("\n");
    const templated = [...code.matchAll(/`([a-z0-9.]+)\$\{/g)].map((m) => m[1]);
    const form = /_(one|few|many|other)$/;
    const unread = Object.keys(source)
      .filter((key) => key.startsWith("ui.") && !form.test(key))
      .filter((key) => !code.includes(`"${key}"`) && !templated.some((prefix) => key.startsWith(prefix)));
    expect(unread).toEqual([]);
  });

  /// A key Russian never got is a line of the window still in English, and the
  /// other tests only looked at the namespaces they happened to name.
  test("every text of the English catalog has its Russian", () => {
    const missing = Object.keys(source).filter((key) => translated[key] === undefined);
    expect(missing).toEqual([]);
  });

  /// A feature's name, summary and description reach the window through the
  /// catalog by its id (`featureText` in `lib/features`); a feature without them
  /// shows its key.
  test("every feature in the manifest has its words in both catalogs", () => {
    const manifest = require("fs").readFileSync(`${import.meta.dir}/../../src-tauri/src/domain/ui/features.rs`, "utf8") as string;
    const ids = [...manifest.matchAll(/^\s*id: "([a-z-]+)",$/gm)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(5);
    const missing = ids.flatMap((id) =>
      ["name", "summary", "description"].flatMap((part) => {
        const key = `ui.feature.${id}.${part}`;
        return source[key] === undefined || translated[key] === undefined ? [key] : [];
      }),
    );
    expect(missing).toEqual([]);
  });

  /// A Russian line that is the English one is a line of the window in English,
  /// and the test above only asked that the key be there — «One more thing» and
  /// a feature's English name reached the first screen that way. A value that is
  /// only its params, or a single word, has nothing to translate; prose with a
  /// space is either translated or named here with the reason it is not.
  test("no prose of the Russian catalog is still the English one", () => {
    const stays: Record<string, string> = {
      "ui.onboarding.tour.title": "the last step's title, written that way on purpose in both",
      "ui.pr.kind.open": "git's own name for a pull request, in the branch's log",
      "ui.prov.effort.hint": "the effort levels as the providers name them",
      "ui.prov.top_p": "the sampling parameter's own name",
      "ui.shell.account": "the product's name",
      "ui.tool.pullRequestStatus": "the tool's name, as the model calls it",
      "ui.http.auth_oauth2": "the grant's own name, as OAuth calls it",
      "ui.feature.deepseek-api.name": "the product's own name, the same in both",
      "ui.feature.opencode-go.name": "the product's own name, the same in both",
    };
    const same = Object.keys(source)
      .filter((key) => source[key] === translated[key])
      .filter((key) => /[A-Za-zА-Яа-я]/.test(source[key]) && source[key].includes(" ") && !source[key].includes("{"))
      .filter((key) => stays[key] === undefined);
    expect(same).toEqual([]);
  });

  test("every text of the Settings screen is translated", () => {
    const missing = Object.keys(source).filter((key) => key.startsWith("ui.settings.") && translated[key] === undefined);
    expect(missing).toEqual([]);
  });

  test("the first run and the tour are translated too", () => {
    const missing = Object.keys(source).filter(
      (key) => (key.startsWith("ui.onboarding.") || key.startsWith("ui.tour.")) && translated[key] === undefined,
    );
    expect(missing).toEqual([]);
  });

  test("every step of the tour has its words in both catalogs", () => {
    for (const step of TOUR_STEPS) {
      for (const key of [step.titleKey, step.bodyKey]) {
        expect(source[key], `${step.id} is missing ${key}`).toBeString();
        expect(translated[key], `${step.id} has no Russian ${key}`).toBeString();
      }
    }
  });

  test("the Russian texts speak to one person: no «мы» beside an instruction", () => {
    // `docs/65`: обращение на «вы»; «Настроим … подключите» переключало лицо
    // посреди фразы. The app may offer its own help («проведём», «покажем»),
    // but the work the user came to do is never done in their name.
    const firstPerson = /(^|[^а-яё])(настроим|подключим|проверим|начнём|включим|выключим|сохраним|вернём|откроем|поднимем|посмотрим|сделаем|запустим)([^а-яё]|$)/i;
    const offenders = Object.entries(translated)
      .filter(([key]) => key.startsWith("ui."))
      .filter(([, text]) => firstPerson.test(text))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test("the errors the Settings screen shows are translated too", () => {
    const areas = ["settings.", "keys.", "provider.", "workspace.", "chat.", "turn.", "internal"];
    const missing = Object.keys(source).filter(
      (key) => (areas.some((area) => key.startsWith(area)) || key === "internal") && translated[key] === undefined,
    );
    expect(missing).toEqual([]);
  });
});

describe("what a rejection reads as", () => {
  const code = { code: "workspace.not_a_folder", params: { path: "/tmp/x" }, message: "/tmp/x is not a folder" };

  test("a code is translated with its parameters", () => {
    applyLanguage("english");
    expect(errorText(code)).toBe("/tmp/x is not a folder");
    applyLanguage("russian");
    expect(errorText(code)).toBe("/tmp/x — не папка");
  });

  test("a code this build does not know shows the message the backend sent", () => {
    applyLanguage("russian");
    expect(errorText({ code: "nowhere.at_all", message: "something odd" })).toBe("something odd");
    expect(errorText({ code: "nowhere.at_all" })).toBe("nowhere.at_all");
  });

  test("a string, an Error and anything else read as their own words", () => {
    applyLanguage("russian");
    expect(errorText("a plain refusal")).toBe("a plain refusal");
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText(undefined)).toBe("undefined");
  });

  test("the text follows the language, not the moment the failure happened", () => {
    applyLanguage("english");
    const finished = { ...code };
    applyLanguage("russian");
    expect(errorText(finished)).toBe("/tmp/x — не папка");
  });
});

describe("a window redrawn", () => {
  /** A memoised component that draws a text and holds state of its own. */
  const Word = memo(function Word() {
    const t = useT();
    const [taps, setTaps] = useState(0);
    return (
      <button type="button" onClick={() => setTaps(taps + 1)}>
        {t("ui.settings.title.models")} · {taps}
      </button>
    );
  });

  test("a component under memo takes the new language and keeps its state", async () => {
    applyLanguage("english");
    const { getByRole } = render(<Word />);
    const button = getByRole("button");
    expect(button.textContent).toBe("Model provider · 0");
    act(() => button.click());
    expect(button.textContent).toBe("Model provider · 1");

    act(() => applyLanguage("russian"));
    expect(button.textContent).toBe("Провайдер моделей · 1");
  });
});
