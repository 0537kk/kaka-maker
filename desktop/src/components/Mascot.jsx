import React from 'react';
import {brand,isDefaultBrand} from '../brand.mjs';
import {BrandMark} from './Icons.jsx';

/** 咔咔创客原创小鹦鹉「咔咔」：一只戴着护目镜、爱把点子变成作品的小鸟。 */
export default function Mascot({ size = 132, mood = 'happy', className = '' }) {
  if(!isDefaultBrand)return <div className={`km-mascot ${className}`} role="img" aria-label={brand.persona}><BrandMark size={size*.82}/></div>;
  return (
    <svg className={`km-mascot ${className}`} width={size} height={size} viewBox="0 0 200 200" role="img" aria-label="咔咔创客的小鹦鹉" style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id="kmBody" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#3dd9ff" /><stop offset="0.5" stopColor="#1f8dff" /><stop offset="1" stopColor="#5b5cf0" /></linearGradient>
        <linearGradient id="kmBelly" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffe66d" /><stop offset="1" stopColor="#ffb938" /></linearGradient>
        <linearGradient id="kmWing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8f7bff" /><stop offset="1" stopColor="#4d5bf0" /></linearGradient>
        <linearGradient id="kmCrest" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#ff7b54" /><stop offset="1" stopColor="#ffd23f" /></linearGradient>
        <radialGradient id="kmCheek" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stopColor="#ff8f86" stopOpacity="0.85" /><stop offset="1" stopColor="#ff8f86" stopOpacity="0" /></radialGradient>
        <filter id="kmSoft" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="8" stdDeviation="7" floodColor="#3162c9" floodOpacity="0.2" /></filter>
      </defs>
      <ellipse cx="100" cy="183" rx="47" ry="8" fill="#6d8ee8" opacity="0.13" />
      <g filter="url(#kmSoft)">
        {/* tail */}
        <path d="M150 136c18 10 32 23 34 39-15-2-28-11-44-23z" fill="#4c5de8" />
        <path d="M145 143c14 8 23 16 28 26-12-3-20-8-31-16z" fill="#8a6cff" opacity="0.9" />
        {/* crest */}
        <path d="M86 42c-8-18-3-28 5-35 8 11 12 21 12 33z" fill="url(#kmCrest)" />
        <path d="M102 39c2-16 10-24 21-28 2 11-3 23-12 35z" fill="#ffb13b" />
        <path d="M115 46c7-12 15-16 25-14-4 9-10 16-19 22z" fill="#ff7a59" />
        {/* body */}
        <ellipse cx="106" cy="118" rx="58" ry="63" fill="url(#kmBody)" />
        <ellipse cx="118" cy="131" rx="39" ry="43" fill="url(#kmBelly)" />
        <path d="M122 91c18 9 27 25 27 41-8-9-15-15-27-21z" fill="#fff4b8" opacity="0.55" />
        {/* wing */}
        <path d="M67 104c-25 6-41 26-38 55 21 0 41-12 53-34 6-11 0-24-15-21z" fill="url(#kmWing)" />
        <path d="M47 143c13-9 24-21 31-36 2 15-4 30-18 42-5 3-11 1-13-6z" fill="#38c9ff" opacity="0.85" />
        <path d="M61 153c-5 7-9 14-11 21 8-2 14-7 19-13z" fill="#5f4ee6" />
        {/* head */}
        <circle cx="105" cy="78" r="47" fill="url(#kmBody)" />
        <circle cx="105" cy="78" r="47" fill="url(#kmWing)" opacity="0.18" />
        {/* goggles */}
        <path d="M64 76c6-19 19-31 37-35M147 77c-5-18-16-29-33-35" fill="none" stroke="#ffb62e" strokeWidth="7" strokeLinecap="round" />
        <circle cx="88" cy="86" r="20" fill="#ffffff" />
        <circle cx="127" cy="86" r="20" fill="#ffffff" />
        <circle cx="88" cy="86" r="20" fill="none" stroke="#ffc844" strokeWidth="3.5" />
        <circle cx="127" cy="86" r="20" fill="none" stroke="#ffc844" strokeWidth="3.5" />
        <circle cx="92" cy="88" r="10.5" fill="#172656" />
        <circle cx="124" cy="88" r="10.5" fill="#172656" />
        <circle cx="96" cy="83" r="3.6" fill="#ffffff" />
        <circle cx="128" cy="83" r="3.6" fill="#ffffff" />
        <circle cx="88" cy="94" r="1.8" fill="#72d9ff" />
        <circle cx="120" cy="94" r="1.8" fill="#72d9ff" />
        {/* cheeks + beak */}
        <circle cx="69" cy="105" r="10" fill="url(#kmCheek)" />
        <circle cx="146" cy="105" r="9" fill="url(#kmCheek)" />
        {mood === 'wow' ? (
          <><ellipse cx="108" cy="111" rx="9" ry="12" fill="#ff8a3d" /><ellipse cx="108" cy="115" rx="5" ry="6" fill="#e85d1a" /></>
        ) : (
          <><path d="M97 103c8-4 17-4 25 0-1 8-6 14-13 17-7-3-11-9-12-17z" fill="#ff9b3d" /><path d="M101 106c5 2 11 2 17 0-1 4-4 7-8 8-5-2-8-4-9-8z" fill="#ffd06a" /></>
        )}
        {/* feet */}
        <path d="M97 164c-1 12-3 20-7 25M108 164c1 11 3 19 7 25" stroke="#ff9a32" strokeWidth="5" strokeLinecap="round" />
        <path d="M78 190h17M102 190h17" stroke="#ff8a22" strokeWidth="5" strokeLinecap="round" />
      </g>
      {/* little sparkles */}
      <path d="M32 58l3.5 9 9 3.5-9 3.5-3.5 9-3.5-9-9-3.5 9-3.5z" fill="#ffd156" />
      <circle cx="171" cy="56" r="4.5" fill="#70d6ff" />
      <circle cx="48" cy="86" r="3" fill="#ff9478" />
      <path d="M165 25l2.2 5.8 5.8 2.2-5.8 2.2-2.2 5.8-2.2-5.8-5.8-2.2 5.8-2.2z" fill="#b9a7ff" />
    </svg>
  );
}
