import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Onboarding } from "../components/onboarding/Onboarding";
import { useOnboarding } from "../hooks/onboarding/useOnboarding";
import { shouldOnboard, isDeepSeek } from "../lib/window/onboarding";
import { IS_MAC } from "../lib/shortcuts";
import { applyLanguage } from "../lib/ui/i18n";
import { useShortcuts } from "../hooks/ui/useShortcuts";
import { llmSettings, DEFAULT_TURN_LIMITS, type LlmSettings, type ProviderConfig, type ProviderView, type UiLanguage } from "../lib/settings/settings";
import type { FeatureView } from "../lib/pages/catalog/features";

const provider = (id: string): ProviderView => ({ id, baseUrl: "https://example.test/v1", hasApiKey: false });

const settings = (providers: ProviderView[] = []): LlmSettings => ({
  providers,
  activeProviderId: providers[0]?.id ?? null,
  debugLogging: false,
  replyLanguage: "auto",
  turnLimits: DEFAULT_TURN_LIMITS,
  keyStore: "file",
});

const feature = (id: string, name: string, on: boolean, defaultOn: boolean, within: string | null = null, alwaysOn = false): FeatureView => ({
  id,
  name,
  description: `${name} in a sentence or two`,
  summary: `${name} in one line`,
  on,
  defaultOn,
  alwaysOn,
  tools: [],
  toolsOn: true,
  layoutSwitchOn: false,
  layoutSwitchSupported: false,
  places: [],
  data: null,
  hasData: false,
  within,
});

const extras = (over: Partial<Parameters<typeof Onboarding>[0]["features"]> = {}) => ({
  list: [
    feature("deepseek-api", "DeepSeek API", false, false),
    feature("meeting-notes", "Meeting notes", false, false),
    // A setting inside Meeting notes (`within`), not a card of its own.
    feature("voice-memory", "Remember voices", false, false, "meeting-notes"),
    feature("mongodb", "MongoDB", false, false),
    feature("voice-input", "Voice input", false, false),
    // On by default: the app's normal surface, not an extra to ask about.
    feature("board", "Board", true, true),
  ],
  onSet: mock((_id: string, _on: boolean) => {}),
  error: null,
  ...over,
});

const saving = () => mock(async (_p: ProviderConfig, _k: string | null, _from: string | null) => true);

const ops = (over: Partial<Parameters<typeof Onboarding>[0]["provider"]> = {}) => ({
  busy: false,
  error: null,
  onSave: saving(),
  onProbe: mock(async (_p: ProviderConfig, _k: string | null) => ["a-model", "b-model"]),
  ...over,
});

const screenProps = (
  over: Parameters<typeof ops>[0] = {},
  extrasOver: Parameters<typeof extras>[0] = {},
  language = "auto" as UiLanguage,
) => ({
  provider: ops(over),
  features: extras(extrasOver),
  uiLanguage: language,
  onUiLanguage: mock((_language: UiLanguage) => {}),
  onSkip: mock(() => {}),
  onFinish: mock(() => {}),
  onTour: mock(() => {}),
});

const open = (over: Parameters<typeof ops>[0] = {}, extrasOver: Parameters<typeof extras>[0] = {}) => {
  const props = screenProps(over, extrasOver);
  render(<Onboarding {...props} />);
  return props;
};

/** The provider step, reached the way a user reaches it. */
const atProviderStep = (over: Parameters<typeof ops>[0] = {}, extrasOver: Parameters<typeof extras>[0] = {}) => {
  const props = open(over, extrasOver);
  fireEvent.click(screen.getByRole("button", { name: "Get started" }));
  return props;
};

const card = (name: RegExp) => screen.getByRole("button", { name });

// A field's own label, and its hint when it has one — a wrapping label's text
// is both.
const field = (label: string | RegExp) => screen.getByLabelText(label) as HTMLInputElement;

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

/** The last step, reached the way a user reaches it: a provider connected. */
const atExtrasStep = async (over: Parameters<typeof ops>[0] = {}, extrasOver: Parameters<typeof extras>[0] = {}) => {
  const props = atProviderStep(over, extrasOver);
  fireEvent.click(card(/OpenAI/));
  fireEvent.click(button("Continue"));
  await waitFor(() => expect(button("Connect")).toBeTruthy());
  fireEvent.click(button("Connect"));
  await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
  return props;
};

