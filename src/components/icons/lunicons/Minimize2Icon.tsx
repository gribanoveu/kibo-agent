import type { SVGProps } from "react";

export function Minimize2Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M9 9L4 4"/>
      <path d="M15 9L20 4"/>
      <path d="M15 15L20 20"/>
      <path d="M9 15L4 20"/>
      <path d="M4 9H9V4"/>
      <path d="M15 4V9H20"/>
      <path d="M20 15H15V20"/>
      <path d="M9 20V15H4"/>
    </svg>
  );
}
