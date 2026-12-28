import type { SVGProps } from "react";

export function BranchIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="7" cy="5" r="2"/>
      <circle cx="7" cy="19" r="2"/>
      <circle cx="17" cy="7" r="2"/>
      <path d="M7 7V17"/>
      <path d="M17 9a4 4 0 0 1-4 4h-2a4 4 0 0 0-4 4"/>
    </svg>
  );
}
