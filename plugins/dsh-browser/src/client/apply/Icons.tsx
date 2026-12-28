import type { ReactNode } from 'react'

export interface IconProps {
  readonly size?: number
  readonly className?: string
}

function Icon(props: IconProps & { readonly viewBox?: string; readonly children: ReactNode }): ReactNode {
  const { size = 16, className, viewBox = '0 0 16 16', children } = props
  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth={1}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

export function IconChevronLeft(props: IconProps): ReactNode {
  return <Icon {...props} viewBox="1 1 14 14"><path vectorEffect="non-scaling-stroke" d="M10 4L6.70711 7.29289C6.31658 7.68342 6.31658 8.31658 6.70711 8.70711L10 12" /></Icon>
}

export function IconChevronRight(props: IconProps): ReactNode {
  return <Icon {...props} viewBox="1 1 14 14"><path vectorEffect="non-scaling-stroke" d="M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4" /></Icon>
}

export function IconChevronDown(props: IconProps): ReactNode {
  return <Icon {...props} viewBox="1 1 14 14"><path vectorEffect="non-scaling-stroke" d="M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6" /></Icon>
}

export function IconChevronUp(props: IconProps): ReactNode {
  return <Icon {...props} viewBox="1 1 14 14"><path vectorEffect="non-scaling-stroke" d="M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10" /></Icon>
}

export function IconRefresh(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5C9.9001 1.5 11.7001 2.3 13.0001 3.6L14.5001 5.1" />
      <path vectorEffect="non-scaling-stroke" d="M14.4999 1.5V5.1H10.8999" />
    </Icon>
  )
}

export function IconStop(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path fill="currentColor" d="M12.5 2.5H3.5C2.94772 2.5 2.5 2.94772 2.5 3.5V12.5C2.5 13.0523 2.94772 13.5 3.5 13.5H12.5C13.0523 13.5 13.5 13.0523 13.5 12.5V3.5C13.5 2.94772 13.0523 2.5 12.5 2.5Z" />
    </Icon>
  )
}

export function IconGo(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2.5 8H13" />
      <path vectorEffect="non-scaling-stroke" d="M9.5 4.5L13 8L9.5 11.5" />
    </Icon>
  )
}

export function IconSearch(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M6.58727 11.8586C9.55061 11.8586 11.9529 9.45637 11.9529 6.49304C11.9529 3.5297 9.55061 1.12744 6.58727 1.12744C3.62394 1.12744 1.22168 3.5297 1.22168 6.49304C1.22168 9.45637 3.62394 11.8586 6.58727 11.8586Z" />
      <path vectorEffect="non-scaling-stroke" d="M10.2991 10.3933L14.7783 14.8725" />
    </Icon>
  )
}

export function IconClose(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2.5 2.5L13.5 13.5" />
      <path vectorEffect="non-scaling-stroke" d="M13.5 2.5L2.5 13.5" />
    </Icon>
  )
}

export function IconEllipsis(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path fill="currentColor" d="M3 9C3.55228 9 4 8.55228 4 8C4 7.44772 3.55228 7 3 7C2.44772 7 2 7.44772 2 8C2 8.55228 2.44772 9 3 9Z" />
      <path fill="currentColor" d="M8 9C8.55228 9 9 8.55228 9 8C9 7.44772 8.55228 7 8 7C7.44772 7 7 7.44772 7 8C7 8.55228 7.44772 9 8 9Z" />
      <path fill="currentColor" d="M13 9C13.5523 9 14 8.55228 14 8C14 7.44772 13.5523 7 13 7C12.4477 7 12 7.44772 12 8C12 8.55228 12.4477 9 13 9Z" />
    </Icon>
  )
}

