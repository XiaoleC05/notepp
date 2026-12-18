import { useId } from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

export function LogoGlyph({ size = 22, className }: IconProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const bgId = `logo-bg-${uid}`;
  const paperId = `logo-paper-${uid}`;
  const cutId = `logo-cut-${uid}`;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={bgId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#4A8CFF" />
          <stop offset="0.52" stopColor="#2B63F4" />
          <stop offset="1" stopColor="#193FC4" />
        </linearGradient>
        <linearGradient id={paperId} x1="20" y1="12" x2="44" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#E7EFFF" />
        </linearGradient>
        <mask id={cutId}>
          <rect width="64" height="64" fill="white" />
          <path d="M31 28.5V42M24 35.5H38" fill="none" stroke="black" strokeWidth="5.2" strokeLinecap="round" />
        </mask>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="18" fill={`url(#${bgId})`} />
      <rect x="2.8" y="2.8" width="58.4" height="58.4" rx="17.2" fill="none" stroke="white" strokeOpacity="0.16" strokeWidth="1.2" />
      <path
        d="M21.5 15H39L48.5 24.5V47a6.5 6.5 0 0 1-6.5 6.5H21.5A6.5 6.5 0 0 1 15 47V21.5A6.5 6.5 0 0 1 21.5 15Z"
        fill="#1435A8"
        opacity="0.28"
        transform="translate(0 1.4)"
      />
      <path
        d="M21.5 13H39L48.5 22.5V45a6.5 6.5 0 0 1-6.5 6.5H21.5A6.5 6.5 0 0 1 15 45V19.5A6.5 6.5 0 0 1 21.5 13Z"
        fill={`url(#${paperId})`}
        mask={`url(#${cutId})`}
      />
      <path d="M39 13L48.5 22.5H43A4 4 0 0 1 39 18.5Z" fill="#C4D9FF" />
    </svg>
  );
}

const strokeProps = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.65,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export function ExportIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M12 15.5V3.8" />
      <path d="M8 7.6 12 3.6l4 4" />
      <path d="M5 12.2v5.3c0 1.3.9 2.2 2.2 2.2h9.6c1.3 0 2.2-.9 2.2-2.2v-5.3" />
    </svg>
  );
}

export function HistoryIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <rect x="6.2" y="3.8" width="13.6" height="11.4" rx="3" />
      <path d="M4.2 8.1c-.9.5-1.4 1.4-1.4 2.7v5.6c0 2.1 1.4 3.6 3.6 3.6h7.2c1.2 0 2.2-.4 2.7-1.3" />
      <path d="M9.4 7.5h7.2M9.4 11.4h4.7" />
    </svg>
  );
}

export function SettingsIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M5 7.2h8.1M17.3 7.2H19M5 16.8h1.7M10.8 16.8H19" />
      <circle cx="15.2" cy="7.2" r="2.1" />
      <circle cx="8.7" cy="16.8" r="2.1" />
    </svg>
  );
}

export function PlusIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M12 5.2v13.6M5.2 12h13.6" />
    </svg>
  );
}

export function EraserIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M8.4 18.3 4.2 14.1a1.7 1.7 0 0 1 0-2.4l8.1-8.1a1.7 1.7 0 0 1 2.4 0l4.4 4.4a1.7 1.7 0 0 1 0 2.4l-6.5 7.9H8.4Z" />
      <path d="m8.3 7.4 8.3 8.3M4.6 20.1h15" />
    </svg>
  );
}

export function MicIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <rect x="8.7" y="3.4" width="6.6" height="10.7" rx="3.3" />
      <path d="M5.8 11.6v.7a6.2 6.2 0 0 0 12.4 0v-.7M12 18.5v2.1M8.8 20.6h6.4" />
    </svg>
  );
}

export function SaveIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M6.1 4h9.3l3.3 3.3v11.2c0 .8-.7 1.5-1.5 1.5H6.1c-.8 0-1.5-.7-1.5-1.5V5.5c0-.8.7-1.5 1.5-1.5Z" />
      <path d="M7.9 4v4.6h6.3V4M8 20v-5.8h8V20" />
    </svg>
  );
}

export function CopyIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <rect x="8.2" y="8.2" width="11.5" height="11.5" rx="3" />
      <path d="M15.6 8.2V7.5c0-1.9-1.3-3.2-3.2-3.2H7.5C5.6 4.3 4.3 5.6 4.3 7.5v4.9c0 1.9 1.3 3.2 3.2 3.2h.7" />
    </svg>
  );
}

export function CheckIcon({ size = 19, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="m5.2 12.4 4.3 4.3 9.3-9.4" />
    </svg>
  );
}

export function SearchIcon({ size = 17, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <circle cx="10.8" cy="10.8" r="5.9" />
      <path d="m15.2 15.2 4.2 4.2" />
    </svg>
  );
}

export function MinimizeIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M6.5 12h11" />
    </svg>
  );
}

export function CloseIcon({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />
    </svg>
  );
}

export function EditIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M4.5 19.5h4l10.2-10.2a2.1 2.1 0 0 0-3-3L5.5 16.5v3Z" />
      <path d="m13.8 7.2 3 3" />
    </svg>
  );
}

export function TrashIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7" />
      <path d="M10 10.8v5.2M14 10.8v5.2" />
    </svg>
  );
}

export function PinIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <path d="M9 4.5h6l-.7 5.2 3.2 3.2H6.5l3.2-3.2L9 4.5ZM12 12.9v6.6" />
    </svg>
  );
}

export function AlertIcon({ size = 18, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 7.5v5.3M12 16.3h.01" />
    </svg>
  );
}
