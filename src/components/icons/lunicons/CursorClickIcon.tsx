import type { SVGProps } from "react";

export function CursorClickIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12.65 11.08L18.58 13.51A.92.92 0 0 1 18.5 15.25L16.41 15.88A.8.8 0 0 0 15.88 16.41L15.25 18.5A.92.92 0 0 1 13.51 18.58L11.08 12.65A1.2 1.2 0 0 1 12.65 11.08Z"/>
      <path d="M10 3V6"/>
      <path d="M3 10H6"/>
      <path d="M4 4L6 6"/>
    </svg>
  );
}