export function IconGlobe(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M7.99986 14.0887C11.3626 14.0887 14.0886 11.3627 14.0886 7.99998C14.0886 4.63727 11.3626 1.91125 7.99986 1.91125C4.63715 1.91125 1.91113 4.63727 1.91113 7.99998C1.91113 11.3627 4.63715 14.0887 7.99986 14.0887Z" />
      <path vectorEffect="non-scaling-stroke" d="M2.34619 8H13.6538" strokeLinecap="square" />
      <path vectorEffect="non-scaling-stroke" d="M7.99976 14.0889C9.23509 14.0889 10.1743 11.3629 10.1743 8.00006C10.1743 4.63739 9.23509 1.91138 7.99976 1.91138" />
      <path vectorEffect="non-scaling-stroke" d="M7.99973 14.0889C6.76445 14.0889 5.8252 11.3629 5.8252 8.00006C5.8252 4.63739 6.76445 1.91138 7.99973 1.91138" />
    </Icon>
  )
}

export function IconPlus(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M8 2V14" />
      <path vectorEffect="non-scaling-stroke" d="M2 8H14" />
    </Icon>
  )
}

export function IconMinus(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2 8H14" />
    </Icon>
  )
}

export function IconCopy(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <rect vectorEffect="non-scaling-stroke" x="1.52075" y="4.07373" width="10.3932" height="10.3932" rx="2" />
      <path fill="currentColor" d="M11.9792 1.53296C13.36 1.53296 14.4792 2.65225 14.4792 4.03296V9.42847C14.4792 10.3756 13.9521 11.1987 13.1755 11.6228V10.3298C13.3652 10.0787 13.4792 9.7674 13.4792 9.42847V4.03296C13.4792 3.20453 12.8077 2.53296 11.9792 2.53296H6.58374C6.27966 2.53301 5.99684 2.6235 5.7605 2.77905H4.42358C4.85652 2.03463 5.66056 1.53304 6.58374 1.53296H11.9792Z" />
    </Icon>
  )
}

export function IconTrash(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M1.28149 3.88831H14.7187" />
      <path vectorEffect="non-scaling-stroke" d="M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833" />
      <path vectorEffect="non-scaling-stroke" d="M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831" />
      <path vectorEffect="non-scaling-stroke" d="M6.44946 6.98926V11.1238" />
      <path vectorEffect="non-scaling-stroke" d="M9.55054 6.98926V11.1238" />
    </Icon>
  )
}

export function IconClock(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="6.5" />
      <path vectorEffect="non-scaling-stroke" d="M8 4V8.5L11 10" />
    </Icon>
  )
}

export function IconSpeaker(props: IconProps & { readonly muted?: boolean }): ReactNode {
  const { muted = false, ...rest } = props
  return (
    <Icon {...rest}>
      <path vectorEffect="non-scaling-stroke" d="M2 5H4.1L7.47 1.88C7.77 1.6 8.2 1.8 8.2 2.2V13.8C8.2 14.2 7.77 14.4 7.47 14.12L4.1 11H2C1.72 11 1.5 10.78 1.5 10.5V5.5C1.5 5.22 1.72 5 2 5Z" />
      {muted
        ? <path vectorEffect="non-scaling-stroke" d="M10.5 6L14 9.5M14 6L10.5 9.5" />
        : (
          <>
            <path vectorEffect="non-scaling-stroke" d="M10.46 5.91C11.91 6.93 11.91 9.07 10.46 10.09" />
            <path vectorEffect="non-scaling-stroke" d="M12.01 3.7C15 5.79 15 10.21 12.01 12.3" />
          </>
        )}
    </Icon>
  )
}

export function IconAnnotate(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2.5 3.5C2.5 2.95 2.95 2.5 3.5 2.5H12.5C13.05 2.5 13.5 2.95 13.5 3.5V9.75C13.5 10.3 13.05 10.75 12.5 10.75H8.6L5.25 13.5V10.75H3.5C2.95 10.75 2.5 10.3 2.5 9.75V3.5Z" />
      <path vectorEffect="non-scaling-stroke" d="M8 5.25V8.25M6.5 6.75H9.5" />
    </Icon>
  )
}

