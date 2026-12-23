import type { SVGProps } from 'react'

// Original lightweight line icons, stroked with currentColor so they inherit
// theme text color. 24x24 grid, 1.6 stroke. No external icon dependency.
export type IconName =
  | 'home' | 'kitchen' | 'planner' | 'settings' | 'cookbook'
  | 'plus' | 'note' | 'clock' | 'leaf' | 'arrow-right' | 'wallet'

const PATHS: Record<IconName, React.ReactNode> = {
  cookbook: <><path d="M12 5C8 2 4 3 3 4v15c3-2 6-2 9 0 3-2 6-2 9 0V4c-3-2-6-2-9 1Z" /><path d="M12 5v14" /></>,
  home: <><path d="M4 11.5 12 4l8 7.5" /><path d="M6 10v9h12v-9" /></>,
  kitchen: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 3v6" /><path d="M8 12h.01" /></>,
  planner: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 9h17" /><path d="M8 3v4M16 3v4" /></>,
  settings: <><circle cx="12" cy="12" r="3.2" /><path d="M12 2.5v2.5M12 19v2.5M4.5 4.5l1.8 1.8M17.7 17.7l1.8 1.8M2.5 12H5M19 12h2.5M4.5 19.5l1.8-1.8M17.7 6.3l1.8-1.8" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  note: <><path d="M5 4h11l3 3v13H5z" /><path d="M15 4v4h4" /><path d="M8 12h7M8 16h5" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  leaf: <><path d="M20 4c-9 0-14 4-14 11a5 5 0 0 0 5 5c7 0 9-5 9-16Z" /><path d="M9 15c3-1 5-3 7-6" /></>,
  'arrow-right': <><path d="M5 12h14M13 6l6 6-6 6" /></>,
  wallet: <><rect x="3.5" y="6" width="17" height="13" rx="2" /><path d="M3.5 9h17" /><circle cx="16.5" cy="13.5" r="1.1" /></>,
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  size?: number
}

export function Icon({ name, size = 20, strokeWidth = 1.6, ...rest }: IconProps & { strokeWidth?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {PATHS[name]}
    </svg>
  )
}
