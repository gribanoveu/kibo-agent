import type { SVGProps } from "react";

export function TableIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="3" width="18" height="18" rx="4"/>
      <path d="M3 9H21"/>
      <path d="M3 15H21"/>
      <path d="M9 3V21"/>
    </svg>
  );
}
