import type { SVGProps } from "react";

export function ServerIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="4" width="18" height="16" rx="4"/>
      <path d="M3 12H21"/>
      <path d="M7 8h0"/>
      <path d="M7 16h0"/>
      <path d="M11 8H17"/>
      <path d="M11 16H17"/>
    </svg>
  );
}
