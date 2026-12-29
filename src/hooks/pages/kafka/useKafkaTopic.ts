import { useCallback, useEffect, useRef, useState } from "react";
import { kafkaLiveStart, kafkaLiveStop, kafkaMessages, kafkaProduce, type LiveBatch, type MessageView, type ProduceSpec, type TopicView } from "../../../lib/pages/kafka/kafka";
import { errorText, t } from "../../../lib/ui/i18n";

/** How many messages one answer carries, as the menu offers them. */
export const COUNTS = [50, 100];
/** `MAX_READ_PARTITIONS` in `domain::kafka`: what one live read follows. */
export const LIVE_PARTITIONS = 20;
/** The window keeps this many messages of a live read; a tick appends to it. */
const KEPT = 50;

/**
 * One topic's messages as the application sees them: the last how many of
 * every partition, the answer on screen, the live read of it, and the one
 * record sent into it. One answer spans the first [`LIVE_PARTITIONS`]
 * partitions, which the page says when a topic has more. The component below
 * draws what this says and calls nothing of its own.
 */
export function useKafkaTopic({ connection, topic }: { connection: string; topic: TopicView }) {
  const [count, setCountState] = useState(50);
  const [page, setPage] = useState<MessageView[] | null>(null);
  const [opened, setOpened] = useState<MessageView | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [living, setLiving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [waiting, setWaiting] = useState(0);
  /** Records the read dropped past its cap since the mode came on. */
  const [missed, setMissed] = useState(0);
  const liveId = useRef<string | null>(null);
  const gone = useRef(false);

  // Which read the answer belongs to: a chip clicked while a read is in flight
  // asks a new question, and the older answer must not become the page.
  const asking = useRef(0);
  const read = useCallback(
    async (howMany: number) => {
      const mine = ++asking.current;
      setReading(true);
      setError(null);
      // The old window goes with the old question: a refused read must not leave
      // the last one's rows under its error.
      setPage(null);
      setOpened(null);
      try {
        const answer = await kafkaMessages(connection, { topic: topic.name, partitions: [], from: null, count: howMany });
        if (mine === asking.current) setPage(answer);
      } catch (failure) {
        if (mine === asking.current) setError(errorText(failure));
      } finally {
        if (mine === asking.current) setReading(false);
      }
    },
    [connection, topic.name],
  );

  useEffect(() => {
    // Another window is another answer: what the last send said was about the
    // one being replaced.
    setSent(null);
    void read(count);
    // A count chosen is a new question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, topic.name, count]);

  // A live read ends with the tab: nothing is left looking at a cluster the
  // window no longer shows. The flag is set here and consulted once, when a
  // start comes home; `live` clears it before asking, so a flag left over
  // from an earlier mount — `StrictMode` mounts, cleans up and mounts again,
  // and a hot update re-renders without mounting at all — cannot answer
  // "the tab went" over a tab that is right here.
  useEffect(
    () => () => {
      gone.current = true;
      if (liveId.current) void kafkaLiveStop(liveId.current);
    },
    [],
  );

  /** Ends the live read, if one runs: its window goes with it. */
  const stopLive = useCallback(async () => {
    const id = liveId.current;
    liveId.current = null;
    setLiving(false);
    setWaiting(0);
    setMissed(0);
    if (id) await kafkaLiveStop(id);
  }, []);

  /**
   * Live mode, as Kafka UI has it: the window empties, and what arrives while
   * the mode is on is all it shows. It reads until the topic is closed or the
   * app goes — nothing here ends it on its own.
   */
  const live = async () => {
    if (living || starting) return;
    // This mount is here and asking: what an earlier cleanup said is not about it.
    gone.current = false;
    setSent(null);
    setError(null);
    setOpened(null);
    setWaiting(0);
    setMissed(0);
    setPage([]);
    setStarting(true);
    // A refusal can reach the channel before the start answers — a closed port
    // answers at once: the mode must not come up over a read that is over.
    let endedEarly = false;
    try {
      const id = await kafkaLiveStart(connection, topic.name, (batch: LiveBatch) => {
        // The read says its own end, on the channel it has been reporting to.
        if (batch.failed) {
          endedEarly = true;
          liveId.current = null;
          setLiving(false);
          setError(batch.failed);
          return;
        }
        // A tick appends to what has arrived since the mode is on: the window
        // keeps the last 50, and says how much is still on its way.
        setWaiting(batch.more);
        if (batch.missed > 0) setMissed((was) => was + batch.missed);
        setPage((current) => [...(current ?? []), ...batch.messages].slice(-KEPT));
      });
      if (gone.current || endedEarly) {
        // The tab went, or the read ended, while the start was in flight:
        // nothing may be left reading a cluster this window no longer shows.
        void kafkaLiveStop(id);
        return;
      }
      liveId.current = id;
      setLiving(true);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setStarting(false);
    }
  };

  /** Sends one record, and answers what the form should say instead of a fault. */
  const send = async (spec: ProduceSpec): Promise<string | null> => {
    try {
      const written = await kafkaProduce(connection, spec);
      setWriting(false);
      // A record goes where it went, and the window holds every partition's
      // rows, so it is there.
      setSent(t("ui.kafka.sent", written));
      // A live read shows the record when it lands; a read here would replace
      // what it has gathered.
      if (!liveId.current) void read(count);
      return null;
    } catch (failure) {
      return errorText(failure);
    }
  };

  return {
    count,
    /** Picking how many leaves the live mode; the same count is read again. */
    setCount: (howMany: number) => {
      if (!living) {
        setCountState(howMany);
        return;
      }
      void stopLive();
      setSent(null);
      if (howMany === count) void read(howMany);
      else setCountState(howMany);
    },
    /** The last N again: the messages that arrived since the window was read. */
    reload: () => {
      setSent(null);
      return read(count);
    },
    page,
    opened,
    open: (message: MessageView | null) => setOpened(message),
    reading,
    error,
    writing,
    openSend: () => setWriting(true),
    closeSend: () => setWriting(false),
    sent,
    living,
    starting,
    waiting,
    missed,
    /** The mode itself: the window empties, and what arrives is what it shows. */
    live,
    send,
  };
}
