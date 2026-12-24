import { useEffect, useState } from "react";
import type { PageDef, PageId } from "../../components/pages";

/** A page as the registry lists it: its id is one of `PageId`, not any string. */
type ShownPage = PageDef & { id: PageId };

// Display order stays fixed. The trail records visits since the last chat,
// so closing a tool returns to the tool or chat it was opened from.
export function usePages(ide: boolean, pages: readonly ShownPage[]) {
  const [opened, setOpened] = useState<PageId[]>([]);
  const [trail, setTrail] = useState<PageId[]>([]);
  const [pageItem, setPageItem] = useState<string>();
  const openPages = opened.flatMap((id) => pages.filter((one) => one.id === id));
  const onPage = ide ? null : openPages.find((one) => one.id === trail[trail.length - 1]) ?? null;

  useEffect(() => {
    if (openPages.length === opened.length) return;
    const enabled = (id: PageId) => pages.some((one) => one.id === id);
    setOpened((ids) => ids.filter(enabled));
    setTrail((ids) => ids.filter(enabled));
  }, [pages, opened.length, openPages.length]);

  const openPage = (id: PageId, item?: string) => {
    if (ide || !pages.some((one) => one.id === id)) return;
    setPageItem(item);
    setOpened((ids) => ids.includes(id) ? ids : [...ids, id]);
    setTrail((ids) => [...ids.filter((one) => one !== id), id]);
  };
  const closePage = (id: PageId) => {
    setOpened((ids) => ids.filter((one) => one !== id));
    setTrail((ids) => ids.filter((one) => one !== id));
    if (id === onPage?.id) setPageItem(undefined);
  };
  const leavePage = () => setTrail([]);
  return { onPage, pageItem, openPages, openPage, leavePage, closePage, previousPage: trail[trail.length - 2] };
}
