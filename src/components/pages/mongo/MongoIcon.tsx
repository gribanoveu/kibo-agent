import { BrandMongodbIcon } from "../../icons/lunicons";

/** MongoDB's leaf — LunIcons' brand mark (see NOTICE.md), in the theme's green
    for the MongoDB feature; sized as the other icons are. */
export function MongoIcon({ size = 24 }: { size?: number }) {
  return <BrandMongodbIcon width={size} height={size} style={{ color: "var(--green)" }} aria-hidden="true" />;
}