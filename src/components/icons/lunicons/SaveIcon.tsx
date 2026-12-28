import type { SVGProps } from "react";

export function SaveIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M6 3H15.38A1.5 1.5 0 0 1 16.44 3.44L20.56 7.56A1.5 1.5 0 0 1 21 8.62V18A3 3 0 0 1 18 21H6A3 3 0 0 1 3 18V6A3 3 0 0 1 6 3Z"/>
      <path d="M7 3v4a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V3"/>
      <path d="M7 21v-6a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v6"/>
    </svg>
  );
}
