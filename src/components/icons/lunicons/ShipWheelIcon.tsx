import type { SVGProps } from "react";

export function ShipWheelIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="6"/>
      <path d="M12 3V21"/>
      <path d="M19.79 7.5L4.21 16.5"/>
      <path d="M19.79 16.5L4.21 7.5"/>
    </svg>
  );
}
