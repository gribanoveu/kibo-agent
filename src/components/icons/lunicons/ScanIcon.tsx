import type { SVGProps } from "react";

export function ScanIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 8V5.5A2.5 2.5 0 0 1 5.5 3H8"/>
      <path d="M3 16V18.5A2.5 2.5 0 0 0 5.5 21H8"/>
      <path d="M21 8V5.5A2.5 2.5 0 0 0 18.5 3H16"/>
      <path d="M21 16V18.5A2.5 2.5 0 0 1 18.5 21H16"/>
      <path d="M7 12H17"/>
    </svg>
  );
}