afterEach(() => {
  localStorage.clear();
  // The language is a store of the whole window, so a test that changes it
  // puts it back for the next one.
  applyLanguage("auto", "en-US");
});

describe("when the screen is due", () => {
  test("not while the settings are still being read", () => {
    expect(shouldOnboard(null)).toBe(false);
  });

  test("when nothing can answer yet", () => {
    expect(shouldOnboard(settings())).toBe(true);
  });

  test("not with a provider saved, when the screen was never opened", () => {
    expect(shouldOnboard(settings([provider("openai")]))).toBe(false);
  });

  test("with a provider saved, when the setup was begun and left", () => {
    // Connected, then quit: the provider is saved and the walk is not over.
    expect(shouldOnboard({ ...settings([provider("openai")]), onboarding: "started" })).toBe(true);
  });

  test("not after it was skipped", () => {
    expect(shouldOnboard({ ...settings(), onboarding: "dismissed" })).toBe(false);
  });

  test("not after it was finished, even with no provider left", () => {
    expect(shouldOnboard({ ...settings(), onboarding: "finished" })).toBe(false);
  });
});

describe("the host that means DeepSeek", () => {
  test("its own host, on any path — and nothing in front of it", () => {
    expect(isDeepSeek("https://api.deepseek.com")).toBe(true);
    expect(isDeepSeek("https://api.deepseek.com/v1/")).toBe(true);
    expect(isDeepSeek(" https://API.deepseek.com ")).toBe(true);
    expect(isDeepSeek("https://api.deepseek.com.evil.example/v1")).toBe(false);
    expect(isDeepSeek("https://gateway.example/api.deepseek.com")).toBe(false);
    expect(isDeepSeek("https://openrouter.ai/api/v1")).toBe(false);
    expect(isDeepSeek("not a url")).toBe(false);
    expect(isDeepSeek("")).toBe(false);
  });
});

