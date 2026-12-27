import type { SVGProps } from "react";

export function FanCircleIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 12L11.65 10.03C11.08 8.78 12.58 7.64 13.87 7.36"/>
      <path d="M12 12L13.88 12.68C15.25 12.81 15.49 14.68 15.08 15.94"/>
      <path d="M12 12L10.47 13.29C9.67 14.41 7.93 13.68 7.05 12.7"/>
      <circle cx="12" cy="12" r="1"/>
    </svg>
  );
}
