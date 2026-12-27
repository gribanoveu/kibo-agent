import type { SVGProps } from "react";

export function PlugIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M6 8h12v3a6 6 0 0 1-12 0Z"/>
      <path d="M12 17V21"/>
      <path d="M9 3V8"/>
      <path d="M15 3V8"/>
    </svg>
  );
}
