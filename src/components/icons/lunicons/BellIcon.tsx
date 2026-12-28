import type { SVGProps } from "react";

export function BellIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 3V5"/>
      <path d="M6 11a6 6 0 0 1 12 0v3c0 1.2.7 2.2 2 3H4c1.3-.8 2-1.8 2-3Z"/>
      <path d="M10 21H14"/>
    </svg>
  );
}
