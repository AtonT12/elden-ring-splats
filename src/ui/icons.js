/* icons.js — inline SVG strings for the M1.9 dock + drawer (v4 §8.4).
   Line icons only (stroke=currentColor, 12x12 viewBox); ui.js injects them
   into [data-icon] placeholders so the HTML stays readable. */

export const ICONS = {
  badge: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">' +
    '<path d="M6 0.7 L7.4 4.6 L11.3 6 L7.4 7.4 L6 11.3 L4.6 7.4 L0.7 6 L4.6 4.6 Z"' +
    ' fill="none" stroke="currentColor" stroke-width=".9" opacity=".85"/>' +
    '<circle cx="6" cy="6" r="1.1" fill="currentColor"/></svg>',
  hero: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">' +
    '<rect x="1" y="2.5" width="10" height="7" fill="none" stroke="currentColor" stroke-width="1"/>' +
    '<circle cx="6" cy="6" r="1.6" fill="none" stroke="currentColor" stroke-width="1"/></svg>',
  wide: '<svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true">' +
    '<rect x="0.7" y="3.5" width="12.6" height="5" fill="none" stroke="currentColor" stroke-width="1"/>' +
    '<path d="M2 6h3M9 6h3" stroke="currentColor" stroke-width="1"/></svg>',
  detail: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">' +
    '<circle cx="5.2" cy="5.2" r="3.4" fill="none" stroke="currentColor" stroke-width="1"/>' +
    '<path d="M7.8 7.8 L11 11" stroke="currentColor" stroke-width="1.2"/></svg>'
};
