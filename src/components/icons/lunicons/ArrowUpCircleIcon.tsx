import type { SVGProps } from "react";

export function ArrowUpCircleIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 17V7"/>
      <path d="M8 11L12 7L16 11"/>
    </svg>
  );
}
