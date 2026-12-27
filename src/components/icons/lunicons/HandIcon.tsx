import type { SVGProps } from "react";

export function HandIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M8 13.6V5.5A1.5 1.5 0 0 1 11 5.5"/>
      <path d="M11 12V4.5A1.5 1.5 0 0 1 14 4.5V12"/>
      <path d="M14 5.5A1.5 1.5 0 0 1 17 5.5V12"/>
      <path d="M17 7.5A1.5 1.5 0 0 1 20 7.5V15a6 6 0 0 1-6 6H12C8.6 21 7.42 19.02 5.47 17.99L4.06 17.24A2 2 0 0 1 5.94 13.7L6.94 14.24Q8 14.8 8 13.6"/>
    </svg>
  );
}
