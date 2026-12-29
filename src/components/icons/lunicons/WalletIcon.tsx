import type { SVGProps } from "react";

export function WalletIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="4" width="18" height="16" rx="4"/>
      <path d="M3 8H18"/>
      <path d="M21 8h-3a2 2 0 0 0 0 4h3"/>
    </svg>
  );
}
