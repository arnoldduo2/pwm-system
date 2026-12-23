import type { ReactNode } from "react";

/** Small line icons, drawn here: no icon package, and no inline styles (the CSP forbids them). */
function Icon({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const BrainMark = () => (
  <Icon>
    <path d="M5.5 14.5C3.4 12.6 3.6 8.8 6 6.6 7.8 4.9 10.6 4 14 4.4c3.3.4 5.9 2.7 6.3 5.9.3 2.5-1.3 4.7-3.6 5.2-.7 1.6-2.3 2.5-4.1 2.2-1-.2-1.8-.8-2.9-.8-1.6 0-3-.9-4.2-2.4Z" />
    <path d="M7.5 16.7c.4 1.6 2 2.4 3.8 2l-.6 1.8" />
    <rect x="10.5" y="10.5" width="3" height="3" rx="0.6" />
    <path d="M7.5 10.5 10.5 12M12 7.5v3M13.5 12 16.5 9.5" />
  </Icon>
);

export const GraphIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="2.2" />
    <circle cx="5" cy="5" r="1.6" />
    <circle cx="19" cy="7" r="1.6" />
    <circle cx="7" cy="19" r="1.6" />
    <path d="M6.2 6.2 10.3 10.4M17.5 7.8 14 10.8M7.9 17.6 10.8 13.9" />
  </Icon>
);

export const VaultIcon = () => (
  <Icon>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Icon>
);

export const DecisionIcon = () => (
  <Icon>
    <path d="m13 5 6 6M10.5 7.5l6 6M14.5 3.5l-6 6 6 6 6-6zM9 14l-6 6M4 21h9" />
  </Icon>
);

export const ProposalIcon = () => (
  <Icon>
    <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.3 1 2.2h5.2c0-.9.4-1.7 1-2.2A6 6 0 0 0 12 3z" />
  </Icon>
);

export const SessionIcon = () => (
  <Icon>
    <path d="M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 2" />
  </Icon>
);

export const DocumentIcon = () => (
  <Icon>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6" />
  </Icon>
);

export const ReviewIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="m7 10 1.5 1.5L11 9M7 15h4M14 10h3M14 15h3" />
  </Icon>
);

export const SystemIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
  </Icon>
);

export const SearchIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="6" />
    <path d="m20 20-4.5-4.5" />
  </Icon>
);

export const RefreshIcon = () => (
  <Icon>
    <path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.3 4.3L20 15.5M20 20v-4.5h-4.5" />
  </Icon>
);

export const LockIcon = () => (
  <Icon>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);

export const ZoomInIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="6" />
    <path d="m20 20-4.5-4.5M11 8.5v5M8.5 11h5" />
  </Icon>
);

export const ZoomOutIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="6" />
    <path d="m20 20-4.5-4.5M8.5 11h5" />
  </Icon>
);

export const FitIcon = () => (
  <Icon>
    <path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" />
    <rect x="8.5" y="9" width="7" height="6" rx="1" />
  </Icon>
);

export const WarnIcon = () => (
  <Icon>
    <path d="M12 4 2.8 19.5h18.4zM12 10v4.5M12 17.2v.3" />
  </Icon>
);
