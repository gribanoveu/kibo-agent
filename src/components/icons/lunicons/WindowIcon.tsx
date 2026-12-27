import type { SVGProps } from "react";

export function WindowIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="4" width="18" height="16" rx="3"/>
      <path d="M3 10H21"/>
      <path d="M7 7h0"/>
      <path d="M11 7h0"/>
    </svg>
  );
}
