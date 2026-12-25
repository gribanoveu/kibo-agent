import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { StrictMode } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useKafka } from "../hooks/pages/kafka/useKafka";
import { useKafkaTopic } from "../hooks/pages/kafka/useKafkaTopic";
import { KafkaPage } from "../components/pages/kafka/KafkaPage";

// What the page sends is what the sealed store reads: camelCase keys — a
// `read_only` saved as false on a production cluster is the failure worth a
// test — no login at all when the login is off, and an empty password when the
// saved one is not shown, which the store keeps.

type Call = { command: string; args: Record<string, unknown> };

const connections = [
  {
    id: "c1",
    name: "prod",
    brokers: "broker-1:9092",
    tls: true,
    caFile: "/etc/kafka/ca.pem",
    login: { mechanism: "scramSha512", username: "reports" },
    hasPassword: true,
    readOnly: false,
    agent: false,
  },
  {
    id: "c2",
    name: "reports",
    brokers: "broker-2:9092",
    tls: false,
    caFile: null,
    login: null,
    hasPassword: false,
    readOnly: true,
    agent: false,
  },
];

const topic = { name: "orders", internal: false, partitions: [{ partition: 0, leader: 1, replicas: [1], inSync: [1], earliest: 0, latest: 3 }] };

let calls: Call[] = [];
/** A store that will not open, and a cluster that will not answer. */
let refuseList = false;
let refuseTopics = false;
const favorites = new Map<string, string[]>();
let refuseSave = false;
const liveChannels: { onmessage: ((batch: unknown) => void) | null }[] = [];
let refuseProduce = false;
let emptyMessages = false;
let producePartition = 0;
/** Answers held back, so two reads can come home out of order. */
let holdMessages = false;
const held: ((answer: unknown) => void)[] = [];
/** `kafka_live_start` held back, so the channel can speak first. */
let holdLiveStart = false;
const heldLive: ((id: string) => void)[] = [];

/** The window's listeners on `kafka:changed`, as the page subscribes to them. */
const kafkaListeners = new Set<(event: { payload: unknown }) => void>();
mock.module("@tauri-apps/api/event", () => ({
  listen: (_name: string, listener: (event: { payload: unknown }) => void) => {
    kafkaListeners.add(listener);
    return Promise.resolve(() => kafkaListeners.delete(listener));
  },
}));
// The page listens to the backend's signal: a test window has one.
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

mock.module("@tauri-apps/api/core", () => ({
  /** The wrapper hands a channel to the command; the test pushes a tick into it. */
  Channel: class {
    onmessage: ((batch: unknown) => void) | null = null;
    constructor() {
      liveChannels.push(this);
    }
  },
  invoke: (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    switch (command) {
      case "kafka_connections":
        return refuseList ? Promise.reject("could not read kafka_connections.enc") : Promise.resolve(connections);
      case "kafka_connection_save":
        return refuseSave ? Promise.reject("kafka_connections.enc could not be sealed") : Promise.resolve(connections);
      case "kafka_live_start":
        return holdLiveStart ? new Promise<string>((resolve) => heldLive.push(resolve)) : Promise.resolve("live-1");
      case "kafka_live_stop":
        return Promise.resolve(null);
      case "kafka_connection_delete":
        return Promise.resolve([]);
      case "kafka_set_favorite":
        favorites.set(String(args.connection), args.favorite ? [String(args.topic)] : []);
        return Promise.resolve(null);
      case "kafka_topics":
        return refuseTopics ? Promise.reject("the topics: no answer in 15s") : Promise.resolve({ topics: [topic], total: 240, favorites: favorites.get(String(args.connection)) ?? [] });
      case "kafka_produce":
        if (refuseProduce) return Promise.reject("the send: Topic orders not found");
        return Promise.resolve({ partition: producePartition, offset: 812 });
      case "kafka_messages":
        if (holdMessages) return new Promise((resolve) => held.push(resolve));
        if (emptyMessages) return Promise.resolve([]);
        return Promise.resolve([
          {
            partition: 0,
            offset: 2,
            timestamp: 1_700_000_000_000,
            key: { kind: "text", text: "A-3", truncated: false },
            value: { kind: "protobuf", text: '1: "PAY-1"\n5: 30', truncated: false },
            size: 21,
            headers: [{ name: "source", value: "api" }],
          },
          {
            partition: 0,
            offset: 3,
            timestamp: 1_700_000_001_000,
            key: null,
            value: { kind: "text", text: "cut", truncated: true },
            size: 70_000,
            headers: [],
          },
        ]);
      default:
        return Promise.resolve(null);
    }
  },
  transformCallback: (callback: unknown) => callback,
}));

