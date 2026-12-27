import type { SVGProps } from "react";

export function WorkflowIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="3" width="6" height="6" rx="2"/>
      <rect x="15" y="3" width="6" height="6" rx="2"/>
      <rect x="15" y="15" width="6" height="6" rx="2"/>
      <path d="M9 6H15"/>
      <path d="M6 9v6a3 3 0 0 0 3 3h6"/>
    </svg>
  );
}