describe("the keys of the window behind it", () => {
  test("are held while the screen is up, and let go with it", () => {
    const spy = mock(() => {});
    const press = () =>
      fireEvent.keyDown(window, { code: "Slash", key: "/", ctrlKey: !IS_MAC, metaKey: IS_MAC });
    // A pane behind the layer, still mounted and still listening on the window.
    function Keys() {
      useShortcuts({ shortcuts: spy });
      return null;
    }
    const props = screenProps();

    const tree = render(<Keys />);
    press();
    expect(spy).toHaveBeenCalledTimes(1);

    // Up, the screen keeps the press to itself: nothing opens behind it.
    tree.rerender(
      <>
        <Keys />
        <Onboarding {...props} />
      </>,
    );
    press();
    expect(spy).toHaveBeenCalledTimes(1);

    tree.rerender(<Keys />);
    press();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("the offer of a tour", () => {
  test("Take the tour hands the window over, and closes the screen", async () => {
    const props = await atExtrasStep();
    fireEvent.click(button("Next"));
    fireEvent.click(button("Take the tour"));
    expect(props.onTour).toHaveBeenCalledTimes(1);
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  test("Start working closes the screen without a tour", async () => {
    const props = await atExtrasStep();
    fireEvent.click(button("Next"));
    fireEvent.click(button("Start working"));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
    expect(props.onTour).not.toHaveBeenCalled();
  });
});

function Harness({ llm }: { llm: LlmSettings | null }) {
  const { open, dismiss, finish } = useOnboarding(llm, () => {});
  return (
    <div>
      <span>{open ? "open" : "closed"}</span>
      <button type="button" onClick={dismiss}>
        skip
      </button>
      <button type="button" onClick={finish}>
        finish
      </button>
    </div>
  );
}

const state = () => screen.getByText(/^(open|closed)$/).textContent;

describe("useOnboarding", () => {
  test("an empty data directory starts setup despite old webview flags", async () => {
    localStorage.setItem("atlas-onboarding-finished", "true");
    localStorage.setItem("atlas-onboarding-dismissed", "true");
    const { rerender } = render(<Harness llm={null} />);
    rerender(<Harness llm={{ ...settings(), onboarding: null }} />);
    await waitFor(() => expect(state()).toBe("open"));
  });

  test("opens once the settings arrive without a provider", async () => {
    const { rerender } = render(<Harness llm={null} />);
    expect(state()).toBe("closed");
    rerender(<Harness llm={settings()} />);
    await waitFor(() => expect(state()).toBe("open"));
  });

  test("stays closed for a launch that found a provider", async () => {
    render(<Harness llm={settings([provider("openai")])} />);
    await waitFor(() => expect(state()).toBe("closed"));
  });

  test("opening remembers that the setup was begun", async () => {
    render(<Harness llm={settings()} />);
    await waitFor(() => expect(state()).toBe("open"));
    expect((await llmSettings()).onboarding).toBe("started");
  });

  test("a provider saved mid-way brings it back on the next launch", async () => {
    // The first launch had nothing to answer with, and its walk was left half done.
    render(<Harness llm={{ ...settings([provider("openai")]), onboarding: "started" }} />);
    await waitFor(() => expect(state()).toBe("open"));
  });

  test("a finish is remembered, and a provider removed later does not ask again", async () => {
    const { rerender } = render(<Harness llm={settings()} />);
    await waitFor(() => expect(state()).toBe("open"));
    fireEvent.click(button("finish"));
    expect(state()).toBe("closed");
    expect((await llmSettings()).onboarding).toBe("finished");
    rerender(<Harness llm={settings([])} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state()).toBe("closed");
  });

  test("a skip is remembered", async () => {
    render(<Harness llm={settings()} />);
    await waitFor(() => expect(state()).toBe("open"));
    fireEvent.click(button("skip"));
    expect(state()).toBe("closed");
    expect((await llmSettings()).onboarding).toBe("dismissed");
  });

  test("a window that already skipped never opens", async () => {
    render(<Harness llm={{ ...settings(), onboarding: "dismissed" }} />);
    await waitFor(() => expect(state()).toBe("closed"));
  });

  test("removing the last provider mid-launch does not throw it up", async () => {
    const { rerender } = render(<Harness llm={settings([provider("openai")])} />);
    await waitFor(() => expect(state()).toBe("closed"));
    // Read once: what later settings say is not a reason to ask again.
    rerender(<Harness llm={settings()} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state()).toBe("closed");
  });
});

describe("the welcome step", () => {
  test("comes first, and Get started moves on", () => {
    open();
    expect(screen.getByText("Welcome to Kibo Agent")).toBeTruthy();
    fireEvent.click(button("Get started"));
    expect(screen.getByText("Connect a model")).toBeTruthy();
  });

  test("Skip for now asks first, and skipping is its own button", () => {
    const props = open();
    fireEvent.click(button("Skip for now"));
    // Nothing is given up by the question being asked.
    expect(props.onSkip).not.toHaveBeenCalled();
    expect(screen.getByText("The wizard will not open again")).toBeTruthy();
    // Where a provider goes instead, named the way Settings names it.
    expect(screen.getByText(/in Settings, under Models/)).toBeTruthy();
    fireEvent.click(button("Okay"));
    expect(props.onSkip).toHaveBeenCalledTimes(1);
  });

  test("the corner Skip asks from any step too", () => {
    const props = atProviderStep();
    fireEvent.click(button("Skip"));
    expect(props.onSkip).not.toHaveBeenCalled();
    fireEvent.click(button("Okay"));
    expect(props.onSkip).toHaveBeenCalledTimes(1);
  });

  test("Back from the question leaves the step as it was, without a mark", () => {
    const props = atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Skip"));
    fireEvent.click(button("Back"));
    // The form it came from, and nothing skipped: a key typed there is still there.
    expect(field("Name").value).toBe("openai");
    expect(props.onSkip).not.toHaveBeenCalled();
  });
});

describe("choosing a provider and connecting it", () => {
  test("fills the form from the card picked", () => {
    atProviderStep();
    fireEvent.click(card(/OpenAI/));
    expect(field("Name").value).toBe("openai");
    expect(field("API address").value).toBe("https://api.openai.com/v1");
  });

  test("the card's protocol and address come with it", async () => {
    const props = atProviderStep();
    fireEvent.click(card(/Anthropic/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(props.provider.onProbe).toHaveBeenCalled());
    expect((props.provider.onProbe as ReturnType<typeof mock>).mock.calls[0][0]).toMatchObject({
      id: "anthropic",
      kind: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
    });
  });

  test("an endpoint of its own needs both a name and an address", () => {
    atProviderStep();
    fireEvent.click(card(/Other/));
    expect(field("Name").value).toBe("");
    expect(button("Continue").disabled).toBe(true);
    fireEvent.change(field("Name"), { target: { value: "mine" } });
    expect(button("Continue").disabled).toBe(true);
    fireEvent.change(field("API address"), { target: { value: "https://llm.corp.test/v1" } });
    expect(button("Continue").disabled).toBe(false);
  });

  test("an endpoint of its own picks which wire it speaks", async () => {
    const props = atProviderStep();
    fireEvent.click(card(/Other/));
    fireEvent.click(screen.getByRole("radio", { name: "Anthropic" }));
    fireEvent.change(field("Name"), { target: { value: "corp" } });
    fireEvent.change(field("API address"), { target: { value: "https://llm.corp.test" } });
    fireEvent.click(button("Continue"));

    await waitFor(() => expect(props.provider.onProbe).toHaveBeenCalledTimes(1));
    expect((props.provider.onProbe as ReturnType<typeof mock>).mock.calls[0][0]).toMatchObject({
      id: "corp",
      kind: "anthropic",
      baseUrl: "https://llm.corp.test",
    });
  });

  test("a card brings its own protocol, with nothing to choose", () => {
    atProviderStep();
    fireEvent.click(card(/OpenAI/));
    expect(screen.queryByRole("radiogroup", { name: "Protocol" })).toBeNull();
  });

  test("a chosen provider is named by its mark, not by a heading", () => {
    atProviderStep();
    // Nothing chosen yet, so nothing to mark.
    expect(document.querySelector("svg.provider-logo")).toBeNull();

    fireEvent.click(card(/OpenAI/));
    expect(document.querySelector("svg.provider-logo")).toBeTruthy();
    // The mark and the address under it say which provider this is.
    expect(screen.queryByText(/Connect OpenAI/)).toBeNull();
    expect(screen.queryByText("Your own endpoint")).toBeNull();
  });

  test("another provider is another check: the old model list is not carried over", async () => {
    atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Model" })).toBeTruthy());

    fireEvent.click(button("Back"));
    fireEvent.click(card(/DeepSeek/));
    expect(screen.queryByRole("radiogroup", { name: "Model" })).toBeNull();
    expect(button("Continue")).toBeTruthy();
  });

  test("a card comes with its address, so there is nothing to fill", () => {
    atProviderStep();
    fireEvent.click(card(/Anthropic/));
    expect(field("Name").value).toBe("anthropic");
    expect(button("Continue").disabled).toBe(false);
  });

  test("checks the key, then saves the model picked", async () => {
    const props = atProviderStep();
    fireEvent.click(card(/DeepSeek/));
    fireEvent.change(field(/API key/), { target: { value: "  sk-1  " } });
    fireEvent.click(button("Continue"));

    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Model" })).toBeTruthy());
    expect(props.provider.onProbe).toHaveBeenCalledTimes(1);
    expect((props.provider.onProbe as ReturnType<typeof mock>).mock.calls[0][1]).toBe("sk-1");
    // The first model it lists is what the provider's default would send.
    expect(screen.getByRole("radio", { name: "a-model" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(button("Connect"));
    // Saved, and on to the extras: closing the screen is the last step's job.
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    expect(props.onFinish).not.toHaveBeenCalled();
    fireEvent.click(button("Next"));
    fireEvent.click(button("Start working"));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
    const [saved, key] = (props.provider.onSave as ReturnType<typeof mock>).mock.calls[0];
    expect(saved).toMatchObject({ id: "deepseek", baseUrl: "https://api.deepseek.com", model: "a-model" });
    expect(key).toBe("sk-1");
  });

  test("pins the model picked rather than the first", async () => {
    const props = atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(screen.getByRole("radio", { name: "b-model" })).toBeTruthy());
    fireEvent.click(screen.getByRole("radio", { name: "b-model" }));
    fireEvent.click(button("Connect"));
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    expect((props.provider.onSave as ReturnType<typeof mock>).mock.calls[0][0].model).toBe("b-model");
  });

  test("a refused check is shown, saves nothing, and can be saved anyway", async () => {
    const props = atProviderStep({
      onProbe: mock(async () => {
        throw new Error("401 Unauthorized");
      }),
    });
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("401 Unauthorized"));
    expect(props.provider.onSave).not.toHaveBeenCalled();

    fireEvent.click(button("Save anyway"));
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    // Saved without a pin: "auto" is the provider's own default.
    expect((props.provider.onSave as ReturnType<typeof mock>).mock.calls[0][0].model).toBeNull();
  });

  test("carries the card's certificate and headers into what is saved", async () => {
    const props = atProviderStep({ onProbe: mock(async () => []) });
    fireEvent.click(card(/AlfaGen/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(button("Connect")).toBeTruthy());
    // The card brings its own certificate: a line under the form saying so is
    // news the user cannot act on.
    expect(document.querySelector(".onboarding-note")).toBeNull();
    fireEvent.click(button("Connect"));

    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    const saved = (props.provider.onSave as ReturnType<typeof mock>).mock.calls[0][0] as ProviderConfig;
    expect(saved.trustedCertPem).toContain("BEGIN CERTIFICATE");
    expect(saved.requestHeaders?.["User-Agent"]).toContain("Kibo-Agent");
    expect(saved.contextLimit).toBe(400_000);
  });

  test("asks once, and is busy until the provider answers", async () => {
    let release: (list: string[]) => void = () => {};
    const props = atProviderStep({ onProbe: mock(() => new Promise<string[]>((resolve) => (release = resolve))) });
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    // Nothing to press twice: the answer is what decides what comes next.
    expect(button("Checking…").disabled).toBe(true);
    expect((props.provider.onProbe as ReturnType<typeof mock>).mock.calls.length).toBe(1);

    release(["solo"]);
    await waitFor(() => expect(button("Connect")).toBeTruthy());
    expect(screen.getByRole("radio", { name: "solo" }).getAttribute("aria-checked")).toBe("true");
  });

  test("changing the key after a passing check asks for a check again", async () => {
    atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Model" })).toBeTruthy());

    fireEvent.change(field(/API key/), { target: { value: "sk-2" } });
    expect(screen.queryByRole("radiogroup", { name: "Model" })).toBeNull();
  });

  test("changing the address after a passing check asks for a check again", async () => {
    atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Model" })).toBeTruthy());

    fireEvent.change(field("API address"), { target: { value: "https://api.openai.com/v2" } });
    expect(screen.queryByRole("radiogroup", { name: "Model" })).toBeNull();
    expect(button("Continue")).toBeTruthy();
  });

  test("a probe's answer for the old address does not come back over an edit", async () => {
    let release: (list: string[]) => void = () => {};
    const props = atProviderStep({ onProbe: mock(() => new Promise<string[]>((resolve) => (release = resolve))) });
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    const first = release;

    // The address is edited while the check is in flight: the form is ready
    // to check again, and a new check starts before the old one answers.
    fireEvent.change(field("API address"), { target: { value: "https://api.openai.com/v2" } });
    expect(button("Continue")).toBeTruthy();
    fireEvent.click(button("Continue"));

    // The old answer lands mid-check: it neither brings a list nor ends it.
    await act(async () => first(["old-model"]));
    expect(screen.queryByRole("radiogroup", { name: "Model" })).toBeNull();
    expect(button("Checking…").disabled).toBe(true);

    // The new check is the one whose list is pinned and saved.
    await act(async () => release(["new-model"]));
    fireEvent.click(button("Connect"));
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    expect((props.provider.onSave as ReturnType<typeof mock>).mock.calls[0][0]).toMatchObject({
      baseUrl: "https://api.openai.com/v2",
      model: "new-model",
    });
  });

  test("a key typed while the check is in flight is not saved unchecked", async () => {
    let release: (list: string[]) => void = () => {};
    const props = atProviderStep({ onProbe: mock(() => new Promise<string[]>((resolve) => (release = resolve))) });
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));

    fireEvent.change(field(/API key/), { target: { value: "sk-new" } });
    await act(async () => release(["old-model"]));
    expect(screen.queryByRole("radiogroup", { name: "Model" })).toBeNull();
    expect(props.provider.onSave).not.toHaveBeenCalled();
    expect(button("Continue")).toBeTruthy();
  });

  test("a refusal for the form as it was does not come back over an edit either", async () => {
    let refuse: (e: Error) => void = () => {};
    atProviderStep({ onProbe: mock(() => new Promise<string[]>((_, reject) => (refuse = reject))) });
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));

    fireEvent.change(field(/API key/), { target: { value: "sk-new" } });
    await act(async () => refuse(new Error("401 for the old key")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Continue")).toBeTruthy();
  });

  test("a key typed for one provider does not follow to the next", async () => {
    const props = atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.change(field(/API key/), { target: { value: "sk-secret" } });

    fireEvent.click(button("Back"));
    fireEvent.click(card(/DeepSeek/));
    expect(field(/API key/).value).toBe("");
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(props.provider.onProbe).toHaveBeenCalledTimes(1));
    expect((props.provider.onProbe as ReturnType<typeof mock>).mock.calls[0][1]).toBe("");
  });

  test("Enter in a field does what the button does", async () => {
    const props = atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.keyDown(field(/API key/), { code: "Enter", key: "Enter" });
    await waitFor(() => expect(props.provider.onProbe).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(button("Connect")).toBeTruthy());
    fireEvent.keyDown(field("Name"), { code: "Enter", key: "Enter" });
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    fireEvent.click(button("Next"));
    fireEvent.click(button("Start working"));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  test("never saves under a refusal from the backend", async () => {
    const props = atProviderStep({
      onProbe: mock(async () => []),
      onSave: mock(async () => false),
    });
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(button("Connect")).toBeTruthy());
    fireEvent.click(button("Connect"));
    await waitFor(() => expect(props.provider.onSave).toHaveBeenCalledTimes(1));
    expect(props.onFinish).not.toHaveBeenCalled();
    // Not on to the last step either: nothing was saved to be ready with.
    expect(screen.queryByText("A few extras")).toBeNull();
  });

  test("the catalog searches the providers the cards do not show", () => {
    atProviderStep();
    fireEvent.click(button(/more providers/));
    const search = () => screen.getByPlaceholderText(/Search \d+ providers/) as HTMLInputElement;
    fireEvent.change(search(), { target: { value: "groq" } });
    expect(screen.getAllByRole("button", { name: /groq/i }).length).toBeGreaterThan(0);

    // Enter takes the first match, as the settings form's own list does.
    fireEvent.keyDown(search(), { code: "Enter", key: "Enter" });
    expect(field("Name").value).toBe("groq");

    // And a press on the row is the same pick. The list stays open behind the
    // cards, so the way back finds it there.
    fireEvent.click(button("Back"));
    fireEvent.change(search(), { target: { value: "groq" } });
    fireEvent.click(screen.getAllByRole("button", { name: /groq/i })[0]);
    expect(field("Name").value).toBe("groq");
  });

  test("a provider picked takes the cards' place, and Back brings them back", () => {
    atProviderStep();
    fireEvent.click(card(/OpenAI/));

    // The connection has the window now, and the cards are out of the way.
    expect(screen.queryByRole("button", { name: /Anthropic/ })).toBeNull();
    expect(field("Name").value).toBe("openai");

    fireEvent.click(button("Back"));
    expect(screen.getByRole("button", { name: /Anthropic/ })).toBeTruthy();
    expect(screen.queryByLabelText("Name")).toBeNull();

    fireEvent.click(card(/Anthropic/));
    expect(field("Name").value).toBe("anthropic");
  });
});

describe("the extras", () => {
  test("offers the parts the app leaves off, and only those", async () => {
    await atExtrasStep();
    expect(screen.getByText("A Meetings page: a call's recording becomes notes, the speech recognized here.")).toBeTruthy();
    expect(screen.getByText("A MongoDB page: your connections, their documents, queries and indexes.")).toBeTruthy();
    expect(screen.getByText("Dictate into the message box in Russian or English; the speech is recognized here.")).toBeTruthy();
    // The manifest's own words are the backend's, English, and the window shows the catalog's instead.
    expect(screen.queryByText("Meeting notes in one line")).toBeNull();
    // Board is on by default: the app's normal surface, not an extra to ask about.
    expect(screen.queryByRole("button", { name: /Board/ })).toBeNull();
    // Voice prints of other people are consented to in the Catalog, inside Meeting notes, not here.
    expect(screen.queryByRole("button", { name: /Remember voices/ })).toBeNull();
    // The connection page is kept for the way back, not drawn over this one.
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  test("a provider that is not DeepSeek is not offered DeepSeek API", async () => {
    await atExtrasStep();
    expect(screen.queryByRole("button", { name: /DeepSeek API/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Voice input/ })).toBeTruthy();
  });

  test("a DeepSeek provider is offered DeepSeek API", async () => {
    atProviderStep();
    fireEvent.click(card(/DeepSeek/));
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(button("Connect")).toBeTruthy());
    fireEvent.click(button("Connect"));
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());

    expect(screen.getByRole("button", { name: /DeepSeek API/ })).toBeTruthy();
  });

  test("a card turns one on, and says which", async () => {
    const props = await atExtrasStep();
    const card = screen.getByRole("button", { name: /Voice input/ });
    expect(card.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(card);
    expect((props.features.onSet as ReturnType<typeof mock>).mock.calls[0]).toEqual(["voice-input", true]);
  });

  test("one already on is turned off", async () => {
    const props = await atExtrasStep({}, { list: [feature("mongodb", "MongoDB", true, false)] });
    const card = screen.getByRole("button", { name: /MongoDB/ });
    expect(card.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(card);
    expect((props.features.onSet as ReturnType<typeof mock>).mock.calls[0]).toEqual(["mongodb", false]);
  });

  test("a choice that could not be saved says why", async () => {
    await atExtrasStep({}, { error: "the settings file is read-only" });
    expect(screen.getByText("the settings file is read-only")).toBeTruthy();
  });

  test("Next goes on to the offer of the tour", async () => {
    await atExtrasStep();
    fireEvent.click(button("Next"));
    expect(screen.getByText("One more thing")).toBeTruthy();
  });

  test("Back from the offer returns to the extras", async () => {
    await atExtrasStep();
    fireEvent.click(button("Next"));
    fireEvent.click(button("Back"));
    expect(screen.getByText("Dictate into the message box in Russian or English; the speech is recognized here.")).toBeTruthy();
  });

  test("Back from the last step keeps the form as it was saved", async () => {
    const props = await atProviderStep();
    fireEvent.click(card(/OpenAI/));
    fireEvent.change(field(/API key/), { target: { value: "sk-kept" } });
    fireEvent.click(button("Continue"));
    await waitFor(() => expect(button("Connect")).toBeTruthy());
    fireEvent.click(button("Connect"));
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());

    fireEvent.click(button("Back"));
    // Not a blank form: an empty key deletes the one that was just stored.
    expect(field("Name").value).toBe("openai");
    expect(field(/API key/).value).toBe("sk-kept");

    fireEvent.click(button("Connect"));
    await waitFor(() => expect(screen.getByText("Additional features")).toBeTruthy());
    expect((props.provider.onSave as ReturnType<typeof mock>).mock.calls[1][1]).toBe("sk-kept");
  });
});

describe("in Russian", () => {
  test("the screen redraws where it stands, keeping the step it is on", () => {
    applyLanguage("english");
    open();
    fireEvent.click(button("Get started"));
    // Through act(): the store's listeners redraw the tree as React would.
    act(() => applyLanguage("russian"));
    // Still on the provider step, in the other language.
    expect(screen.getByText("Подключите модель")).toBeTruthy();
    expect(button("Назад")).toBeTruthy();
    expect(screen.queryByText("Connect a model")).toBeNull();
  });

  test("the features offered are named by the catalog, in the screen's language", async () => {
    applyLanguage("russian");
    open();
    fireEvent.click(button("Начать"));
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Продолжить"));
    await waitFor(() => expect(button("Подключить")).toBeTruthy());
    fireEvent.click(button("Подключить"));
    await waitFor(() => expect(screen.getByText("Дополнительные возможности")).toBeTruthy());

    // A feature's name and line are the catalog's, not the manifest's English ones.
    expect(screen.getByText("Заметки встреч")).toBeTruthy();
    expect(screen.getByText("Страница встреч: запись звонка превращается в заметки, речь распознаётся здесь.")).toBeTruthy();
    expect(screen.queryByText("Meeting notes")).toBeNull();

    fireEvent.click(button("Далее"));
    expect(button("Ознакомиться")).toBeTruthy();
  });

  test("a count of models takes the form the number asks for", async () => {
    applyLanguage("russian");
    open({ onProbe: mock(async (_p: ProviderConfig, _k: string | null) => ["a", "b", "c"]) });
    fireEvent.click(button("Начать"));
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Продолжить"));
    await waitFor(() => expect(screen.getByText("3 модели")).toBeTruthy());
    // The radio the list draws is the provider's own name, not a text.
    expect(screen.getByRole("radiogroup", { name: "Модель" })).toBeTruthy();
  });

  test("a failure from the provider is shown in the language of the screen", async () => {
    applyLanguage("russian");
    open({
      onProbe: mock(async () => {
        throw { code: "provider.unavailable", params: { message: "no route" }, message: "the provider is unavailable: no route" };
      }),
    });
    fireEvent.click(button("Начать"));
    fireEvent.click(card(/OpenAI/));
    fireEvent.click(button("Продолжить"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("провайдер недоступен: no route"));
    // The refusal is kept as it came, so another language reads it again.
    act(() => applyLanguage("english"));
    expect(screen.getByRole("alert").textContent).toContain("the provider is unavailable: no route");
  });
});

describe("what the key's step promises", () => {
  test("nothing stands under the key's field: its own ⓘ carries the sentence", () => {
    open();
    fireEvent.click(button("Get started"));
    fireEvent.click(card(/OpenAI/));
    // The backend does read the key back — to put it in the request — so
    // "never read back" under the field was a promise the app cannot keep.
    expect(document.querySelector(".entry-hint")).toBeNull();
    // What it says instead is one press away, beside the label.
    fireEvent.click(screen.getByRole("button", { name: "More info" }));
    expect(screen.getByRole("tooltip").textContent).toContain(
      "encrypted on disk and sent only to the provider you choose",
    );
  });
});

describe("the language of the first screen", () => {
  test("the welcome screen offers it as a tray of three, and the pick is the caller's to keep", () => {
    const props = open();
    expect(screen.getByText("Welcome to Kibo Agent")).toBeTruthy();
    const tray = screen.getByRole("radiogroup", { name: "Interface language" });
    expect(tray.querySelectorAll('[role="radio"]').length).toBe(3);
    // A reader who cannot read English changes the language before anything else.
    fireEvent.click(screen.getByRole("radio", { name: "Русский" }));
    expect(props.onUiLanguage).toHaveBeenCalledWith("russian");
  });

  test("the segment of the language in use is the raised one", () => {
    render(<Onboarding {...screenProps({}, {}, "russian")} />);
    expect(screen.getByRole("radio", { name: "Русский" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "English" }).getAttribute("aria-checked")).toBe("false");
    // The system's own is a globe, and says so.
    expect(screen.getByRole("radio", { name: "As the system is" }).getAttribute("aria-checked")).toBe("false");
  });

  test("the tray is on every step, not only the first", () => {
    open();
    fireEvent.click(button("Get started"));
    expect(screen.getByRole("radiogroup", { name: "Interface language" })).toBeTruthy();
  });
});
