import type { SVGProps } from "react";

export function ArchiveRestoreIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="3" width="18" height="5" rx="2"/>
      <path d="M5 8L5 17C5 18.66 6.34 20 8 20L8.08 20M16 20C17.66 20 19 18.66 19 17L19 8"/>
      <path d="M12 20V12"/>
      <path d="M9 15L12 12L15 15"/>
    </svg>
  );
}
