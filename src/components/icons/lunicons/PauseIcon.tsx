import type { SVGProps } from "react";

export function PauseIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="6" y="4" width="4" height="16" rx="2"/>
      <rect x="14" y="4" width="4" height="16" rx="2"/>
    </svg>
  );
}
