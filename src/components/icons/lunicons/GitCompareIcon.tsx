import type { SVGProps } from "react";

export function GitCompareIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="6" cy="6" r="2"/>
      <circle cx="18" cy="18" r="2"/>
      <path d="M12 6H16a2 2 0 0 1 2 2V12"/>
      <path d="M12 18H8a2 2 0 0 1-2-2V12"/>
    </svg>
  );
}
