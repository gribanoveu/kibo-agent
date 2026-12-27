import type { SVGProps } from "react";

export function Maximize2Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 4L9 9"/>
      <path d="M20 4L15 9"/>
      <path d="M20 20L15 15"/>
      <path d="M4 20L9 15"/>
      <path d="M4 9V4H9"/>
      <path d="M15 4H20V9"/>
      <path d="M20 15V20H15"/>
      <path d="M9 20H4V15"/>
    </svg>
  );
}
