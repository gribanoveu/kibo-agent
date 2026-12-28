import type { SVGProps } from "react";

export function HelpCircleIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="9"/>
      <path d="M10 9.5a2.5 2.5 0 1 1 4.1 1.92C12.6 12.1 12 12.6 12 13"/>
      <path d="M12 17h0"/>
    </svg>
  );
}
