import type { SVGProps } from "react";

export function PinIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M9.5 3H14.5A1.5 1.5 0 0 1 16 4.5V7.76A1 1 0 0 0 16.11 8.21L17.91 11.83A1.5 1.5 0 0 1 16.57 14H7.43A1.5 1.5 0 0 1 6.09 11.83L7.89 8.21A1 1 0 0 0 8 7.76V4.5A1.5 1.5 0 0 1 9.5 3Z"/>
      <path d="M8 8H16"/>
      <path d="M12 14V21"/>
    </svg>
  );
}
