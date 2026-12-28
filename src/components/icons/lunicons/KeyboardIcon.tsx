import type { SVGProps } from "react";

export function KeyboardIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="5" width="18" height="14" rx="3"/>
      <path d="M7 9H9"/>
      <path d="M13 9h0"/>
      <path d="M17 9h0"/>
      <path d="M7 15h0"/>
      <path d="M11 15H17"/>
    </svg>
  );
}
