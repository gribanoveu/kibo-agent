import type { SVGProps } from "react";

export function LayoutListIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="3" width="7" height="7" rx="2"/>
      <rect x="3" y="14" width="7" height="7" rx="2"/>
      <path d="M14 5H21"/>
      <path d="M14 9H18"/>
      <path d="M14 16H21"/>
      <path d="M14 20H18"/>
    </svg>
  );
}