export function IconCrosshair(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="4.25" />
      <path vectorEffect="non-scaling-stroke" d="M8 1.5V3.5M8 12.5V14.5M1.5 8H3.5M12.5 8H14.5" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
    </Icon>
  )
}

export function IconSend(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M14 2L7.4 8.6" />
      <path vectorEffect="non-scaling-stroke" d="M14 2L9.6 14L7.4 8.6L2 6.4L14 2Z" />
    </Icon>
  )
}

export function IconFit(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2 8H14" />
      <path vectorEffect="non-scaling-stroke" d="M4.5 5.5L2 8L4.5 10.5" />
      <path vectorEffect="non-scaling-stroke" d="M11.5 5.5L14 8L11.5 10.5" />
    </Icon>
  )
}

export function IconDownload(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M8 1.95317V10.0469" />
      <path vectorEffect="non-scaling-stroke" d="M4.25 6.29688L8 10.0469L11.75 6.29688" />
      <path vectorEffect="non-scaling-stroke" d="M1.5 10.0469V13.158C1.5 13.3937 1.60536 13.6198 1.79289 13.7865C1.98043 13.9532 2.23478 14.0469 2.5 14.0469H13.5C13.7652 14.0469 14.0196 13.9532 14.2071 13.7865C14.3946 13.6198 14.5 13.3937 14.5 13.158V10.0469" />
    </Icon>
  )
}

export function IconLight(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="3.8" />
      <path vectorEffect="non-scaling-stroke" d="M13.3899 8H15.1499M11.8115 11.8115L13.0556 13.0556M8 13.3901V15.1501M4.18868 11.8115L2.94458 13.0556M2.6101 8H0.850098M4.18868 4.18868L2.94458 2.94458M8 2.6099V0.8499M11.8115 4.18868L13.0556 2.94458" />
    </Icon>
  )
}

export function IconDark(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M14.1127 8.70663C14.2576 8.60602 14.4627 8.71355 14.4386 8.88834C14.2901 9.96567 13.8731 10.9912 13.2229 11.8692C12.479 12.8735 11.4613 13.6421 10.2917 14.0829C9.1222 14.5236 7.85038 14.6179 6.62865 14.3543C5.40692 14.0907 4.28709 13.4805 3.40332 12.5967C2.51955 11.7129 1.90931 10.5931 1.64572 9.37135C1.38212 8.14962 1.47635 6.87779 1.91711 5.70825C2.35787 4.5387 3.12647 3.52103 4.13083 2.77714C5.00878 2.12689 6.03433 1.70994 7.11166 1.5614C7.28645 1.5373 7.39397 1.74238 7.29337 1.88734C6.68703 2.76099 6.37885 3.81241 6.42313 4.88345C6.47392 6.11194 6.98471 7.27645 7.85413 8.14587C8.72355 9.01529 9.88805 9.52608 11.1166 9.57687C12.1876 9.62114 13.239 9.31296 14.1127 8.70663Z" />
    </Icon>
  )
}

export function IconAuto(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <rect vectorEffect="non-scaling-stroke" x="1.5" y="2.5" width="13" height="10" rx="1" />
      <path vectorEffect="non-scaling-stroke" d="M5 14.5H11" />
    </Icon>
  )
}


export function IconSliders(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2 5H4.4M7.6 5H14M2 11H6.4M9.6 11H14" />
      <circle vectorEffect="non-scaling-stroke" cx="6" cy="5" r="1.6" />
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="11" r="1.6" />
    </Icon>
  )
}

export function IconGrip(props: IconProps): ReactNode {
  return (
    <Icon {...props} viewBox="0 0 8 14">
      <circle cx="2" cy="3" r="1" fill="currentColor" stroke="none" />
      <circle cx="6" cy="3" r="1" fill="currentColor" stroke="none" />
      <circle cx="2" cy="7" r="1" fill="currentColor" stroke="none" />
      <circle cx="6" cy="7" r="1" fill="currentColor" stroke="none" />
      <circle cx="2" cy="11" r="1" fill="currentColor" stroke="none" />
      <circle cx="6" cy="11" r="1" fill="currentColor" stroke="none" />
    </Icon>
  )
}


