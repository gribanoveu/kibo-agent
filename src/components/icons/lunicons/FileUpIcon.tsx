import type { SVGProps } from "react";

export function FileUpIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M8 3L13.38 3C13.78 3 14.16 3.16 14.44 3.44L18.56 7.56C18.84 7.84 19 8.22 19 8.62L19 12M14.35 21L8 21C6.34 21 5 19.66 5 18L5 6C5 4.34 6.34 3 8 3"/>
      <path d="M14 3V6a2 2 0 0 0 2 2H19"/>
      <path d="M19 21V16"/>
      <path d="M17 18L19 16L21 18"/>
    </svg>
  );
}
