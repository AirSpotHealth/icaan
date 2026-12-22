import type { SVGProps } from "react";
const paths = {
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="m10 3 4 0 1 2 2 1 2-.2 2 3-1.5 2v2l1.5 2-2 3-2-.2-2 1-1 2h-4l-1-2-2-1-2 .2-2-3 1.5-2v-2L3 9l2-3 2 .2 2-1z" />
    </>
  ),
  search: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="m15 15 6 6" />
    </>
  ),
  shield: <path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5z M9 12l2 2 4-5" />,
  bell: <path d="M5 17h14l-2-4V9a5 5 0 0 0-10 0v4z M10 20q2 2 4 0" />,

  dashboard: <path d="M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z" />,
  menu: <path d="M3 6h18M3 12h18M3 18h18" />,

  building: (
    <path d="M3 21h18M5 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17M15 9h4v12M8 7h.5m3 0h.5M8 11h.5m3 0h.5M9 21v-5h2v5" />
  ),
  pulse: <path d="M2 12h5l3-9 4 18 3-9h5" />,
  review: <path d="M9 4H5v17h14V4h-4M9 2h6v4H9zM8 13l3 3 5-6" />,
  chevron: <path d="m6 9 6 6 6-6" />,

  account: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
    </>
  ),
  pin: (
    <>
      <path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  arrowRight: <path d="M5 12h14m-5-5 5 5-5 5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  share: <path d="M12 15V3m-4 4 4-4 4 4M5 12v8h14v-8" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  filter: (
    <>
      <path d="M4 7h4m4 0h8M4 17h8m4 0h4" />
      <circle cx="10" cy="7" r="2" />
      <circle cx="14" cy="17" r="2" />
    </>
  ),
  list: (
    <>
      <path d="M8 6h12M8 12h12M8 18h12" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="3" />
    </>
  ),
};
export function UIIcon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: keyof typeof paths }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}
