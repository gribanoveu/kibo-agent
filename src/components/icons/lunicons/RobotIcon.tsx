import type { SVGProps } from "react";

export function RobotIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="5" y="7" width="14" height="14" rx="4"/>
      <circle cx="12" cy="4" r="1"/>
      <path d="M12 4V7"/>
      <path d="M3 12V16"/>
      <path d="M21 12V16"/>
      <path d="M9 12h0"/>
      <path d="M15 12h0"/>
      <path d="M10 16H14"/>
    </svg>
  );
}
