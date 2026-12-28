import type { SVGProps } from "react";

export function BatteryFullIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="6" width="16" height="12" rx="4"/>
      <path d="M21 10V14"/>
      <path d="M7 10V14"/>
      <path d="M11 10V14"/>
      <path d="M15 10V14"/>
    </svg>
  );
}
