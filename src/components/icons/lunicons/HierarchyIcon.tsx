import type { SVGProps } from "react";

export function HierarchyIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="9" width="5" height="6" rx="2"/>
      <rect x="16" y="3" width="5" height="6" rx="2"/>
      <rect x="16" y="15" width="5" height="6" rx="2"/>
      <path d="M8 12H12"/>
      <path d="M16 6H14A2 2 0 0 0 12 8V16A2 2 0 0 0 14 18H16"/>
    </svg>
  );
}
