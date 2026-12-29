import config from './brand.json' with {type:'json'};
export const brand=Object.freeze(config);
export const isDefaultBrand=brand.slug==='kaka'&&brand.product_id==='cn.kakamaker.desktop';
export const brandStorageKey=key=>isDefaultBrand?key:`${brand.product_id}:${brand.slug}:${key}`;
export const brandText=value=>String(value).replace(/咔咔创客|KAKA MAKER|阿飞|咔咔/g,s=>({'咔咔创客':brand.product_name,'KAKA MAKER':brand.name_en,'阿飞':brand.persona,'咔咔':brand.short_name})[s]);
export function applyBrandTheme(doc=globalThis.document){
 if(!doc?.documentElement)return;
 doc.title=brand.product_name+' · 云端控制台';
 const root=doc.documentElement;root.dataset.brand=brand.slug;
 if(typeof brand.accent_color==='string'&&/^#[0-9A-F]{6}$/.test(brand.accent_color)){
   const c=brand.accent_color,rgb=[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4),l=.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
   root.dataset.brandAccent='true';root.style.setProperty('--brand-accent',c);root.style.setProperty('--brand-accent-text',l>.179?'#111':'#fff');
   root.style.setProperty('--primary',c);root.style.setProperty('--primary-d','color-mix(in srgb, '+c+' 85%, #000)');root.style.setProperty('--primary-l','color-mix(in srgb, '+c+' 12%, #fff)');
 }
}
