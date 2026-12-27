import type { SVGProps } from "react";

export function CpuIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="5" y="5" width="14" height="14" rx="4"/>
      <rect x="9" y="9" width="6" height="6" rx="2"/>
      <path d="M10 3V5"/>
      <path d="M10 19V21"/>
      <path d="M3 10H5"/>
      <path d="M19 10H21"/>
      <path d="M14 3V5"/>
      <path d="M14 19V21"/>
      <path d="M3 14H5"/>
      <path d="M19 14H21"/>
    </svg>
  );
}
