export const isCustomProvider=id=>typeof id==='string'&&/^custom-[a-z0-9][a-z0-9-]{0,31}$/.test(id);
