import { BrandDeepseekIcon } from "../../icons/lunicons";

/** DeepSeek's whale — LunIcons' brand mark (see NOTICE.md), in the text colour
    for what is DeepSeek's own (its balance, its search); sized as the other
    icons are. */
export function DeepSeekIcon({ size = 24 }: { size?: number }) {
  return <BrandDeepseekIcon width={size} height={size} aria-hidden="true" />;
}