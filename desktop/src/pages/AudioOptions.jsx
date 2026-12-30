import React from 'react';

const podcastFields=[
  ['style','节目风格',['科普讲解','轻松访谈','故事分享','校园电台']],
  ['duration','目标时长',['约 30 秒','约 1 分钟','约 3 分钟','约 5 分钟']],
  ['speakers','主持人数',['单人','双人']]
];
const voiceFields=[['style','声音风格',['自然清晰','温柔舒缓','活泼明快','沉稳专业']]];
const fieldsFor=slot=>slot==='kaka-podcast'?podcastFields:slot==='kaka-voice'?voiceFields:[];
export function mediaInstruction(slot,prompt,options){
  const settings=fieldsFor(slot).filter(([key,,choices])=>choices.includes(options[key])).map(([key,label])=>label+'为'+options[key]);
  const text=prompt.trim();
  if(!text||!settings.length)return text;
  const task=slot==='kaka-podcast'?'请围绕以下主题或文稿制作一期完整的音频节目':'请只朗读以下原文';
  return task+'，'+settings.join('，')+'。请勿朗读这些设置。\n'+text;
}

export default function AudioOptions({slot,options,onChange,disabled}){
  return <div className="km-audio-options">
    {fieldsFor(slot).map(([key,label,choices])=><label key={key}>{label}
      <select value={options[key]||''} disabled={disabled} onChange={e=>onChange({...options,[key]:e.target.value})}>
        <option value="">自动</option>
        {choices.map(name=><option key={name}>{name}</option>)}
      </select>
    </label>)}
  </div>;
}
