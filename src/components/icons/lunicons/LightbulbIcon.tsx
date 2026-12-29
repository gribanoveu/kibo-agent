import type { SVGProps } from "react";

export function LightbulbIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M8 17V15.74A7 7 0 1 1 16 15.74V17Z"/>
      <path d="M8 17v1a3 3 0 0 0 3 3h2a3 3 0 0 0 3-3v-1"/>
      <path d="M9.1 9.22A3 3 0 0 1 11.22 7.1"/>
    </svg>
  );
}
