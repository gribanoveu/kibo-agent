import type { SVGProps } from "react";

export function HardDriveIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="6" width="18" height="12" rx="4"/>
      <path d="M7 12H12"/>
      <path d="M17 12h0"/>
    </svg>
  );
}
