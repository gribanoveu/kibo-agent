import type { SVGProps } from "react";

export function ZoomInIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="11" cy="11" r="7"/>
      <path d="M16 16L20 20"/>
      <path d="M11 8V14"/>
      <path d="M8 11H14"/>
    </svg>
  );
}
