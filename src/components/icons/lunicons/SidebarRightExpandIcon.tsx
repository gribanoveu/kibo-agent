import type { SVGProps } from "react";

export function SidebarRightExpandIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="4" width="18" height="16" rx="3"/>
      <path d="M15 4V20"/>
      <path d="M11 9L8 12L11 15"/>
    </svg>
  );
}
