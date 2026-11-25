const paths: Record<string, string> = {
  pencil: '<path d="m16 3 5 5M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  paperclip: '<path d="m21 11-8 8a6 6 0 0 1-9-9l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/><path d="M8 10h8m-8 4h5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  minus: '<path d="M5 12h14"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  send: '<path d="m12 19 0-14m-6 6 6-6 6 6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  settings:
    '<path d="m9 3-.5 2a7 7 0 0 0-2 1.2L4.5 6 3 8.6l1.3 1.5a8 8 0 0 0 0 2.4L3 14l1.5 2.6 2-.2a7 7 0 0 0 2 1.2L9 20h3l.5-2.4a7 7 0 0 0 2-1.2l2 .2L18 14l-1.3-1.5a8 8 0 0 0 0-2.4L18 8.6 16.5 6l-2 .2a7 7 0 0 0-2-1.2L12 3Z"/><circle cx="10.5" cy="11.5" r="2.5"/>',
  refresh:
    '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 11.5-2L20 8M4 16l2.5 3A7 7 0 0 0 18 17"/>',
  book: '<path d="M4 3h12a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2V3Zm0 14h14M8 7h6m-6 4h4"/>',
  code: '<path d="m8 5-6 7 6 7m8-14 6 7-6 7m-3-16-2 18"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3"/>',
  heart:
    '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  bowl: '<path d="M3 12h18a9 9 0 0 1-18 0Zm4 8h10M8 8c-3-3 3-3 0-6m5 6c-3-3 3-3 0-6m5 6c-3-3 3-3 0-6"/>',
  moon: '<path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/>',
  hand: '<path d="M8 13V5a2 2 0 0 1 4 0v7-9a2 2 0 0 1 4 0v9-7a2 2 0 0 1 4 0v10a7 7 0 0 1-13 4l-4-6a2 2 0 0 1 3-2l2 2Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  external:
    '<path d="M15 3h6v6m0-6-10 10M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/>',
  fish: '<path d="M17 12c-1-7-14-7-14 0s13 7 14 0c5 0 5-5 5-5-3 0-4 2-5 5Z"/><circle cx="7" cy="11" r=".8"/><path d="m11 5-1-2m4 2 1-2"/>',
  sparkle:
    '<path d="m12 2 2.2 6.3L20.5 10l-6.3 2.2L12 18.5l-2.2-6.3L3.5 10l6.3-1.7L12 2Z"/><path d="m19 16 .9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9L19 16Z"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  wardrobe:
    '<path d="M8.5 3 12 6.5 15.5 3 20 5.5l-2 4.5v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V10L4 5.5 8.5 3Z"/><path d="M12 6.5V21"/>',
  walk: '<circle cx="13" cy="4.5" r="2"/><path d="m9.5 21 2-6.5 2.5 2.5V21M7 13l3.5-4 3 1.5 3.5 1.5M11.5 14.5l1-5.5"/>',
  run: '<circle cx="14.5" cy="4.5" r="2"/><path d="M5 19l4.5-3.5 2-4.5-3.5-1.5L5.5 12M11.5 11l3.5 2 3.5-1.5M11.5 14.5l3 2.5 1.5 4"/>',
};
export function icon(name: string, size = 20) {
  return (
    '<svg width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (paths[name] || paths.chat) +
    '</svg>'
  );
}
