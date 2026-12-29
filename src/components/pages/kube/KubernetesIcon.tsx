import { BrandKubernetesIcon } from "../../icons/lunicons";

/** Kubernetes' helm — LunIcons' brand mark (see NOTICE.md), in the text colour
    for the Kubernetes feature and its page; sized as the other icons are.
    The mark itself belongs to CNCF. */
export function KubernetesIcon({ size = 24 }: { size?: number }) {
  return <BrandKubernetesIcon width={size} height={size} aria-hidden="true" />;
}