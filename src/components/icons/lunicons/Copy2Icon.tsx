import type { SVGProps } from "react";

export function Copy2Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 17V8a5 5 0 0 1 5-5h9"/>
      <rect x="7" y="7" width="14" height="14" rx="4"/>
      <path d="M11 12H17"/>
      <path d="M11 16H15"/>
    </svg>
  );
}
