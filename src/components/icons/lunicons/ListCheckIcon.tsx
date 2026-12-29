import type { SVGProps } from "react";

export function ListCheckIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 6H21"/>
      <path d="M3 12H11"/>
      <path d="M3 18H11"/>
      <path d="M14.5 15.5L16.5 17.5L21 13"/>
    </svg>
  );
}
