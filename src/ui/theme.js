/* theme.js — per-realm design tokens (M1.9, v4 §8.2–§8.3).
   The CSS owns the actual var values via body[data-realm] rules; this
   module is the single place that maps a realm id to its token set and
   applies it. No three import, no bus. */

export const THEMES = {
  lands: { accent: '#e7c684', accentDeep: '#b0894a', label: 'LANDS' },
  erdtree: { accent: '#e7c684', accentDeep: '#b0894a', label: 'ERDTREE' },
  limgrave: { accent: '#9bc0d1', accentDeep: '#5d7f92', label: 'LIMGRAVE' },
  caelid: { accent: '#c2603f', accentDeep: '#8a3f27', label: 'CAELID' }
};

export function applyTheme(realm) {
  const t = THEMES[realm] || THEMES.lands;
  document.body.setAttribute('data-realm', realm);
  return t;
}
