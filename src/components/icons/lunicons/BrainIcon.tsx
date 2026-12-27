import type { SVGProps } from "react";

export function BrainIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 8.5C4 6.01 6.01 4 8.5 4C9.91 4 11.18 4.65 12 5.67C12.82 4.65 14.09 4 15.5 4C17.99 4 20 6.01 20 8.5C20 9.12 19.88 9.7 19.65 10.24C20.47 10.88 21 11.88 21 13C21 14.61 19.92 15.96 18.44 16.37C18.48 16.58 18.5 16.79 18.5 17C18.5 18.93 16.93 20.5 15 20.5C13.73 20.5 12.61 19.82 12 18.8C11.39 19.82 10.27 20.5 9 20.5C7.07 20.5 5.5 18.93 5.5 17C5.5 16.79 5.52 16.58 5.56 16.37C4.08 15.96 3 14.61 3 13C3 11.88 3.53 10.88 4.35 10.24C4.12 9.7 4 9.12 4 8.5Z"/>
      <path d="M12 5V19"/>
      <path d="M12 10h-2a2 2 0 0 0-2 2"/>
      <path d="M12 15h2a2 2 0 0 0 2-2"/>
    </svg>
  );
}
