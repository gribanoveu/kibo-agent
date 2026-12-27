import type { SVGProps } from "react";

export function ScrollIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="5" y="3" width="13" height="2" rx="1"/>
      <rect x="6" y="19" width="13" height="2" rx="1"/>
      <circle cx="5" cy="5" r="2"/>
      <circle cx="19" cy="19" r="2"/>
      <path d="M7 5V19"/>
      <path d="M17 5V19"/>
      <path d="M11 9H13"/>
      <path d="M11 13H13"/>
    </svg>
  );
}
