import type { SVGProps } from "react";

export function BranchForkIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="6" cy="5" r="2"/>
      <circle cx="18" cy="5" r="2"/>
      <circle cx="12" cy="19" r="2"/>
      <path d="M6 7v1a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7"/>
      <path d="M12 11V17"/>
    </svg>
  );
}
