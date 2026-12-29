import React from 'react';
import {brand,isDefaultBrand} from '../brand.mjs';

const PATHS = {
  sparkles: <><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" /></>,
  home: <><path d="M3 10.5L12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9 21v-7h6v7" /></>,
  community: <><circle cx="9" cy="8" r="3" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><path d="M16 5.5a3 3 0 010 5.5" /><path d="M17.5 14.5c1.8.8 3.5 2.8 3.5 5.5" /></>,
  book: <><path d="M4 5.5A2.5 2.5 0 016.5 3H20v16H6.5A2.5 2.5 0 004 21.5v-16z" /><path d="M4 19.5A2.5 2.5 0 016.5 17H20" /><path d="M8 7h8M8 11h5" /></>,
  message: <><path d="M21 12a8 8 0 01-8 8H4l2.2-4A8 8 0 1121 12z" /><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" strokeWidth="2.6" /></>,
  cloud: <><path d="M7 18a4.5 4.5 0 01-.5-8.97A6 6 0 0118 8.5a4.5 4.5 0 01.5 9H7z" /></>,
  cloudUp: <><path d="M7 17a4 4 0 01-.5-7.97A5.5 5.5 0 0117.4 8a4.5 4.5 0 01.8 9" /><path d="M12 20V11M9 14l3-3 3 3" /></>,
  refresh: <><path d="M20 11a8 8 0 00-14.7-4.5L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0014.7 4.5L20 16" /><path d="M20 20v-4h-4" /></>,
  code: <><path d="M8 8l-5 4 5 4M16 8l5 4-5 4M14 5l-4 14" /></>,
  folder: <><path d="M3 7a2 2 0 012-2h4l2 2.5h8a2 2 0 012 2V18a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  logout: <><path d="M9 4H5a2 2 0 00-2 2v12a2 2 0 002 2h4" /><path d="M15 16l4-4-4-4M19 12H9" /></>,
  send: <><path d="M21 3L10 14" /><path d="M21 3l-7 18-4-7-7-4L21 3z" /></>,
  stop: <><rect x="6" y="6" width="12" height="12" rx="2.5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>,
  check: <><path d="M4 12.5l5 5L20 6.5" /></>,
  alert: <><path d="M12 3l10 18H2L12 3z" /><path d="M12 10v4M12 17.5v.01" strokeWidth="2.2" /></>,
  star: <><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.3L12 17.4 6.4 20.4l1.1-6.3L3 9.7l6.2-.9L12 3z" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /><path d="M10 11v5M14 11v5" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.01" strokeWidth="2.2" /></>,
  edit: <><path d="M4 20h4l11-11-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></>,
  play: <><path d="M8 5l11 7-11 7V5z" /></>,
  arrowRight: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 018 0v3" /></>,
  users: <><circle cx="9" cy="8" r="3.2" /><path d="M2.5 20c0-3.6 2.9-6.2 6.5-6.2s6.5 2.6 6.5 6.2" /><path d="M16 5.3a3.2 3.2 0 010 5.8M18 14.4c2 .8 3.5 2.9 3.5 5.6" /></>,
  wand: <><path d="M4 20L16 8" /><path d="M15 4l1 3 3 1-3 1-1 3-1-3-3-1 3-1 1-3z" /><path d="M20 14l.6 1.6 1.6.6-1.6.6L20 19l-.6-1.6-1.6-.6 1.6-.6L20 14z" /></>,
  shield: <><path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6l8-3z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>,
  cpu: <><rect x="7" y="7" width="10" height="10" rx="2" /><rect x="10.5" y="10.5" width="3" height="3" rx=".5" /><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" /></>,
  rocket: <><path d="M12 3c3 2 5 5.5 5 9.5L15 17H9l-2-4.5C7 8.5 9 5 12 3z" /><circle cx="12" cy="10" r="1.8" /><path d="M9 17c-1.5 1-2 2.5-2 4 1.8 0 3.3-.5 4.5-1.7M15 17c1.5 1 2 2.5 2 4-1.8 0-3.3-.5-4.5-1.7" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="M4 17l5-5 4 4 2.5-2.5L20 17" /></>,
  video: <><rect x="3" y="6" width="13" height="12" rx="3" /><path d="M16 10l5-3v10l-5-3z" /></>,
  mic: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21M8.5 21h7" /></>,
  audio: <><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4" /></>,
  chevronDown: <><path d="M6 9l6 6 6-6" /></>,
  chevronRight: <><path d="M9 6l6 6-6 6" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" /></>,
  dots: <><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none" /></>,
  file: <><path d="M6 3h8l4 4v14H6V3z" /><path d="M14 3v5h4M9 13h6M9 17h4" /></>,
  fileCode: <><path d="M6 3h8l4 4v14H6V3z" /><path d="M14 3v5h4M10 12l-2 2.5 2 2.5M14 12l2 2.5-2 2.5" /></>,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7 9l3 3-3 3M12.5 15H17" /></>,
  folderPlus: <><path d="M3 7a2 2 0 012-2h4l2 2.5h8a2 2 0 012 2V18a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /><path d="M12 11v6M9 14h6" /></>,
  filePlus: <><path d="M6 3h8l4 4v14H6V3z" /><path d="M14 3v5h4M12 11v6M9 14h6" /></>,
  layers: <><path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M3 12l9 5 9-5M3 16l9 5 9-5" /></>,
};

export function Icon({ name, size = 18, className = '', fill = 'none' }) {
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name] || PATHS.sparkles}
    </svg>
  );
}

export function BrandMark({ size = 38 }) {
  return (
    <div className="brand-mark" style={{ width: size, height: size, borderRadius: size * 0.3 }} aria-hidden="true">
      {isDefaultBrand?<svg width={size * 0.62} height={size * 0.62} viewBox="0 0 32 32" fill="none">
        <path d="M8 5v22M8 17l10-11M15 14l9 13" stroke="#fff" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="25" cy="8" r="3.4" fill="#ffd36b" />
      </svg>:<span className="brand-letter" aria-hidden="true" style={{fontSize:size*.65}}>{brand.mark}</span>}
    </div>
  );
}
