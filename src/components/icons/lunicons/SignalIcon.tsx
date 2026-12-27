import type { SVGProps } from "react";

export function SignalIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M6 16V20"/>
      <path d="M10 12V20"/>
      <path d="M14 8V20"/>
      <path d="M18 4V20"/>
    </svg>
  );
}
