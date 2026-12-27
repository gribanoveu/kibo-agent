import type { SVGProps } from "react";

export function GaugeIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M5.29 19A9 9 0 1 1 18.71 19"/>
      <path d="M3 13H5.5"/>
      <path d="M12 4V6.5"/>
      <path d="M21 13H18.5"/>
      <path d="M12 13L15.54 9.46"/>
      <circle cx="12" cy="13" r="1"/>
    </svg>
  );
}
