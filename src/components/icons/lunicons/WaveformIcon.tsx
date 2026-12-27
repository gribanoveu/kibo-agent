import type { SVGProps } from "react";

export function WaveformIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 10V14"/>
      <path d="M8 6V18"/>
      <path d="M12 3V21"/>
      <path d="M16 7V17"/>
      <path d="M20 10V14"/>
    </svg>
  );
}
