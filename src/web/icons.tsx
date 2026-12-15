import type { SVGProps } from 'react';

const base = (d: string | string[]) =>
  function Icon(props: SVGProps<SVGSVGElement>) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...props}>
        {(Array.isArray(d) ? d : [d]).map((p, i) => (
          <path key={i} d={p} />
        ))}
      </svg>
    );
  };

export const IconHome = base(['M3 11l9-7 9 7', 'M5 10v10h14V10']);
export const IconBank = base(['M3 10h18', 'M5 10v8M9.5 10v8M14.5 10v8M19 10v8', 'M3 21h18', 'M12 3l9 5H3z']);
export const IconChart = base(['M4 19V5', 'M4 19h16', 'M8 15l4-5 3 3 5-6']);
export const IconFlow = base(['M4 7h12l-3-3', 'M20 17H8l3 3']);
export const IconScale = base(['M12 3v18', 'M5 7h14', 'M5 7l-3 7a3 3 0 006 0z', 'M19 7l-3 7a3 3 0 006 0z']);
export const IconUpload = base(['M12 16V4', 'M7 9l5-5 5 5', 'M4 20h16']);
export const IconShield = base(['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', 'M9 12l2 2 4-4']);
export const IconUsers = base(['M16 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1', 'M9.5 10a3 3 0 100-6 3 3 0 000 6z', 'M21 19v-1a4 4 0 00-3-3.9', 'M15 4.1a3 3 0 010 5.8']);
export const IconSun = base(['M12 17a5 5 0 100-10 5 5 0 000 10z', 'M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4']);
export const IconMoon = base('M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z');
export const IconLogout = base(['M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4', 'M16 17l5-5-5-5', 'M21 12H9']);
export const IconRisk = base(['M3 12h4l3-8 4 16 3-8h4']);
export const IconTarget = base(['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M12 16a4 4 0 100-8 4 4 0 000 8z']);
export const IconWallet = base(['M3 7h15a3 3 0 013 3v7a3 3 0 01-3 3H6a3 3 0 01-3-3z', 'M3 7l12-4v4', 'M17 14h.01']);
export const IconReceipt = base(['M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z', 'M9 8h6M9 12h6']);
export const IconLink = base(['M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1', 'M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1']);
export const IconLedger = base(['M4 4h16v16H4z', 'M4 9h16M9 9v11']);

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#14364a" />
      <path d="M8 10l8 13 8-13" fill="none" stroke="#34d399" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
