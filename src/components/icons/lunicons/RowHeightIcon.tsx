import type { SVGProps } from "react";

export function RowHeightIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="3" width="18" height="18" rx="4"/>
      <path d="M3 12H7"/>
      <path d="M17 12H21"/>
      <path d="M12 7V17"/>
      <path d="M10 9L12 7L14 9"/>
      <path d="M10 15L12 17L14 15"/>
    </svg>
  );
}
