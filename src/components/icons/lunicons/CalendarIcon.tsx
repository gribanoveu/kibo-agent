import type { SVGProps } from "react";

export function CalendarIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="5" width="18" height="16" rx="3"/>
      <path d="M8 3V5"/>
      <path d="M16 3V5"/>
      <path d="M3 9H21"/>
      <path d="M8 13h0"/>
      <path d="M12 13h0"/>
      <path d="M16 13h0"/>
      <path d="M8 17h0"/>
      <path d="M12 17h0"/>
    </svg>
  );
}
