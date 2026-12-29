import type { SVGProps } from "react";

export function StoreIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 9L5 3H19L21 9A-3.0 2 0 0 1 15.0 9A-3.0 2 0 0 1 9.0 9A-3.0 2 0 0 1 3.0 9Z"/>
      <path d="M5 11V19a2 2 0 0 0 2 2H17a2 2 0 0 0 2-2V11"/>
      <path d="M10 21v-3.5a2 2 0 0 1 4 0v3.5"/>
    </svg>
  );
}