afterEach(() => {
  calls = [];
  favorites.clear();
  refuseList = false;
  refuseTopics = false;
  refuseSave = false;
  refuseProduce = false;
  emptyMessages = false;
  producePartition = 0;
  liveChannels.length = 0;
  holdMessages = false;
  held.length = 0;
  holdLiveStart = false;
  heldLive.length = 0;
  kafkaListeners.clear();
});

const sent = (command: string) => calls.filter((call) => call.command === command);

/** The count's menu, and the window picked in it — a count or live. */
const pickWindow = async (choice: string) => {
  fireEvent.click(await screen.findByRole("button", { name: /^(Last \d+|Live)$/ }));
  fireEvent.click(screen.getByRole("option", { name: choice }));
};

/** The bar's connection menu opened, and the row in it that starts a new one. */
const newConnection = () => {
  fireEvent.click(screen.getByRole("button", { name: "prod" }));
  fireEvent.click(screen.getByRole("button", { name: "New connection" }));
};

describe("the Kafka page", () => {
  test("lists the saved connections and the topics of the open one", async () => {
    render(<KafkaPage />);
    // The connection's name is in the bar; the body has no heading of its own.
    expect(await screen.findByRole("button", { name: "prod" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "prod" })).toBeNull();
    expect(await screen.findByText("orders")).toBeTruthy();
    expect(sent("kafka_topics")[0].args).toMatchObject({ connection: "c1", name: null, page: 0 });
  });

  test("a favorite on a later page returns to page one and survives reopening", async () => {
    const page = render(<KafkaPage />);
    await screen.findByText("orders");
    fireEvent.click(screen.getByRole("button", { name: "Next ›" }));
    await screen.findByText(/240 topics — 101–101 shown/);
    fireEvent.click(screen.getByRole("button", { name: "Add orders to favorites" }));
    await screen.findByText(/240 topics — 1–1 shown/);
    expect(sent("kafka_set_favorite")[0].args).toEqual({ connection: "c1", topic: "orders", favorite: true });
    expect(sent("kafka_messages")).toHaveLength(0);
    page.unmount();

    render(<KafkaPage />);
    const star = await screen.findByRole("button", { name: "Remove orders from favorites" });
    expect(star.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(star);
    await screen.findByRole("button", { name: "Add orders to favorites" });
    expect(sent("kafka_set_favorite")[1].args.favorite).toBe(false);
  });

  test("a new connection is saved with the window's own key names", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");

    newConnection();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " stage " } });
    fireEvent.change(screen.getByLabelText("Brokers"), { target: { value: " stage-1:9092 " } });
    fireEvent.click(screen.getByLabelText("Read-only"));
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(sent("kafka_connection_save")).toHaveLength(1));
    const connection = sent("kafka_connection_save")[0].args.connection as Record<string, unknown>;
    expect(connection.name).toBe("stage");
    expect(connection.brokers).toBe("stage-1:9092");
    expect(connection.readOnly).toBe(true);
    expect(connection.tls).toBe(false);
    expect(connection.caFile).toBeNull();
    expect(connection.sasl).toBeNull();
    expect(connection.id).toEqual(expect.any(String));
  });

  test("a store that will not open says so, rather than reading as no connections", async () => {
    refuseList = true;
    render(<KafkaPage />);
    const shown = await screen.findByRole("alert");
    expect(shown.textContent).toContain("could not read");
  });

  test("a save that is refused keeps the dialog and what was typed in it", async () => {
    refuseSave = true;
    render(<KafkaPage />);
    await screen.findByText("orders");

    newConnection();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "stage" } });
    fireEvent.change(screen.getByLabelText("Brokers"), { target: { value: "stage-1:9092" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("stage");
    expect((screen.getByLabelText("Brokers") as HTMLInputElement).value).toBe("stage-1:9092");
  });

  test("a connection without a name or brokers cannot be saved", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");

    newConnection();
    const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "stage" } });
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Brokers"), { target: { value: "stage-1:9092" } });
    expect(save().disabled).toBe(false);
  });

  test("a topic's messages show their values in the list, and a row opens its record in a sheet", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");
    fireEvent.click(screen.getByText("orders"));

    const offset = await screen.findByLabelText("Message 0/2");
    const row = offset.closest("tr") as HTMLElement;
    // The value stands in the row itself, one line of it — no click needed to know what a record holds.
    expect(within(row).getByText('1: "PAY-1" 5: 30')).toBeTruthy();
    expect(within(screen.getByLabelText("Message 0/3").closest("tr") as HTMLElement).getByText("cut")).toBeTruthy();
    // The time stands in its cell short and in one piece, the whole of it in
    // the title; the offset is the row's own name, not a link elsewhere.
    const time = row.lastElementChild as HTMLElement;
    expect(time.className).toContain("kafka-time");
    expect(time.textContent).toBeTruthy();
    expect(time.textContent).not.toContain("\n");
    expect(time.getAttribute("title")).toContain("2023");
    expect(offset.className).toContain("kafka-offset-cell");
    expect(sent("kafka_topic")).toHaveLength(0);
    expect(sent("kafka_messages")[0].args.spec).toEqual({ topic: "orders", partitions: [], from: null, count: 50 });
    expect(screen.queryByRole("complementary")).toBeNull();

    // A click on the row opens the record in the side sheet, as a recording
    // opens in the Meetings feature — not under the row, not as a dialog.
    fireEvent.click(offset);
    const sheet = await screen.findByRole("complementary", { name: "Message 0/2" });
    expect(sheet.textContent).toContain('1: "PAY-1"');
    expect(sheet.textContent).toContain("5: 30");
    expect(within(sheet).getByText(/PAY-1/).tagName).toBe("PRE");
    expect(within(sheet).getByText("protobuf")).toBeTruthy();
    // The record's whole text is one click away.
    expect(within(sheet).getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(within(sheet).getByText("A-3")).toBeTruthy();
    expect(within(sheet).getByText("source")).toBeTruthy();
    // Laid out for the sheet: every fact stands under its own name — the kind
    // of the value, the time, the key, the header — and the value is the
    // record's own block under its own label.
    expect(sheet.querySelector(".kafka-record .kafka-record-value")?.tagName).toBe("PRE");
    expect(within(sheet).getByText("Value")).toBeTruthy();
    const facts = sheet.querySelectorAll(".kafka-record-facts .kafka-record-fact");
    expect(Array.from(facts, (fact) => fact.querySelector("dt")?.textContent)).toEqual(["Value kind", "Time", "Key", "source"]);
    expect(offset.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".kafka-message-detail")).toBeNull();

    // The sheet's own close button closes it...
    fireEvent.click(within(sheet).getByRole("button", { name: "Close panel" }));
    expect(screen.queryByRole("complementary")).toBeNull();

    // ...and so does the same row clicked again.
    fireEvent.click(offset);
    expect(await screen.findByRole("complementary", { name: "Message 0/2" })).toBeTruthy();
    fireEvent.click(offset);
    expect(screen.queryByRole("complementary")).toBeNull();

    // ...and the next row opens its own record: no key and no headers still
    // say so, under their own names.
    fireEvent.click(screen.getByLabelText("Message 0/3"));
    const bare = await screen.findByRole("complementary", { name: "Message 0/3" });
    expect(bare.textContent).toContain("the whole value is not sent");
    expect(Array.from(bare.querySelectorAll(".kafka-record-fact"), (fact) => fact.querySelector("dt")?.textContent)).toEqual(["Value kind", "Time", "Key"]);
    expect(bare.querySelector(".kafka-record-fact:nth-child(3) dd")?.textContent).toBe("—");
  });

  test("how many to read is a menu, and the count chosen is the one asked for", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await screen.findByLabelText("Message 0/2");

    fireEvent.click(screen.getByRole("button", { name: "Last 50" }));
    fireEvent.click(await screen.findByRole("option", { name: "Last 100" }));

    await waitFor(() => expect(sent("kafka_messages").at(-1)?.args.spec).toMatchObject({ count: 100, partitions: [] }));
    // The trigger wears the choice it made, and the menu marks it.
    expect(screen.getByRole("button", { name: "Last 100" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Last 100" }));
    expect(screen.getByRole("option", { name: "Last 100" }).getAttribute("aria-selected")).toBe("true");
    // The counts the menu offers are these two, and live beside them.
    expect(screen.queryByRole("option", { name: "Last 20" })).toBeNull();
  });

  test("Read asks the broker for the window again", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await screen.findByLabelText("Message 0/2");
    const before = sent("kafka_messages").length;

    fireEvent.click(screen.getByRole("button", { name: "Read" }));
    await waitFor(() => expect(sent("kafka_messages")).toHaveLength(before + 1));
    expect(sent("kafka_messages").at(-1)?.args.spec).toEqual({ topic: "orders", partitions: [], from: null, count: 50 });
  });

  test("a read asked for last does not lose to one asked for before it", async () => {
    // Two reads in flight at once is the hook's rule, and the page's buttons
    // wait for the first: the hook is asked directly.
    holdMessages = true;
    const topic = { name: "orders", partitions: [{ partition: 0 }] } as never;
    const { result } = renderHook(() => useKafkaTopic({ connection: "c1", topic }));
    await waitFor(() => expect(held).toHaveLength(1));

    const page = (offset: number) => [{ partition: 0, offset, timestamp: 1, key: null, value: { kind: "text", text: `v${offset}`, truncated: false }, size: 2, headers: [] }];
    act(() => {
      void result.current.reload();
    });
    await waitFor(() => expect(held).toHaveLength(2));

    await act(async () => held[1](page(2)));
    expect(result.current.page[0].offset).toBe(2);
    // The older answer arrives last and must not replace it.
    await act(async () => held[0](page(1)));
    expect(result.current.page[0].offset).toBe(2);
  });

  test("the topics turn a page at a time, and the buttons say where they are", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");
    expect(screen.getByText(/240 topics — 1–1 shown/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "‹ Previous" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Next ›" }));
    await waitFor(() => expect(sent("kafka_topics").some((call) => call.args.page === 1)).toBe(true));

    // Another search is another list: its first page, not the one it was on.
    fireEvent.change(screen.getByLabelText("Find a topic"), { target: { value: "ord" } });
    await waitFor(() => expect(sent("kafka_topics").some((call) => call.args.page === 0 && call.args.name === "ord")).toBe(true));
  });

  test("the refresh button asks the broker again, not the kept shape", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");
    expect(sent("kafka_topics")[0].args.refresh).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Read the topics again" }));
    await waitFor(() => expect(sent("kafka_topics").some((call) => call.args.refresh === true)).toBe(true));
  });

  test("a message is sent from the page as the window's own keys, and it says where it landed", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));

    fireEvent.click(await screen.findByRole("button", { name: /Send…/ }));
    fireEvent.change(screen.getByLabelText("Partition"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Key"), { target: { value: "K-1" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Add header" }));
    fireEvent.change(screen.getByLabelText("Header 1 name"), { target: { value: "source" } });
    fireEvent.change(screen.getByLabelText("Header 1 value"), { target: { value: "page" } });
    // A row left with no name is not a header, and is not sent.
    fireEvent.click(screen.getByRole("button", { name: "Add header" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(sent("kafka_produce")).toHaveLength(1));
    expect(sent("kafka_produce")[0].args).toEqual({
      connection: "c1",
      spec: { topic: "orders", partition: 0, key: "K-1", headers: [["source", "page"]], value: "hello" },
    });
    expect(await screen.findByText(/Sent to partition 0 at offset 812/)).toBeTruthy();
    // The sheet is done, and the window it wrote into was read again.
    expect(screen.queryByLabelText("Value")).toBeNull();
    await waitFor(() => expect(sent("kafka_messages").length).toBeGreaterThan(1));
  });

  test("an empty value is a record, and a refused send keeps the sheet with the broker's words", async () => {
    refuseProduce = true;
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));

    fireEvent.click(await screen.findByRole("button", { name: /Send…/ }));
    // The form opens in a side sheet of its own, named with the topic it sends to.
    const sheet = await screen.findByRole("complementary", { name: "Send to orders" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Send" }));

    expect(await within(sheet).findByText(/Topic orders not found/)).toBeTruthy();
    expect(sent("kafka_produce")[0].args.spec).toEqual({ topic: "orders", partition: null, key: null, headers: [], value: "" });
    expect((within(sheet).getByLabelText("Value") as HTMLTextAreaElement).value).toBe("", "the sheet is still there");
  });

  test("a read-only connection offers no send", async () => {
    render(<KafkaPage />);
    // The connection is chosen from the bar: the trigger says whose brokers it is.
    // The heading carries the same title, so the bar's trigger is the button.
    const trigger = (await screen.findAllByTitle("broker-1:9092")).find((element) => element.tagName === "BUTTON");
    fireEvent.click(trigger as HTMLButtonElement);
    fireEvent.click(await screen.findByText("reports"));
    fireEvent.click(await screen.findByText("orders"));

    const send = (await screen.findByRole("button", { name: /Send…/ })) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    // Said where it is read, not only in a tooltip a disabled button never shows.
    expect(screen.getByText(/This connection is read-only/)).toBeTruthy();
  });

  test("a partition that is not a whole number never reaches the broker", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));

    fireEvent.click(await screen.findByRole("button", { name: /Send…/ }));
    fireEvent.change(screen.getByLabelText("Partition"), { target: { value: "-2" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "v" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText(/a partition is a whole number/)).toBeTruthy();
    expect(sent("kafka_produce")).toHaveLength(0);
  });

  /// The window stays in the development build too: `main.tsx` renders under
  /// `StrictMode`, which mounts, cleans up and mounts again — the "the tab is
  /// gone" flag must not survive that and stop the read it just started.
  test("live mode starts under StrictMode", async () => {
    const { unmount } = render(
      <StrictMode>
        <KafkaPage />
      </StrictMode>,
    );
    fireEvent.click(await screen.findByText("orders"));
    await pickWindow("Live");

    await waitFor(() => expect(sent("kafka_live_start")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Live" })).toBeTruthy();
    expect(sent("kafka_live_stop")).toHaveLength(0);
    // The wrapper goes here, so its read ends in this test: the unmount would
    // otherwise land in the next one's calls.
    unmount();
  });

  test("live mode empties the list, follows the topic, and a count leaves it", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await screen.findByLabelText("Message 0/2");
    const before = sent("kafka_messages").length;

    // Live is the menu's own choice, beside the counts.
    await pickWindow("Live");
    await waitFor(() => expect(sent("kafka_live_start")).toHaveLength(1));
    expect(sent("kafka_live_start")[0].args).toMatchObject({ connection: "c1", topic: "orders" });
    // The window empties: what came before the mode is not what it shows, and
    // the empty screen says the mode is waiting for what arrives.
    expect(screen.queryByLabelText("Message 0/2")).toBeNull();
    expect(screen.getByText("Live mode is on, and nothing has arrived yet. As soon as the topic gets a message, it will show up here.")).toBeTruthy();
    // The menu wears the mode, and the read beside the name waits for it to end.
    expect(screen.getByRole("button", { name: "Live" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Read" }) as HTMLButtonElement).disabled).toBe(true);

    // What arrives while the mode is on is what the list holds.
    act(() =>
      liveChannels[0].onmessage?.({
        more: 0,
        failed: null,
        messages: [{ partition: 0, offset: 40, timestamp: 1, key: null, value: { kind: "text", text: "live", truncated: false }, size: 4, headers: [] }],
      }),
    );
    expect(await screen.findByLabelText("Message 0/40")).toBeTruthy();
    expect(screen.queryByLabelText("Message 0/2")).toBeNull();

    // A count picked leaves the mode and reads that window again.
    await pickWindow("Last 50");
    await waitFor(() => expect(sent("kafka_live_stop")).toHaveLength(1));
    expect(sent("kafka_live_stop")[0].args.id).toBe("live-1");
    await waitFor(() => expect(sent("kafka_messages").length).toBeGreaterThan(before));
    expect(sent("kafka_messages").at(-1)?.args.spec).toMatchObject({ count: 50, partitions: [] });
    // The live record goes with its window.
    expect(await screen.findByLabelText("Message 0/2")).toBeTruthy();
    expect(screen.queryByLabelText("Message 0/40")).toBeNull();
  });

  test("deleting another connection leaves the open topic open", async () => {
    const { result } = renderHook(() => useKafka());
    await waitFor(() => expect(result.current.selected).toBe("c1"));
    act(() => result.current.openTopic(topic));
    expect(result.current.detail?.name).toBe("orders");
    await act(() => result.current.remove("c2"));
    expect(result.current.selected).toBe("c1");
    expect(result.current.detail?.name).toBe("orders");
  });

  test("a tick lands in the table, and a read that ends says why and lets go", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await pickWindow("Live");
    await waitFor(() => expect(liveChannels).toHaveLength(1));

    const tick = {
      more: 3,
      failed: null,
      messages: [{ partition: 0, offset: 40, timestamp: 1, key: null, value: { kind: "text", text: "live", truncated: false }, size: 4, headers: [] }],
    };
    act(() => liveChannels[0].onmessage?.(tick));
    expect(await screen.findByLabelText("Message 0/40")).toBeTruthy();
    expect(screen.getByText(/3 more arrived/)).toBeTruthy();

    act(() => liveChannels[0].onmessage?.({ messages: [], more: 0, failed: "the live read: broker went quiet" }));
    expect(await screen.findByText(/broker went quiet/)).toBeTruthy();
    // The mode ends with the read: the menu wears the count again.
    await waitFor(() => expect(screen.getByRole("button", { name: "Last 50" })).toBeTruthy());
  });

  test("a tick that dropped records past the cap says how many, and the count adds up", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await pickWindow("Live");
    await waitFor(() => expect(liveChannels).toHaveLength(1));
    const msg = (offset: number) => ({ partition: 0, offset, timestamp: 1, key: null, value: { kind: "text", text: "live", truncated: false }, size: 4, headers: [] });
    act(() => liveChannels[0].onmessage?.({ more: 0, missed: 500, failed: null, messages: [msg(40)] }));
    expect(await screen.findByText(/500 records were dropped/)).toBeTruthy();
    act(() => liveChannels[0].onmessage?.({ more: 0, missed: 200, failed: null, messages: [msg(41)] }));
    expect(await screen.findByText(/700 records were dropped/)).toBeTruthy();
  });

  test("one dropped record is said in the singular", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await pickWindow("Live");
    await waitFor(() => expect(liveChannels).toHaveLength(1));
    act(() => liveChannels[0].onmessage?.({ more: 0, missed: 1, failed: null, messages: [] }));
    expect(await screen.findByText(/1 record was dropped/)).toBeTruthy();
  });

  /// The model sent a record from a turn: the backend says so on `kafka:changed`,
  /// and the page reads its topics and the open topic's messages again — a
  /// signal to re-read, not the state.
  test("a record the model sent makes the page read its topics again", async () => {
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await screen.findByLabelText("Message 0/2");
    await waitFor(() => expect(kafkaListeners.size).toBe(1));
    const before = sent("kafka_topics").length;
    act(() => {
      for (const listener of kafkaListeners) listener({ payload: { connection: "c1" } });
    });
    await waitFor(() => expect(sent("kafka_topics").length).toBeGreaterThan(before));

    // A live window holds what arrived while the mode is on: the record comes
    // to it on the live channel, and history does not replace the window.
    await pickWindow("Live");
    await waitFor(() => expect(sent("kafka_live_start")).toHaveLength(1));
    const liveMessages = sent("kafka_messages").length;
    act(() => {
      for (const listener of kafkaListeners) listener({ payload: { connection: "c1" } });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(sent("kafka_messages").length).toBe(liveMessages, "the live window was not replaced by history");

    // A record in another connection's cluster is not this page's to re-read.
    const afterTopics = sent("kafka_topics").length;
    const afterMessages = sent("kafka_messages").length;
    act(() => {
      for (const listener of kafkaListeners) listener({ payload: { connection: "c2" } });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(sent("kafka_topics").length).toBe(afterTopics);
    expect(sent("kafka_messages").length).toBe(afterMessages);
  });

  test("the refresh asks the broker once, and the next read keeps the cache", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");

    fireEvent.click(screen.getByRole("button", { name: "Read the topics again" }));
    await waitFor(() => expect(sent("kafka_topics").some((call) => call.args.refresh === true)).toBe(true));

    fireEvent.change(screen.getByLabelText("Find a topic"), { target: { value: "or" } });
    await waitFor(() => expect(sent("kafka_topics").some((call) => call.args.name === "or" && call.args.refresh === false)).toBe(true));
  });

  test("saving an edited connection asks the cluster again", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");
    const before = sent("kafka_topics").length;

    fireEvent.click(screen.getByTitle("Change this connection"));
    fireEvent.change(screen.getByLabelText("Brokers"), { target: { value: "broker-9:9092" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // Other brokers are another cluster: the list on screen is not its.
    await waitFor(() => expect(sent("kafka_topics").length).toBeGreaterThan(before));
  });

  test("a live read refused before its start answered leaves the chip off", async () => {
    holdLiveStart = true;
    render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await pickWindow("Live");
    await waitFor(() => expect(liveChannels).toHaveLength(1));
    // A closed port refuses at once: the channel speaks before invoke answers.
    act(() => liveChannels[0].onmessage?.({ messages: [], more: 0, failed: "the live read: broker went quiet" }));
    expect(await screen.findByText(/broker went quiet/)).toBeTruthy();
    act(() => heldLive.shift()?.("live-1"));
    // The start comes home over a read that is over: the chip stays off, and
    // the handle it handed back is stopped rather than kept.
    await waitFor(() => expect(sent("kafka_live_stop")).toHaveLength(1));
    expect(sent("kafka_live_stop")[0].args.id).toBe("live-1");
    await waitFor(() => expect(screen.getByRole("button", { name: "Last 50" })).toBeTruthy());
  });

  test("leaving the topic ends its live read", async () => {
    const { unmount } = render(<KafkaPage />);
    fireEvent.click(await screen.findByText("orders"));
    await pickWindow("Live");
    await waitFor(() => expect(sent("kafka_live_start")).toHaveLength(1));

    unmount();
    await waitFor(() => expect(sent("kafka_live_stop")).toHaveLength(1));
    expect(sent("kafka_live_stop")[0].args.id).toBe("live-1");
  });

  test("a long live read keeps the newest, not the first", async () => {
    // The rule is the hook's, so the hook is asked: drawing the window's rows
    // to find out what it kept is what made this test crawl.
    const topic = { name: "orders", partitions: [{ partition: 0 }], replicas: 1, isr: 1 } as never;
    const { result } = renderHook(() => useKafkaTopic({ connection: "c1", topic }));
    await waitFor(() => expect(sent("kafka_messages")).toHaveLength(1));

    act(() => {
      void result.current.live();
    });
    await waitFor(() => expect(liveChannels).toHaveLength(1));

    // Two ticks of three hundred: more than the window keeps.
    for (const base of [0, 300]) {
      act(() =>
        liveChannels[0].onmessage?.({
          more: 0,
          failed: null,
          messages: Array.from({ length: 300 }, (_, at) => ({
            partition: 0,
            offset: base + at,
            timestamp: 1,
            key: null,
            value: { kind: "text", text: `t${base + at}`, truncated: false },
            size: 4,
            headers: [],
          })),
        }),
      );
    }

    const kept = result.current.page ?? [];
    // Fifty of the newest, and not one of the first to leave.
    expect(kept).toHaveLength(50);
    expect(kept[0].offset).toBe(550);
    expect(kept.some((message) => message.offset === 0)).toBe(false);
    expect(kept[kept.length - 1].offset).toBe(599);
  });

  test("a connection's own row in the bar's menu edits that connection", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");

    fireEvent.click(screen.getByRole("button", { name: "prod" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit reports" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("reports");
    expect((screen.getByLabelText("Brokers") as HTMLInputElement).value).toBe("broker-2:9092");
  });

  test("a broker that answers nothing is an error, not an empty cluster", async () => {
    refuseTopics = true;
    render(<KafkaPage />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("This cluster has no topics.")).toBeNull());
  });

  test("a TLS connection switched off sends no CA, even one still typed", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");

    fireEvent.click(screen.getByTitle("Change this connection"));
    fireEvent.click(screen.getByLabelText("TLS"));
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(sent("kafka_connection_save")).toHaveLength(1));
    const connection = sent("kafka_connection_save")[0].args.connection as Record<string, unknown>;
    expect(connection.tls).toBe(false);
    expect(connection.caFile).toBeNull();
  });

  test("an edit sends the saved login with an empty password, and a TLS connection without CA as null", async () => {
    render(<KafkaPage />);
    await screen.findByText("orders");

    fireEvent.click(screen.getByTitle("Change this connection"));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("prod");
    fireEvent.change(screen.getByLabelText("CA file"), { target: { value: "  " } });
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(sent("kafka_connection_save")).toHaveLength(1));
    const connection = sent("kafka_connection_save")[0].args.connection as Record<string, unknown>;
    expect(connection.readOnly).toBe(false);
    expect(connection.caFile).toBeNull();
    expect(connection.sasl).toEqual({ mechanism: "scramSha512", username: "reports", password: "" });
  });
});
