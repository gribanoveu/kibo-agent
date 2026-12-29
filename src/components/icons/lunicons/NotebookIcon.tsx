import type { SVGProps } from "react";

export function NotebookIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="6" y="3" width="14" height="18" rx="3"/>
      <path d="M4 7H7"/>
      <path d="M4 12H7"/>
      <path d="M4 17H7"/>
      <path d="M11 8H16"/>
      <path d="M11 12H14"/>
    </svg>
  );
}