export function IconPen(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M3 13L3.6 10.2L10.7 3.1C11.2 2.6 12 2.6 12.5 3.1L12.9 3.5C13.4 4 13.4 4.8 12.9 5.3L5.8 12.4L3 13Z" />
      <path vectorEffect="non-scaling-stroke" d="M9.8 4L12 6.2" />
    </Icon>
  )
}

export function IconSquare(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <rect vectorEffect="non-scaling-stroke" x="3" y="3" width="10" height="10" rx="1.5" />
    </Icon>
  )
}

export function IconArrow(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M3 13L13 3" />
      <path vectorEffect="non-scaling-stroke" d="M8 3H13V8" />
    </Icon>
  )
}

export function IconUndo(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M6 4L3 7L6 10" />
      <path vectorEffect="non-scaling-stroke" d="M3 7H9.5C11.43 7 13 8.57 13 10.5C13 12.43 11.43 14 9.5 14H7" />
    </Icon>
  )
}

export function IconGripHorizontal(props: IconProps): ReactNode {
  return (
    <Icon {...props} viewBox="0 0 14 10">
      <circle cx="3" cy="3" r="1" fill="currentColor" stroke="none" />
      <circle cx="7" cy="3" r="1" fill="currentColor" stroke="none" />
      <circle cx="11" cy="3" r="1" fill="currentColor" stroke="none" />
      <circle cx="3" cy="7" r="1" fill="currentColor" stroke="none" />
      <circle cx="7" cy="7" r="1" fill="currentColor" stroke="none" />
      <circle cx="11" cy="7" r="1" fill="currentColor" stroke="none" />
    </Icon>
  )
}

export function IconCheck(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4" />
    </Icon>
  )
}

export function IconCode(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M5.5 4L1.5 8L5.5 12" />
      <path vectorEffect="non-scaling-stroke" d="M10.5 4L14.5 8L10.5 12" />
      <path vectorEffect="non-scaling-stroke" d="M9 2.5L7 13.5" />
    </Icon>
  )
}

export function IconExternal(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M9.5 2.5H13.5V6.5" />
      <path vectorEffect="non-scaling-stroke" d="M13.5 2.5L7 9" />
      <path vectorEffect="non-scaling-stroke" d="M6 3.5H3.5C2.95 3.5 2.5 3.95 2.5 4.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H11.5C12.05 13.5 12.5 13.05 12.5 12.5V10" />
    </Icon>
  )
}

export function IconUser(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="5.5" r="2.75" />
      <path vectorEffect="non-scaling-stroke" d="M2.8 14C3.4 11.4 5.4 10 8 10C10.6 10 12.6 11.4 13.2 14" />
    </Icon>
  )
}


export function IconDevice(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <rect vectorEffect="non-scaling-stroke" x="1.5" y="2.5" width="13" height="9" rx="1.2" />
      <path vectorEffect="non-scaling-stroke" d="M5 14H11M8 11.5V14" />
    </Icon>
  )
}

export function IconExtension(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M4.5 3H7V1.9C7 1.4 7.4 1 7.9 1C8.4 1 8.8 1.4 8.8 1.9V3H11.5V5.7H12.6C13.1 5.7 13.5 6.1 13.5 6.6C13.5 7.1 13.1 7.5 12.6 7.5H11.5V11.5H8.8V10.4C8.8 9.9 8.4 9.5 7.9 9.5C7.4 9.5 7 9.9 7 10.4V11.5H4.5V3Z" />
    </Icon>
  )
}


export function IconArrowUp(props: IconProps): ReactNode {
  return (
    <Icon {...props}>
      <path vectorEffect="non-scaling-stroke" d="M8 13V3" />
      <path vectorEffect="non-scaling-stroke" d="M4 7L8 3L12 7" />
    </Icon>
  )
}
