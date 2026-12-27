import type { SVGProps } from "react";

export function KanbanIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3" y="3" width="18" height="18" rx="5"/>
      <path d="M8 7V16"/>
      <path d="M12 7V11"/>
      <path d="M16 7V13"/>
    </svg>
  );
}
