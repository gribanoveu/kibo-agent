import type { SVGProps } from "react";

export function ChevronUpDownIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M7 15L12 20L17 15"/>
      <path d="M7 9L12 4L17 9"/>
    </svg>
  );
}
