import type { SVGProps } from "react";

export function MicIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="9" y="3" width="6" height="11" rx="3"/>
      <path d="M9 8H15"/>
      <path d="M5 11a7 7 0 0 0 14 0"/>
      <path d="M12 18V21"/>
    </svg>
  );
}
