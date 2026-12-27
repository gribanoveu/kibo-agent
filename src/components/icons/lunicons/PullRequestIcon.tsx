import type { SVGProps } from "react";

export function PullRequestIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="6" cy="5" r="2"/>
      <circle cx="6" cy="19" r="2"/>
      <circle cx="18" cy="19" r="2"/>
      <path d="M6 7V17"/>
      <path d="M18 17V9a3 3 0 0 0-3-3h-3"/>
      <path d="M15 3L12 6L15 9"/>
    </svg>
  );
}
