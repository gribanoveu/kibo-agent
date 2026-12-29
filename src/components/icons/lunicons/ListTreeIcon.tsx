import type { SVGProps } from "react";

export function ListTreeIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M8 6H21"/>
      <path d="M13 12H21"/>
      <path d="M13 18H21"/>
      <path d="M4 6V10a2 2 0 0 0 2 2H9"/>
      <path d="M4 10V16a2 2 0 0 0 2 2H9"/>
    </svg>
  );
}
